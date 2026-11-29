# Secrets, dependencies and infrastructure (audit phases 5 and 12)

Audit date: 29 Nov 2026. Branch `au-disc` from `prod-audit` @ `4d0816e`. Secret values are never shown: at most the
first 4 characters and the length. Tools: a Node scanner over every blob reachable from any ref plus the 49
unreachable blobs (`git fsck --unreachable`), `npm audit`, `npm outdated`, two release builds with canary values, and
read-only HTTPS GETs against the three public Vercel URLs (no sign-in, a dozen requests in total).

## Summary

| Severity | Count | Items |
|---|---|---|
| CRITICAL | 0 | No real secret found in the working tree or anywhere in git history |
| HIGH | 1 | F-H1 the Vercel API runs without `NODE_ENV=production` (production guards off, API map public) |
| MEDIUM | 5 | F-M1 deployed code and Vercel config not in the audited branch · F-M2 in-memory rate limits / unknown `TRUST_PROXY` on serverless · F-M3 one `JWT_SECRET` for company and platform tokens, no rotation path · F-M4 MinIO root credentials double as the app's S3 key · F-M5 CI is not a release gate |
| LOW | 8 | F-L1 `uuid` advisory via exceljs (not reachable) · F-L2 mobile build-tool advisories · F-L3 dashboard CSP allows inline scripts · F-L4 refresh endpoints share only the global limit · F-L5 `.gitignore` gaps (fixed) · F-L6 `.env.example` incomplete (fixed) · F-L7 container images not pinned / dev deps in runtime images · F-L8 `Access-Control-Allow-Origin: *` on Vercel static pages |
| INFO | 5 | F-I1 realistic test fixture secrets · F-I2 history is already on GitHub · F-I3 `@scarf/scarf` install analytics · F-I4 outdated majors · F-I5 `Vary: Origin` only on allowed origins |

Commits made for this report: `8fa7f8d` (.gitignore), `5cc276a` (.env.example). No dependency was changed: the only
non-breaking `npm audit fix` available is in `apps/mobile`, which another agent owns (handoff H4).

## 1. Secrets checks

