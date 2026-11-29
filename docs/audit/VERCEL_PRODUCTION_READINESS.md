# Vercel production readiness — TimeSync API

Branch `au-host` (from `prod-audit` @ `4d0816e`, with `vercel-hosting` merged). Date 29 Nov 2026.
Follows up SECRETS_AND_DEPENDENCIES.md F-H1 (Vercel API not in production mode), F-M1 (deployed code not in the
branch), F-M2 (rate limits / `TRUST_PROXY` on serverless).

**Nothing was deployed, no `vercel` command was run, Neon was not contacted.** "Live" checks are therefore
BLOCKED and listed in the switch-over plan's smoke checks. Everything else was verified on this machine:

- the **built Vercel function** (`deploy/vercel/api/out/.../index.mjs`, produced by `node build.mjs` from this
  repository) served by `deploy/vercel/api/local-serve.mjs`, which calls it the way Vercel does (replaces
  `X-Forwarded-For`/`X-Real-IP`/`X-Vercel-Forwarded-For` with the connecting address, `VERCEL=1`, tracks `waitUntil`);
- the self-hosted `server.ts` in production mode;
- a scratch PostgreSQL 18.4 (embedded binaries, `D:\au-host-run\pg`, 127.0.0.1:5471) **shaped like Neon**: a
  NOLOGIN `neon_superuser` role with CREATEDB/CREATEROLE/BYPASSRLS, an owner login `neondb_owner` (not superuser,
  member of `neon_superuser`, owns the database and schema) and `geoattend_tenant` created by the owner with SQL;
  migrations 001–040 applied by the owner;
- throw-away secrets generated with `crypto.randomBytes` into `D:\au-host-run\sec` (outside the repository), never
  printed. Environment: `NODE_ENV=production`, `STORAGE_DRIVER=db`, `MAX_PHOTO_BYTES=4194304`, `TRUST_PROXY=1`,
  `COOKIE_SECURE=true`, `DEMO_MODE=false`, `CRON_SECRET` (64 hex), `OPS_TOKEN`, https `PUBLIC_API_URL` /
  `DASHBOARD_URL` / `CORS_ORIGINS` on `*.timesync-sim.test`, `PAYROLL_ENABLED=true`, `FACE_MATCH_PROVIDER=off`.

Scripts used for the simulation (not in the repository): `D:\au-host-run\setup-db.mjs`, `sim.mjs` (19 HTTP checks,
results in `sim-result.txt`), `q.mjs` / `su.mjs` (scratch-database queries).

## Root cause of F-H1

The uncommitted Vercel entry (`D:\vdeploy\apibuild\src\env-fix.ts`) **set `process.env.NODE_ENV = 'development'`**
before the API loaded. That turned off every production refusal, published `/api/v1/openapi.json` and `/api/docs`,
used `pino-pretty`, and skipped the database-login check (the entry never called `databaseRoleProblems`). It had
to, because `productionConfigErrors` refused `STORAGE_DRIVER=db`. Both are fixed: `db` is accepted in production,
and the committed entry (`deploy/vercel/api/src/env.ts`) **forces `NODE_ENV=production`**.

## Checks