| ID | Description | Expected | Actual | Result | Evidence | Files | Fix |
|---|---|---|---|---|---|---|---|
| S1 | Working tree scanned for AWS keys, Google `AIza…`, OAuth secrets, private keys, JWTs, URLs with passwords, Slack/GitHub/Stripe/Neon/Vercel/Meta tokens, VAPID private keys, `KEY=value` for every secret env name, `password=` literals, high-entropy strings (Shannon ≥ 4.5, mixed case + digits, ≥ 32 chars) | no real secret | 73 hits, all placeholders (`change-me…`, `REPL…`, `<pas…`, `${…}` interpolations, `ci-only-not-a-secret`) or test fixtures (F-I1) | PASS | scanner output kept outside the repo; grouped list below | — | — |
| S2 | Full history: every blob reachable from all 60 branches/tags (2,025 text blobs, lock files and images skipped) | no real secret | 326 hits = the same placeholder/fixture families as S1, plus `e2e/stack.mjs` on branch `cr-e2e` (values generated at run time: `s.jwtSecret`, `s.pgPassword`…) | PASS | same scanner, `history` mode | — | — |
| S3 | Unreachable objects (amended/rebased commits, 49 blobs) | no secret | 0 hits | PASS | `git fsck --unreachable --no-reflogs` + scanner | — | — |
| S4 | Any `.env`, keystore, key, dump or service-account file ever committed (all paths in all history, 684 unique) | none | only `.env.example`, `apps/mobile/.env.example`, `deploy/*.env.example`; no `.jks/.keystore/.pem/.p12/.p8/.key/.dump`, `google-services.json`, `credentials.json`, `.vercel/` | PASS | `git log --all --name-only` | — | — |
| S5 | Neon / Vercel identifiers in history | none | no `neon.tech`, `vercel.app`, `VERCEL_*` token/ids anywhere; `ep-…` pattern hits are migration names in `docs/MIGRATIONS.md` (false positive) | PASS | `git grep` over all revs | — | — |
| S6 | Commit messages | no secrets | mention `CRON_SECRET`, `STORAGE_DRIVER=db` (names only) | PASS | `git log --all --format=%B` | — | — |
| S7 | `.gitignore` covers `.env*`, data dirs, keystores, backups | all ignored | `.env`, `.env.*`, `apps/mobile/.env`, `data/`, `apps/api/data/`, `*.jks`, `*.keystore`, `*.pem`, `*.dump`, `google-services.json` ignored. **Not** ignored before this audit: `.vercel/`, `apps/mobile/credentials.json`, `keystore.properties`, `*.sql.gz`, `*.bak`, `*.backup`, `*.log` | FAIL → fixed | `git check-ignore` per path | `.gitignore` | commit `8fa7f8d` (F-L5) |
| S8 | `.env.example` complete and sanitized | every name the code reads, placeholders only | sanitized (placeholders are refused in production by `productionConfigErrors`); 16 names missing | FAIL → fixed | names diff in ARCHITECTURE_REPORT.md §5 | `.env.example` | commit `5cc276a` (F-L6) |
| S9 | Server env not in Next.js browser bundles | only `NEXT_PUBLIC_*` values | Built admin and web with canary values for 12 server secrets (`JWT_SECRET`, `STORAGE_SIGNING_KEY`, `FIELD_ENCRYPTION_KEY`, both DB URLs, `S3_SECRET_ACCESS_KEY`, `OPS_TOKEN`, `VAPID_PRIVATE_KEY`, `SMTP_URL`, `WHATSAPP_TOKEN`, `EXPO_ACCESS_TOKEN`, `CRON_SECRET`) and `API_INTERNAL_URL`. In `.next/static`: only the public Maps key canary (admin) and the public site/dashboard URLs (web). No server canary in `.next/server` either. The names `OPS_TOKEN` and `WHATSAPP_TOKEN` appear as help text only | PASS | `grep -r CANARY apps/*/.next/static` | `apps/admin/next.config.ts`, `apps/web/next.config.ts` | — |
| S10 | Browser source maps | none in production | 0 `.map` files in `.next/static` (`productionBrowserSourceMaps` not set) | PASS | `find .next/static -name '*.map'` | same | — |
| S11 | Mobile config | no secrets | `app.config.ts` reads `EXPO_PUBLIC_API_URL`, `GOOGLE_MAPS_ANDROID_API_KEY`, `EAS_PROJECT_ID` from the build environment; `eas.json` has none; `expo config --type public` here: `googleMapsConfigured: false`. Production build refuses a non-https API URL and disables cleartext. The Android Maps key is embedded in the APK by design | PASS | `apps/mobile/app.config.ts`, `eas.json` | — | restrict the Android key (checklist) |
| S12 | Mobile token storage | OS keystore | access/refresh tokens in `expo-secure-store` | PASS | `apps/mobile/src/lib/secure.ts` | — | — |
| S13 | Signing material for the sideloaded APK | outside git, backed up | not in git (S4). Location and backup not verifiable from the repo | BLOCKED | — | — | record where the upload/signing key and its passwords are kept; losing it blocks updates |
| S14 | Secrets printed by tooling | names only | `config:check` prints names only (`deploy-config.test.ts`); logger redacts auth headers, cookies, URL credentials, tokens (`lib/logger.ts`, `lib/redact.ts`) | PASS | code + tests | — | — |
| S15 | Placeholder / weak secrets refused | refused at start in production | `productionConfigErrors` refuses < 32 chars, placeholders, equal JWT/storage keys, bad `FIELD_ENCRYPTION_KEY`, superuser or shared DB logins, http URLs, `DEMO_MODE`, `COOKIE_SECURE=false` — **only when `NODE_ENV=production`** | PASS (code) / FAIL on Vercel (F-H1) | `apps/api/src/config.ts` | — | — |

Scanner hit families (all non-secret): `.env.example` placeholders (`change-me…`, `smtp://user:pass@…`,
`postgresql://user:pass@host…`); `deploy/*.env.example` (`REPLACE…`, `GENERATED…`, `<password>`);
`docker-compose.yml` and `scripts/backup-online.ts` / `src/db/postgres.ts` (`${…}` interpolation);
`ci.yml` (`ci-only-not-a-secret`); `vitest.config.ts` (`test-…` keys); tests (`security.test.ts`,
`deploy-config.test.ts`, `monitoring.test.ts`, `platform*.test.ts`, `helpers.ts`, `api.test.ts`,
`mobile-sync.test.ts`, `restore-target.test.ts`, `global-setup.ts`): fixture passwords and keys (F-I1).

## 2. Dependencies

| ID | Description | Expected | Actual | Result | Evidence | Files | Fix |
|---|---|---|---|---|---|---|---|
| D1 | `npm audit --omit=dev` (root workspaces) | 0 high/critical | 2 moderate: `uuid` < 11.1.1 (GHSA-w5hq-g745-h8pq) via `exceljs` 4.4.0 | PASS (no high) | `npm audit` | `package-lock.json` | F-L1 |
| D2 | `npm audit` (root, dev included) | 0 high/critical | same 2 moderate | PASS | — | — | — |
| D3 | `npm audit --omit=dev` and full in `apps/mobile` | 0 high/critical | 4 moderate: `glob` 9–14.0.1 (GHSA-3g3m-2fjr-6pw4) and `minimatch` 7–11.0.0 (GHSA-g3hv-75wg-m249) via `@expo/cli` / `@expo/fingerprint` (build tools, not in the app bundle). `npm audit fix` (no `--force`) resolves them by moving `@expo/cli` to 58.1.22 | PASS (no high) | `npm audit`, `npm audit fix --dry-run` | `apps/mobile/package-lock.json` | H4 (mobile agent) |
| D4 | Lock files from the public registry with integrity | all | root 643 and mobile 574 entries, all `https://registry.npmjs.org`, all with `integrity`, no git/file/link deps | PASS | lockfile grep | — | — |
| D5 | Install scripts | known only | `@embedded-postgres/*`, `esbuild`, `fsevents`, `@scarf/scarf` (analytics, via `swagger-ui-dist`). Dockerfiles use `--ignore-scripts` | PASS | `hasInstallScript` in lockfile | — | F-I3 |
| D6 | Outdated majors that matter | none blocking | see F-I4 | INFO | `npm outdated` | — | — |
| D7 | Tests after install | pass | shared 11/11, admin 99/99, api 1,005 passed + 10 skipped, mobile 73/73; admin and web release builds pass | PASS | test logs | — | — |

## 3. Infrastructure and configuration