| ID | Description | Expected | Actual | Result | Evidence | Files | Fix |
|---|---|---|---|---|---|---|---|
| V-B1 | Merge `vercel-hosting` into `au-host` | clean; migration 040 = photo storage | merged without conflicts (`e102c72`); 040 = `040_stored_objects.sql`, the only 040; no migration after it on this branch (DB agent starts at 041) | PASS | `git merge vercel-hosting`; `ls apps/api/src/db/migrations` | — | — |
| V-B2 | `npm ci` at the root | exit 0 | exit 0 | PASS | npm log | `package-lock.json` | — |
| V-B3 | Vercel build in the repository, from the repository | build output produced from `apps/api`, no secrets, no node_modules/out committed | `node build.mjs` → `out/.vercel/output/config.json` (route + cron), `functions/index.func/` (`index.mjs` 6.2 MB, `.vc-config.json` nodejs22.x / sin1 / 300 s, `package.json` + `npm ci` from `function-lock.json`, `assets/fonts`). Second run used the lock (`npm ci`). `out/`, `.vercel/`, `node_modules/` git-ignored | PASS | build logs | `deploy/vercel/api/*`, `.gitignore` | commit `2298dd6` |
| V-B4 | Entry imports the API from the repository | relative imports, no `D:\ts-host` / `C:\Users\…` paths | `../../../../apps/api/src/...`; `build.mjs` resolves everything from the repository | PASS | `src/entry.ts`, `build.mjs` | same | `2298dd6` |
| V-B5 | Root cause: entry forced development mode | production mode cannot be switched off on Vercel | `env.ts` sets `NODE_ENV=production` unconditionally; a process started with `NODE_ENV=development` still refused weak settings (test + V-P4) | PASS (local) / live BLOCKED | `vercel-production.test.ts` "runs in production even when NODE_ENV says development" | `src/env.ts` | `2298dd6` |
| V-P1 | API map not public | 404 | built function: `/api/v1/openapi.json` 404, `/api/docs` 404, `/api/docs/init.js` 404; `server.ts`: 404, 404 | PASS | curl | `apps/api/src/app.ts` | — |
| V-P2 | HSTS from the API in production | `max-age=31536000; includeSubDomains` | present (helmet, production only) | PASS | `curl -D -` /health | `app.ts` | — |
| V-P3 | Cookies | `Secure`; session cookies `HttpOnly` | sign-up sets `ga_at[HttpOnly,Secure,SameSite]`, `ga_rt[HttpOnly,Secure,SameSite]`, `ga_csrf[Secure,SameSite]` (readable by design) | PASS | sim C1, C2 | `lib/auth.ts` | — |
| V-P4 | Start-up refusals still active (built function) | process exits with `Refusing to start in production` naming the setting, never its value | refused each of: placeholder `JWT_SECRET` (with `NODE_ENV=development` passed in), `CRON_SECRET=abc`, `COOKIE_SECURE=false`, `DEMO_MODE=true`, `TRUST_PROXY=true`, `STORAGE_DRIVER=local`, `-pooler` tenant host, no `CRON_SECRET` with `VERCEL=1`. Same rules in `server.ts` (test) | PASS | `local-serve.mjs` runs; `vercel-production.test.ts` (16 refusal cases + 2 real processes) | `apps/api/src/config.ts` | `0eae2af` |
| V-P5 | Database-login check on Vercel | unsafe logins → no request served | owner URL given as the restricted login: every request 503, log lists 4 problems (member of neon_superuser, can create roles, owns tables, can become owner). `GRANT neon_superuser TO geoattend_tenant`: 503 with "member of neon_superuser…"; after `REVOKE` the **same instance** served 200 (re-checks after a failure) | PASS | `esc.log`, `same.log` | `src/entry.ts`, `apps/api/src/db/pool.ts` | `2298dd6`, `0eae2af` |
| V-C1 | `/health/sweep` | 404 when `CRON_SECRET` unset; 401 without / wrong secret; 200 with it | built function: no header 401, wrong 64-hex 401, right value without `Bearer ` 401, right 200 `{"ok":true}`. Tests: unset 404; shorter/longer/wrong/no prefix 401 | PASS | curl; `db-storage.test.ts` | `app.ts`, `lib/bearer.ts` | `0eae2af` (was 404 for a wrong secret; Vercel's cron log reports 401 as a mismatch) |
| V-C2 | Constant-time comparison | no early exit on length or content | both sides SHA-256'd, `timingSafeEqual` on 32-byte digests; empty secret never matches; source test forbids a plain `===` | PASS | `vercel-production.test.ts` | `lib/bearer.ts` | `0eae2af` |
| V-C3 | `CRON_SECRET` strength | ≥ 32 chars, no placeholder, header-safe, unique; required on Vercel | all enforced in `productionConfigErrors`; 31 chars refused, 32 accepted; optional when `VERCEL` unset | PASS | tests | `config.ts` | `0eae2af` |
| V-C4 | Background jobs on Vercel | due jobs run after requests and from the cron; no failures | `waitUntil` sweeps started/finished 3× in the first run; `job_runs`: 115 OK across 15 jobs, 0 failed; no open ops alert (with `BACKUP_MAX_AGE_HOURS` defaulted to 0 by `env.ts`) | PASS | `serve*.log`, `q.mjs` | `src/entry.ts`, `src/env.ts` | `2298dd6` |
| V-C5 | Job cadence when nobody uses the app | jobs every minute or so | only the daily cron (`30 0 * * *`, Hobby plan: once a day, any time in that hour). No-show / silent-phone / auto-close alerts wait for the next request | RISK (MEDIUM) | `vercel-output.json` | — | Vercel Pro cron `*/5 * * * *`, or an uptime monitor calling `/health/sweep` with the Bearer header every 5 min |
| V-S1 | Photo upload, db driver | signed slot only, JPEG/PNG, size bound, once only | upload 201 and bytes in `stored_objects` (4100 B, image/jpeg); same slot again 409; wrong content type 415; HTML declared as JPEG 415; 4 MiB + 13 B → 413; forged token 403; upload link built from `PUBLIC_API_URL`, not the Host header; `maxBytes` 4194304 | PASS | sim P0–P7 | `attendance.routes.ts` storage router, `lib/storage.ts` | — |
| V-S2 | Photo download, db driver | only through a short-lived signed link; safe headers | link from the company-scoped admin route; download 200, identical bytes, `image/jpeg`, `private, no-store`, `nosniff`; token with changed expiry 403; upload token used for download 403 | PASS | sim D1–D4 | same | — |
| V-S3 | Company scoping of photos | other company and anonymous refused; restricted login cannot read the table | company B owner → 404 `Employee not found`; no sign-in 401; `geoattend_tenant` `SELECT stored_objects` → `permission denied` | PASS | sim T1–T3 | migration 040, `faces.routes.ts` | — |
| V-S4 | Vercel request-body limit (4.5 MB) vs `MAX_PHOTO_BYTES` (default 5 MiB) | the API's limit below Vercel's | `env.ts` defaults `MAX_PHOTO_BYTES=4194304` on Vercel; production refuses values outside 1–10485760 with `db` | PASS | sim P0, P6; tests | `src/env.ts`, `config.ts` | `2298dd6`, `0eae2af` |
| V-S5 | Database size | photos counted in Neon storage | not measurable here; each photo ≈ 0.1–1 MB in `stored_objects` | INFO | — | — | watch Neon storage; move to S3 when large |
| V-RL1 | Rate-limit key behind a Vercel-style edge | client `X-Forwarded-For` cannot change or reset the key | same `RateLimit-Policy` `pk` values with no / spoofed / chained `X-Forwarded-For`; 25 sign-in attempts, each with a new spoofed address → 429 | PASS (emulated edge) | sim R1, R2 | `TRUST_PROXY=1`, `src/env.ts` | `2298dd6` |
| V-RL2 | Vercel's forwarding | documented behaviour | Vercel docs (Request headers): `x-forwarded-for` "The public IP address of the client"; "we currently overwrite the X-Forwarded-For header and do not forward external IPs. This restriction is in place to prevent IP spoofing"; `x-real-ip` and `x-vercel-forwarded-for` identical. With one value and one trusted hop, `req.ip` = that address | PASS (docs) / live BLOCKED | vercel.com/docs/headers/request-headers | — | live check in the smoke list |
| V-RL3 | Address the API sees for **dashboard** traffic | each user's own address | the dashboard reaches the API through a Next.js rewrite and a server-side stream proxy, so the API may see Vercel's egress addresses for all dashboard users: then per-address limits (sign-in 200/15 min per address, 1200/min on `/api/`) are shared by everyone using the dashboard | BLOCKED | `apps/admin/next.config.ts` rewrites, `app/api/v1/notifications/stream/route.ts` | — | smoke check (README "Deploy" step 4); if shared, raise those per-address limits or key dashboard traffic on a forwarded header signed by the dashboard (API-security agent) |
| V-RL4 | Rate-limit storage on serverless | shared across instances | still per-instance memory (unchanged here; API-security agent's area). Per-account lockout after 8 failures (database) still holds | FAIL (MEDIUM, open) | F-M2 | `app.ts`, `auth.routes.ts` | Vercel Firewall rate-limit rule on `/api/v1/auth/*` and `/api/v1/platform/auth/*`, or a database-backed store |
| V-RL5 | Self-hosted, `TRUST_PROXY=1`, **no** proxy in front | — | a spoofed `X-Forwarded-For` changed the `pk` (as designed: the setting means "one proxy in front") | PASS (documented) | curl against `server.ts` | `deploy/Caddyfile`, `docker-compose.yml` (127.0.0.1 binds) | README "Moving" table |
| V-DB1 | Neon role-verification SQL | correct, read-only, expected values stated | V1–V10 run on the Neon-shaped scratch DB: tenant f/f/f/f/f/t; owner not superuser; V3 0 rows; V4 owner only (66 tables, 2 views, 10 sequences); V5 f; V6 0 rows; V7 53; V8 f/f/f; V9 `040_stored_objects` | PASS (scratch) / Neon BLOCKED | `q.mjs` output | README "Neon database logins" | `934767e` |
| V-DB2 | Console-made role on Neon | refused | Neon docs: console/API roles are members of `neon_superuser` (BYPASSRLS since Aug 2023); SQL roles are not. The API now refuses a restricted login that can reach any superuser/BYPASSRLS/CREATEROLE role (V-P5) | PASS | Neon docs (Manage roles); test | `pool.ts` `escalationRoles` | `0eae2af` |
| V-DB3 | Pooled address | refused | `-pooler` host refused for both URLs (test + V-P4) | PASS / which host is set on Vercel BLOCKED | tests | `config.ts` | `0eae2af` |
| V-DB4 | Connections per function instance | fits Neon's limit | each instance opens up to 8 owner + 15 restricted connections (direct, no pooler possible); Neon's `max_connections` depends on the compute size | RISK (MEDIUM) / BLOCKED | `pool.ts` `initPool`, `getTenantPool` | — | watch V10 counts after launch; size the compute (≥ 1 CU) |
| V-DB5 | Restricted login's password on Vercel | explicit `GA_APP_DATABASE_URL` | unknown (if unset, the old build derived it from the owner's password) | BLOCKED | `pool.ts` `derivedTenantUrl` | README | switch-over step 5 (keep the current password) |
| V-J1 | One `JWT_SECRET` for company and platform tokens | separate keys | unchanged (F-M3, API-security agent) | FAIL (MEDIUM, open) | `lib/platform-auth.ts` | — | `PLATFORM_JWT_SECRET` |
| V-SH1 | Self-hosted path in production with `db` | starts, same protections | `server.ts`: `/health` 200, API map 404, sweep 401 / 200 with the secret | PASS | `selfhost.log`, curl | `server.ts` | — |
| V-SH2 | Self-hosted path with s3 / local unchanged | no change | `lib/storage.ts`, `docker-compose.yml`, Dockerfiles, `docs/UBUNTU-SERVER.md` untouched; s3 production env still accepted (`deploy-config.test.ts`); local still refused in production | PASS | test suite | — | — |
| V-T1 | New tests | pass | see [Tests](#tests) | PASS | vitest | `apps/api/test/vercel-production.test.ts`, `db-storage.test.ts` | commit 5 |
| V-L1 | Live updates on Vercel | streams survive | the stream proxy and the API function end at `maxDuration` (300 s); the dashboard reconnects | INFO | `vercel-output.json` | — | — |
| V-L2 | Overlapping sweep calls | harmless | a call during a running sweep returns `{"ok":true,"ms":0}` without running anything (jobs hold leases) | INFO | curl | `sweeper.ts` | — |

## Tests

New: `apps/api/test/vercel-production.test.ts` — 32 tests: db storage accepted in production (Vercel and
self-hosted), local/unknown drivers still refused, s3 rules kept, `MAX_PHOTO_BYTES` bounds, `-pooler` refused for
both URLs; `CRON_SECRET` length (31 refused, 32 accepted), placeholder, header-safe characters, uniqueness,
required only on Vercel; `bearerMatches` (right, same-length wrong, shorter, longer, no prefix, lowercase prefix,
missing header, empty secret) and a source check that the endpoint uses it; 16 production refusals each still
active with db storage; two real processes (`server.ts` refuses a placeholder `JWT_SECRET` without printing it;
the Vercel entry started with `NODE_ENV=development` still refuses a short `JWT_SECRET`, a short `CRON_SECRET` and
`COOKIE_SECURE=false`); `escalationRoles` finds a CREATEROLE role reached through an intermediate role and the
test server's `geoattend_tenant` has none.
Changed: `db-storage.test.ts` — a configured `/health/sweep` now answers 401 (no header, wrong, shorter,
longer, no `Bearer `), 404 only when `CRON_SECRET` is unset.

| Run | Result |
|---|---|
| `npx vitest run test/vercel-production.test.ts test/db-storage.test.ts` | 2 files, **37 passed** (64.6 s) |
| `npx vitest run` (whole API suite, once) | 60 files: 57 passed, 1 skipped (`s3-storage.test.ts`, needs `S3_TEST_*`), 2 failed; **1042 tests passed, 10 skipped, 0 failed** (384 s). The 2 failed files failed only in `afterAll` → `DROP DATABASE … WITH (FORCE)`: `permission denied to terminate process` (the non-superuser test owner cannot end another login's connection still open under load) |
| `npx vitest run test/migration-039.test.ts test/payroll-reports.test.ts` (the 2 alone) | 2 files passed, **18 passed, 1 skipped** (154 s) |
| `npx tsc --noEmit` (apps/api) | exit 0 |

## Switch-over plan (for approval — not executed)

Decisions needed first:

- **D1 Which database serves customers.** Recommended: a **new database** (e.g. `timesync`) in the same Neon
  project, migrated from scratch, with a new `FIELD_ENCRYPTION_KEY`. The current `geoattend_demo` holds the sample
  company; reusing it means keeping its `FIELD_ENCRYPTION_KEY` and mixing demo data with customers.
- **D2 The demo.** This build always runs in production mode, which refuses `DEMO_MODE`. After the switch the
  Vercel API no longer serves the sample company; the demo runs locally (`npm run dev`), or in a separate
  project later.
- **D3 Custom domain for the API** (e.g. `api.<company domain>`) before building the phone app for launch, so
  the later move to the company server is a DNS change (README "Moving").

Steps (≈ 45 minutes, plus waiting for Neon/Vercel):

1. **Release commit.** `au-host` merged into the release branch; `npx vitest run` green; `git status` clean.
2. **Backup (before anything touches the database).** Neon console → Branches → *Create branch* from the
   production branch, name `pre-launch-YYYYMMDD`, "current point in time". Note the time. (This is a full
   copy-on-write copy; restoring = pointing the URLs at it or *Reset from parent*.) Also note the current
   production deployment (Vercel → Deployments → *Current*) for rollback.
3. **Read-only checks.** Run V1–V10 (README "Neon database logins → Verify") on the database chosen in D1.
   Any unexpected result: stop and fix with the README's "Create or fix" steps (approval for each).
4. **Database.** For a new database: Neon console → Databases → *New database* `timesync`, owner = the owner
   role. From a trusted workstation, `DATABASE_URL=<owner, direct host, /timesync, sslmode=require>` in a
   throw-away env file: `cd apps/api && GEOATTEND_ENV_FILE=<file> npx tsx scripts/migrate.ts` (applies 001–040,
   and 041+ if the DB agent's migrations are in the release), then
   `GEOATTEND_ENV_FILE=<file> npm run platform:admin -- create <email> "<name>"` (prints a one-time password).
   Re-run V1–V9 on it (V7 53 or more, V9 newest = newest migration file). For `geoattend_demo`: V9 must
   already show `040_stored_objects`; apply only migrations newer than that, after step 2.
5. **Vercel environment (API project, Production).** Set: `GA_DATABASE_URL` (owner, direct host, chosen DB),
   `GA_APP_DATABASE_URL` (same host and DB, user `geoattend_tenant`, **current** password: keep the existing value
   if set, else derive it with the README one-liner — no `ALTER ROLE`, so a rollback still connects), new
   `JWT_SECRET` and `STORAGE_SIGNING_KEY` (`openssl rand -base64 48`, different), `FIELD_ENCRYPTION_KEY` (new
   database: `openssl rand -base64 32`; demo DB: unchanged), new `CRON_SECRET` (`openssl rand -hex 32`),
   `PUBLIC_API_URL`, `DASHBOARD_URL`, `CORS_ORIGINS` (https), `TRUST_PROXY=1`, `COOKIE_SECURE=true`,
   `STORAGE_DRIVER=db`, `MAX_PHOTO_BYTES=4194304`, `BACKUP_MAX_AGE_HOURS=0`, `OPS_TOKEN` (`openssl rand -hex 32`),
   plus SMTP / alerts / push / `PAYROLL_ENABLED` as decided. **Remove** `DEMO_MODE`, `DEMO_PASSWORD`; `NODE_ENV`
   may stay or go (forced to production). Dashboard project: `GEOATTEND_RELEASE=true`, `API_INTERNAL_URL`,
   `PHOTO_ORIGIN=https://<API host>` (redeploy the dashboard only if these changed).
6. **Build** from the release commit: `npm ci` (root), `cd deploy/vercel/api && npm ci && node build.mjs`.
   Optional rehearsal: `node --env-file=<scratch env> local-serve.mjs` against a scratch database.
7. **Deploy** (the only step that changes production): from `deploy/vercel/api/out`,
   `vercel deploy --prebuilt --prod`.
8. **Smoke checks** (README "Deploy" step 4): `/health` 200 ok; `/api/v1/openapi.json` and `/api/docs` 404;
   `/health/sweep` 401 without the secret; `RateLimit-Policy` `pk` unchanged by a spoofed `X-Forwarded-For` and
   different from another network (V-RL2), and through the dashboard (V-RL3); dashboard sign-in, cookies
   `Secure`; phone sign-in and an attendance photo shown on the dashboard; V10 shows `geoattend_tenant`
   connections; Vercel logs free of `Refusing to start` / `database logins are unsafe`; next morning the cron
   log shows 200 for `/health/sweep`.
9. **Rollback** (any smoke check fails): Vercel → Deployments → the deployment noted in step 2 → *Instant
   Rollback* (it brings back its own environment variables and cron secret). The database needs nothing if a new
   database was used. If migrations were applied to `geoattend_demo` and the old code fails on them, run the
   matching `docs/migrations/<NNN>_rollback.sql` (newest first). Data damage: restore from the step-2 branch.

## Left open (owners)

- V-RL4 shared rate-limit store or Vercel Firewall rules; V-J1 platform signing key — API-security agent.
- V-RL3 dashboard traffic address — measure live, then decide.
- V-C5 job cadence when idle — plan choice (Vercel Pro cron or an external 5-minute caller).
- V-DB4 Neon compute size vs connections — watch after launch.
- Moving `stored_objects` to S3 for the company server needs a copy script (not written).