| ID | Description | Expected | Actual | Result | Evidence | Files | Fix |
|---|---|---|---|---|---|---|---|
| I1 | API security headers (code) | helmet + CSP + HSTS in production | helmet with CSP (`default-src 'self'`, `frame-ancestors 'none'`), CORP same-site, HSTS 1 y when production, `x-powered-by` off | PASS | `apps/api/src/app.ts` | — | — |
| I2 | API headers (live, Vercel) | as I1 | CSP, COOP, CORP, `nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: SAMEORIGIN`; HSTS `max-age=63072000; includeSubDomains; preload` is Vercel's own (helmet's is 31536000 and only in production) | PASS (headers) | `curl -D -` on `/health` | — | — |
| I3 | CORS | allow-list only, credentials only for listed origins | live: `Origin: https://evil.example` gets no CORS headers; `Origin: https://timesync-admin.vercel.app` is echoed with credentials. Preflight from unlisted origins 403 (code) | PASS | GET `/health` with two origins | `src/app.ts` | — |
| I4 | Dashboard / website headers (live) | CSP, HSTS, nosniff, frame deny | both: CSP, HSTS 1 y includeSubDomains, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` | PASS | `curl -D -` on `/` and `/login` | `apps/*/next.config.ts` | F-L3, F-L8 |
| I5 | TLS | TLS 1.2+ only, valid cert, http→https | TLS 1.3 (AES-128-GCM), `*.vercel.app` from Google Trust Services WR1, valid to 29 Jan 2027; TLS ≤ 1.1 refused; http → 308 https on all three | PASS | Node `tls.connect`, `curl --tls-max 1.1` | — | custom domain: see checklist |
| I6 | Production debug off on the live API | no API map, no stack traces | `/api/v1/openapi.json` 200 (258 KB) and `/api/docs` 200 → `NODE_ENV` is not `production`. Errors never carry stacks (code) | **FAIL** | GETs | `src/app.ts` | F-H1 |
| I7 | Demo simulator off on the live API | `/api/v1/demo/*` absent | `/api/v1/demo/status` → 404 `NOT_FOUND` (router not mounted; with it mounted the answer would be 401) | PASS | GET | `src/app.ts` | — |
| I8 | Ops/cron endpoints hidden without token | 404 | `/health/jobs` 404, `/health/sweep` 404 | PASS | GET | — | — |
| I9 | Cookie `Secure` flag on the live API | `Secure` set | not observable without signing in (not allowed in this audit). With `NODE_ENV` ≠ production it is on only if `COOKIE_SECURE=true` was set | BLOCKED | — | `src/config.ts` | checklist |
| I10 | Restricted DB login on the live API (Neon) | non-superuser, no BYPASSRLS, separate from owner | not observable; `databaseRoleProblems()` only refuses in production, so on the Vercel API a wrong login is only a log warning | BLOCKED | `src/server.ts` | — | F-H1 |
| I11 | CI | build, typecheck, tests, audit, least privilege | builds/typechecks/tests api+admin+web and mobile; no `permissions:` block, actions pinned to tags (`@v4`), no `npm audit`/secret scan, push trigger only `main` and `production-remediation`; never observed running | FAIL | `.github/workflows/ci.yml` | — | F-M5 |
| I12 | Dockerfiles | non-root, no secrets baked, healthcheck | all three: non-root uid 10001, healthcheck, `.env` excluded by `.dockerignore`; public build args only. Never built (Docker not available here either) | PASS (static) / BLOCKED (build) | Dockerfiles | `apps/*/Dockerfile`, `.dockerignore` | F-L7 |
| I13 | docker-compose exposure | only the proxy public | db, minio, api, admin, web bound to `127.0.0.1`; required secrets enforced with `:?`; API forced to `NODE_ENV=production`, `COOKIE_SECURE=true`, `DEMO_MODE=false`, `STORAGE_DRIVER=s3` | PASS | `docker-compose.yml` | — | F-M4 |
| I14 | Deploy scripts | secrets generated, 600 perms, never echoed | `deploy/staging-bootstrap.sh`: `openssl rand -hex 32`, `umask 077`, `chmod 600`; no `set -x`; `staging-verify.sh` checks 600 | PASS | grep | `deploy/*.sh` | — |
| I15 | Caddy example | TLS, SSE unbuffered, body limit | yes; placeholders `example.com`; not run | PASS (static) | `deploy/Caddyfile` | — | — |

## 4. Findings

### F-H1 (HIGH) The Vercel API runs without `NODE_ENV=production`

Evidence: `GET https://timesync-api.vercel.app/api/v1/openapi.json` → 200 (full API map, 258 KB) and `/api/docs` →
200; both are mounted only when `!config.isProduction` (`apps/api/src/app.ts`). The HSTS header seen is Vercel's, not
helmet's (helmet sends HSTS only in production).

Impact while it stays this way: none of the production start-up refusals apply (`productionConfigErrors`: weak or
placeholder `JWT_SECRET`/`STORAGE_SIGNING_KEY`, missing `FIELD_ENCRYPTION_KEY`, missing or shared `APP_DATABASE_URL`,
`COOKIE_SECURE`, http URLs, `DEMO_MODE`); `databaseRoleProblems()` only warns, so the API may be running on an owner
or RLS-bypassing login; `COOKIE_SECURE` defaults to false; the full API description is public. Whether any of these
is actually wrong on Vercel cannot be seen from outside (I9, I10 BLOCKED).

Why it is probably set this way: the `vercel-hosting` branch stores photos with `STORAGE_DRIVER=db`, and
`productionConfigErrors` refuses anything but `s3`, so the Vercel build cannot start with `NODE_ENV=production`.

Fix (release owner + API agent): decide whether the Vercel deployment will carry customer data. If yes: either move
photos to S3 or let the API agent allow `db` in `productionConfigErrors` (H1); then set `NODE_ENV=production` and every
value in DEPLOYMENT_CHECKLIST.md on the Vercel API project; redeploy; confirm `/api/v1/openapi.json` answers 404 and
the sign-in `Set-Cookie` carries `Secure; HttpOnly; SameSite=Strict`. If no: label it a demo with fictional data only
and keep it off the launch path.

### F-M1 (MEDIUM) The deployed code and its hosting config are not in the audited branch

`vercel-hosting` (`bf7cb60`) = `ac8ee77` + 3 commits (migration 040 `stored_objects`, `STORAGE_DRIVER=db`,
`GET /health/sweep` with `CRON_SECRET`, app id `com.dhishaai.timesync`). None are in `prod-audit`. The Vercel
serverless entry, `vercel.json` / project settings and cron schedule are in no branch. What runs on Vercel therefore
cannot be reviewed or rebuilt from git. Reviewed here from the diff: `/health/sweep` compares the secret with
`timingSafeEqual` and answers 404 without it (good); `CRON_SECRET` has no length/placeholder rule. Fix: commit the
Vercel entry and config (without secrets), merge or rebase `vercel-hosting` onto the release branch, and add a
`CRON_SECRET` ≥ 32 chars rule (H2).

### F-M2 (MEDIUM) Rate limits are in process memory; `TRUST_PROXY` on Vercel unknown

All `express-rate-limit` stores are the default memory store. On Vercel each function instance keeps its own
counters, so login, signup, reset and export limits are per instance. If `TRUST_PROXY` is left at `loopback`,
`req.ip` is the platform's address and every user shares one per-address bucket (one client can exhaust the login
limit for everyone). The per-account database lockout (8 failures) still holds. Fix: on Vercel set `TRUST_PROXY=1`
(verify with a test request), and use a shared store (Redis/Upstash, or a Postgres-backed store) or Vercel's firewall
rate limiting for `/api/v1/auth/*` and `/api/v1/platform/auth/*`. docker-compose already reserves Redis for this.

### F-M3 (MEDIUM) One `JWT_SECRET` signs company and platform tokens; no rotation path

`lib/platform-auth.ts` derives the platform key from `JWT_SECRET` by HMAC, so one leaked value gives platform-wide
access. Tokens carry no key id and verification accepts one key, so rotating signs everyone out (acceptable, but must
be planned). Fix: a separate `PLATFORM_JWT_SECRET` (H3); document rotation (checklist).

### F-M4 (MEDIUM) docker-compose uses the MinIO root account as the application's S3 key

`MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` are `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY`, so the API holds full MinIO admin
rights. Fix: separate root credentials; create a user limited to the photo bucket (put/get/delete) in `minio-init`;
give the API only that user.

### F-M5 (MEDIUM) CI is not a release gate yet

No GitHub run has been observed; the workflow triggers on pushes to `main` and `production-remediation` and on pull
requests only; it has no `permissions:` block (the token gets the repository default), actions are pinned to tags,
and there is no dependency audit or secret scan. Fix: add `permissions: contents: read`, pin actions by SHA, add
`npm audit --omit=dev --audit-level=high` (root and mobile) and a secret scanner (e.g. gitleaks) job, add the release
branch, require the checks on `main`.

### F-L1 (LOW) `uuid` < 11.1.1 via exceljs

The advisory needs `v3/v5/v6` called with a `buf` argument. exceljs 4.4.0 imports only `v4`
(`node_modules/exceljs/lib/xlsx/xform/sheet/cf-ext/cf-rule-ext-xform.js`), so it is not reachable. The audit's only
fix downgrades exceljs to 3.4.0 (breaking). Fix: leave as is, or add `"overrides": { "uuid": "^11.1.1" }` and re-run the
Excel export tests (`exports`, `payroll-files`, `payroll-reports`).

### F-L2 (LOW) Mobile build-tool advisories

`glob`/`minimatch` in `@expo/cli`/`@expo/fingerprint` (moderate, ReDoS/AbortSignal), used at build time only. Fix: H4.

### F-L3 (LOW) Dashboard CSP allows inline scripts

`script-src 'self' 'unsafe-inline' … https://*.google.com https://*.googleapis.com` (`apps/admin/next.config.ts`).
React escaping is the main XSS defence; the CSP adds little against injected inline script. Fix: nonce-based CSP via
Next.js middleware, narrow Google hosts to what Maps uses (H5).

### F-L4 (LOW) Refresh endpoints rely on the global limit only

`POST /api/v1/auth/refresh` and `/platform/auth/refresh` have no dedicated limiter (1,200/min/address global). Tokens
are 256-bit random, so guessing is not practical; the cost is load. Fix: a modest per-address limiter (H6).

### F-L5 (LOW, fixed) `.gitignore` gaps

`.vercel/`, `credentials.json`, `keystore.properties`, `*.mobileprovision`, `*.sql.gz`, `*.bak`, `*.backup`, `*.log`
added. No tracked file matched. Commit `8fa7f8d`.

### F-L6 (LOW, fixed) `.env.example` incomplete

16 names the code reads were missing; added commented with defaults, so `npm run setup` is unchanged. Commit `5cc276a`.

### F-L7 (LOW) Containers

Base images by tag (`node:24-bookworm-slim`, `postgis/postgis:17-3.5`, `redis:7.4-alpine`), not digest; admin and web
runtime stages copy the whole build including dev dependencies; the API runs TypeScript through `tsx` at run time.
Fix: pin digests and refresh them on a schedule; `npm prune --omit=dev` or Next `output: 'standalone'` for the
runtime stage.

### F-L8 (LOW) `Access-Control-Allow-Origin: *` on Vercel static pages

Vercel adds it to prerendered pages (`/`, `/login`). No credentials and public content, so no data exposure. Fix: none
needed; on a custom host it disappears.

### F-I1 (INFO) Realistic-looking secrets in tests

`apps/api/test/security.test.ts` and `deploy-config.test.ts` contain high-entropy `JWT_SECRET` (`k3Vq…`, 36),
`STORAGE_SIGNING_KEY` (`Yt5R…`, 36), `FIELD_ENCRYPTION_KEY` (`I4k/…`, 44) and DB passwords (`Str0…`, `An0t…`) as
fixtures for the production-config rules. They are public now (git history, GitHub). Never reuse them; the
production checklist requires freshly generated values.

### F-I2 (INFO) History is already on GitHub

`origin` is a GitHub repository with branches up to `production-remediation` pushed. No secret is in history, so no
rotation is needed. Confirm the repository is private and limit collaborators.

### F-I3 (INFO) `@scarf/scarf`

Installed by `swagger-ui-dist`; its install script sends anonymous install analytics. Docker builds skip it
(`--ignore-scripts`). Set `SCARF_ANALYTICS=false` in CI if unwanted.

### F-I4 (INFO) Outdated majors (none blocking; do not upgrade before launch)

Root: `typescript` 5.9 → 7.0, `@types/node` 24 → 26, `dotenv` 17 → 18, `web-push` 3.6 → 4.0, `concurrently` 9 → 10,
`embedded-postgres` 18 beta → 19 beta (dev database only), `@types/nodemailer` 7 → 8. Minor/patch updates are available
for `@aws-sdk/*`, `jose` 6.2.18, `nodemailer` 10.6, `express-rate-limit` 8.7.5, `next`-adjacent packages, `vitest`.
Mobile: `@react-native-async-storage/async-storage` 2 → 3, `typescript` 6 → 7; Expo 58 patches. Next 16.4.6 and
React 19.3.1 are current. Schedule a dependency update after launch with the full test suite.

### F-I5 (INFO) `Vary: Origin` is sent only when the origin is allowed

Responses for other origins carry no `Vary: Origin`; API answers are `max-age=0`, so a shared cache does not keep
them. Fix: send `Vary: Origin` on every API response if a CDN cache is ever put in front.

## 5. Handoff to other agents

| ID | Owner | Where | What |
|---|---|---|---|
| H1 | API | `apps/api/src/config.ts` `productionConfigErrors` (on `vercel-hosting`) | It refuses every `STORAGE_DRIVER` but `s3`, so the Vercel build (`db`) cannot run with `NODE_ENV=production`. Decide: allow `db` (it is signed-token based like `local`, with the size limits of the database) or require S3 |
| H2 | API | same, `vercel-hosting` `config.jobs.cronSecret` | Add a rule: when `CRON_SECRET` is set it must be ≥ 32 chars and not a placeholder (as for `OPS_TOKEN`) |
| H3 | API | `apps/api/src/lib/platform-auth.ts` `key()` | Platform key is HMAC(`JWT_SECRET`). Consider a separate `PLATFORM_JWT_SECRET` (required in production) |
| H4 | Mobile | `apps/mobile/package-lock.json` | `npm audit fix` without `--force` moves `@expo/cli` to 58.1.22 and clears the 4 moderate advisories; run `npm test`, `npx tsc`, `npx expo-doctor` after |
| H5 | Admin | `apps/admin/next.config.ts` | Nonce-based CSP instead of `'unsafe-inline'`; narrow `*.google.com` |
| H6 | API | `apps/api/src/modules/auth/auth.routes.ts`, `modules/platform/platform.routes.ts`, `src/app.ts` | Dedicated limiter on both refresh routes; a shared rate-limit store option for multi-instance/serverless hosting |
| H7 | API / release | `apps/api/src/server.ts` | `databaseRoleProblems()` only refuses in production; consider refusing whenever `DATABASE_URL` is external |
| H8 | DB | migrations | 74 foreign keys without a supporting index (list in ARCHITECTURE_REPORT.md §3); index the ones used in joins or `ON DELETE` paths |
