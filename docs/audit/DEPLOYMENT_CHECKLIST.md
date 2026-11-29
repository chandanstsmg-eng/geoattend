# Production deployment checklist

Final version from the 29 Nov 2026 audit, branch `prod-audit` (all audit fixes merged). Vercel specifics and the
switch-over steps are in [VERCEL_PRODUCTION_READINESS.md](VERCEL_PRODUCTION_READINESS.md); open items in
[REMAINING_ISSUES.md](REMAINING_ISSUES.md). It complements [DEPLOYMENT.md](../DEPLOYMENT.md),
[UBUNTU-SERVER.md](../UBUNTU-SERVER.md), [BACKUPS.md](../BACKUPS.md), [GOOGLE-MAPS.md](../GOOGLE-MAPS.md) and
[EXTERNAL-DEPENDENCIES.md](../EXTERNAL-DEPENDENCIES.md); where they say more, they win. Findings referred to as
F-… are in [SECRETS_AND_DEPENDENCIES.md](SECRETS_AND_DEPENDENCIES.md).

Tick a box only with evidence (command output, screenshot, ticket). "Verify" lines name the check.

## 0. Decide before anything else

- [ ] **Which deployment is production?** Decided 29 Nov 2026: Vercel + Neon for launch, a company server later.
      The live Vercel projects still run the old, uncommitted demo build without production mode (F-H1, F-M1) until
      the switch-over plan (VERCEL_PRODUCTION_READINESS.md) is approved and run. `vercel-hosting` and the Vercel API
      build (`deploy/vercel/api/`) are now in `prod-audit`, and the Vercel entry forces `NODE_ENV=production`.
- [ ] Decisions D1–D3 made: a new Neon database for customers (not `geoattend_demo`) with a new
      `FIELD_ENCRYPTION_KEY`; where the demo lives afterwards (the production build refuses `DEMO_MODE`); a custom API
      domain before the launch phone app is built.
- [ ] The release is built from the release commit only (no files outside the repo), and no secrets are committed.
- [ ] CI green on the release commit on GitHub (F-M5). Repository private (F-I2).

## 1. API environment (required in production)

The API refuses to start with `NODE_ENV=production` if any of these is missing, a placeholder, too short, or an http /
localhost address (`productionConfigErrors`, `apps/api/src/config.ts`). Run `npm run config:check -w @geoattend/api`
on the server first: it prints names only.

| Variable | Value | Verify |
|---|---|---|
| `NODE_ENV` | `production` | `GET /api/v1/openapi.json` → 404 |
| `PUBLIC_API_URL` | public `https://` API address | config:check |
| `DASHBOARD_URL` | public `https://` dashboard address | config:check |
| `CORS_ORIGINS` | the dashboard origin(s) only, `https://` | GET with `Origin: https://evil.example` → no `Access-Control-*` headers |
| `TRUST_PROXY` | number of proxies in front (`1` behind Caddy/nginx/one load balancer); never `true` | request from two addresses → different `RateLimit-Policy` `pk` values |
| `DATABASE_URL` | owner login, **not** superuser, `?sslmode=require` | start-up log has no role warning |
| `APP_DATABASE_URL` | restricted tenant login: different user, no superuser, no BYPASSRLS | `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '<tenant>'` → f, f |
| `JWT_SECRET` | new random ≥ 48 chars | config:check |
| `STORAGE_SIGNING_KEY` | new random ≥ 48 chars, different from `JWT_SECRET` | config:check |
| `FIELD_ENCRYPTION_KEY` | `openssl rand -base64 32`; **back it up with the backup secrets** (losing it = bank account numbers unreadable) | config:check; stored in the secret manager and the backup vault |
| `COOKIE_SECURE` | `true` | sign in on the dashboard; `Set-Cookie` for `ga_at`/`ga_rt` has `Secure; HttpOnly; SameSite=Strict` |
| `DEMO_MODE` | `false` | `GET /api/v1/demo/status` → 404 |
| `STORAGE_DRIVER` | `s3` on a server; `db` on Vercel (allowed in production; `MAX_PHOTO_BYTES` ≤ 4 MiB there) | photo upload + view from a phone |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | bucket-scoped credentials (put/get/delete on `bucket/*`, ListBucket on AWS); **not** MinIO root (F-M4) | `s3-storage.test.ts` with `S3_TEST_*` against a separate test bucket |
| `PAYROLL_ENABLED` | `true` for the client release (per company the edition must include payroll) | owner sees Payroll |
| `PHOTO_AUTO_DELETE_ENABLED` | `false` until the legal review | — |
| `OPS_TOKEN` | random ≥ 32 chars (enables `/api/v1/ops/*`, `/health/jobs`) | `curl -H "Authorization: Bearer …" /api/v1/ops/health` → 200; without → 404 |
| `ALERT_WEBHOOK_URL` and/or `OPS_ALERT_EMAILS` | where operational alerts go | trigger a test alert |
| `JOBS_ENABLED` | `true` on exactly one process type, or `false` + `npm run worker` | `/api/v1/ops/jobs` shows runs |
| `CRON_SECRET` (Vercel only) | random ≥ 32 chars (the API refuses to start in production without it); Vercel Cron sends it | `/health/sweep` without it → 401 |
| `BACKUP_DIR`, `BACKUP_MAX_AGE_HOURS` | 26 where backup manifests are read; 0 on Vercel (no backups run there) | ops health shows the last backup |
| `UV_THREADPOOL_SIZE` | e.g. `8`, in the **process start environment** (Vercel project variable, compose, systemd `Environment=`), not in `.env`, which is read too late | start-up log reports the pool size; sign-in burst test (PERFORMANCE P3) |
| `SMTP_URL`, `EMAIL_FROM` | mail provider (password reset, invitations, alerts) | send a password reset to a test account |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | `npx web-push generate-vapid-keys`, new for production | browser push received |
| `EXPO_PUSH_ENABLED`, `EXPO_ACCESS_TOKEN` | only with an EAS project | push on a phone |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_SUMMARY_TEMPLATE`, `WHATSAPP_TEMPLATE_LANGUAGE` | optional | test summary |
| `LOG_LEVEL` | `info` | — |
| `ACCESS_TOKEN_TTL_SEC` 900, `REFRESH_TOKEN_TTL_DAYS` 30 | defaults | — |

Not required but set deliberately: `FACE_MATCH_PROVIDER`, `FACE_MATCH_THRESHOLD`, `MAX_PHOTO_BYTES`,
`UPLOAD_URL_TTL_SEC`, `DOWNLOAD_URL_TTL_SEC`, `PG_MAX_CONNECTIONS` (pool size vs the database's limit).
Tuning with safe defaults: `DB_STATEMENT_TIMEOUT_MS`, `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS`, `DASHBOARD_CACHE_MS`,
`EXPORT_CONCURRENCY`, `PASSWORD_HASH_CONCURRENCY`.

**Vercel:** the database URLs are `GA_DATABASE_URL` and `GA_APP_DATABASE_URL` and must be Neon's **direct** host;
the API refuses a `-pooler` host (the company setting needs a session connection). The restricted login must be
created with SQL (`CREATE ROLE`), not in the Neon console: a console role is a member of `neon_superuser` and the API
refuses it. Remove `DEMO_MODE` and `DEMO_PASSWORD`. `TRUST_PROXY` defaults to 1 on Vercel.

## 2. Dashboard and website build settings (fixed at build time)

| App | Variable | Value |
|---|---|---|
| admin | `GEOATTEND_RELEASE` | `true` (Dockerfile sets it; set it on Vercel too) |
| admin | `API_INTERNAL_URL` | the API address the dashboard server reaches |
| admin | `PHOTO_ORIGIN` | `https://` origin of the photo bucket (CSP `img-src`) |
| admin | `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, `NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID` | the restricted browser key (section 4) |
| web | `GEOATTEND_RELEASE`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_DASHBOARD_URL` | `https://` addresses |
| web | `NEXT_PUBLIC_CONTACT_PHONE`, `NEXT_PUBLIC_CONTACT_EMAIL`, `NEXT_PUBLIC_CONTACT_WHATSAPP` | public contact details |

- [ ] Nothing but `NEXT_PUBLIC_*` in the browser: `grep -r` for each server secret's first characters in
      `.next/static` of the release build finds nothing (audit S9 method).
- [ ] No `.map` files in `.next/static`.

## 3. Secrets to generate or rotate for launch

All new, generated on the production side, stored in a secret manager (or chmod-600 files per
`deploy/staging-bootstrap.sh`), never in git, chat or tickets.

| Secret | Generate | Rotation impact |
|---|---|---|
| `JWT_SECRET` | `openssl rand -base64 48` | everyone signs in again (company **and** platform sessions, F-M3) |
| `STORAGE_SIGNING_KEY` | `openssl rand -base64 48` | open upload/download links (≤ 5 min) fail |
| `FIELD_ENCRYPTION_KEY` | `openssl rand -base64 32` | **do not rotate** without a re-encryption tool: stored account numbers become unreadable |
| `BACKUP_ENCRYPTION_KEY` | `openssl rand -base64 32` | rotating is safe for new backups; **keep every old key** as long as backups made with it are retained (30 days off-site), or they cannot be restored |
| DB owner and tenant passwords (`PG_OWNER_PASSWORD`, `PG_TENANT_PASSWORD`, or the managed DB's) | provider / `openssl rand -hex 32` | update both URLs, restart |
| `PG_PASSWORD` (compose superuser) | `openssl rand -hex 32` | used once at init |
| S3 / MinIO application key | provider console, bucket-scoped | restart API |
| MinIO root (compose) | separate from the app key | — |
| `OPS_TOKEN`, `CRON_SECRET` | `openssl rand -hex 32` | update the monitor / cron |
| VAPID key pair | `npx web-push generate-vapid-keys` | browsers must re-subscribe |
| SMTP, WhatsApp, Expo tokens | provider | — |
| Google Maps keys | Google Cloud (section 4) | rebuild dashboard / app |
| Android upload / signing key | EAS-managed or keystore kept off git; record owner and backup (audit S13) | losing it blocks app updates |
| Initial owner / platform admin passwords | `npm run platform:admin`, invitation links | must change on first sign-in |

- [ ] None of the test fixture values (`k3Vq…`, `Yt5R…`, `I4k/…`, `Str0…`, `An0t…`; F-I1) or development `.env` values
      are reused.
- [ ] The Vercel demo's secrets are not reused in production.
- [ ] Platform administrators have TOTP enabled and recovery codes stored offline.

## 4. Google Maps keys

- [ ] **Browser key** (dashboard): Application restriction *Websites* = the production dashboard origin only
      (`https://<dashboard-domain>/*`; no `localhost`, no `*.vercel.app` unless that is production). API restriction:
      Maps JavaScript API, Places API (New), Geocoding API only.
- [ ] **Android key**: restriction *Android apps* = package of the production build (`com.dhishaai.timesync`, as
      `apps/mobile/app.config.ts` now builds it) + SHA-1 of the upload
      **and** Play App Signing certificates (and the sideload signing certificate if APKs are sideloaded). API
      restriction: Maps SDK for Android only.
- [ ] Separate keys for development; budget alert and per-API quotas on the billing account.
- [ ] Verify: on the production domain the live map loads with no console error and place search works; from another
      origin the key is refused.

## 5. HTTPS and headers

- [ ] TLS 1.2+ only, valid certificates for API, dashboard, website (and photo host), http → https redirect.
- [ ] `TRUST_PROXY` equals the real number of proxies.
- [ ] Response headers on each host match (observed on Vercel 29 Nov 2026 as the baseline):
      API: CSP `default-src 'self'`, `frame-ancestors 'none'`, HSTS, `nosniff`, `Referrer-Policy: no-referrer`, CORP
      `same-site`, no `X-Powered-By`. Dashboard/website: CSP, HSTS `max-age=31536000; includeSubDomains`, `nosniff`,
      `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`.
- [ ] `GET /api/v1/openapi.json` and `/api/docs` → 404 on production.
- [ ] Only 80/443 reachable from outside; database, MinIO, Redis bound to private addresses (compose binds
      `127.0.0.1`).
- [ ] SSE through the proxy is unbuffered (`flush_interval -1` in the Caddyfile).

## 6. Database

- [ ] PostgreSQL 17+ (PostGIS optional), TLS (`sslmode=require`), not publicly reachable or IP-restricted.
- [ ] Owner login without superuser; tenant login without superuser/BYPASSRLS; the API logs no role warning at start.
- [ ] Migrations: the API applies them at start under an advisory lock; take a backup before the first start of a new
      version; rollback scripts in `docs/migrations/`.
- [ ] Connection limits: `PG_MAX_CONNECTIONS` × instances below the server limit. On Vercel each instance can open up
      to 23 direct connections: Neon compute ≥ 1 CU, and watch connections in launch week (V-DB4).
- [ ] **Migration 044 locks `attendance_records` and `tracking_sessions`** while it copies the company onto every row
      (12–20 s on 87k records; the launch database is far smaller). Apply the release in a quiet hour. If it stops with
      "lock timeout" it changed nothing: run it again. Rollback: `docs/migrations/044_rollback.sql`.
- [ ] Isolation spot check after go-live: `npm test` passed on the release commit (`isolation`, `tenancy`,
      `penetration`, `roles`).

## 7. Backups and recovery

- [ ] Provider point-in-time recovery on, retention ≥ 7 days, **plus** `npm run db:backup:production` on a schedule
      (`deploy/geoattend-backup.timer`) with off-site copy (BACKUPS.md).
- [ ] Photos: with `STORAGE_DRIVER=db` (Vercel) they are in `stored_objects` and in every database backup. With `s3`
      back the bucket up separately (versioning or replication; no lifecycle expiry).
- [ ] **Key custody** (BACKUPS.md "Keys"): `FIELD_ENCRYPTION_KEY` and `BACKUP_ENCRYPTION_KEY` (plus `JWT_SECRET`, DB
      passwords) in the password manager, readable by two named people, labelled with their fingerprints
      (`npm run keys:fingerprint -w @geoattend/api`), **and** a sealed offline copy held by two people away from the
      servers and the bucket. Neither key is ever in a backup or the bucket. Today the only known copy of the Vercel
      `FIELD_ENCRYPTION_KEY` besides Vercel itself is a file in `D:\vdeploy\secrets` (not opened by the audit): move it.
- [ ] `BACKUP_ENCRYPTION_KEY` generated (`openssl rand -base64 32`, different from `FIELD_ENCRYPTION_KEY`) and set on the
      machine that runs `db:backup:production`, with `FIELD_ENCRYPTION_KEY_ID` (or the key); the job refuses to run in
      production without them.
- [ ] One restore drill with the custody copies only: `db:restore` must print "FIELD_ENCRYPTION_KEY matches the backup"
      and "one of N decrypted".
- [ ] A restore drill on a new database has been done on the production setup and timed (`npm run db:restore`
      creates a new database only).
- [ ] `BACKUP_MAX_AGE_HOURS` alert reaches someone.

## 8. Monitoring

- [ ] External uptime check on `GET /health` (API) and the dashboard `/login`.
- [ ] A monitor polls `GET /api/v1/ops/health` with `OPS_TOKEN`; `ALERT_WEBHOOK_URL` / `OPS_ALERT_EMAILS` tested end to
      end; a named person is on call for launch week.
- [ ] Logs retained (compose rotates 5 × 20 MB per container; ship them off the host if needed); check that no token
      or cookie appears (pino redaction).
- [ ] Rate limiting suited to the host: shared store or proxy/WAF limits on `/api/v1/auth/*` and
      `/api/v1/platform/auth/*` when there is more than one instance (F-M2). On Vercel: Firewall rules.
- [ ] Background jobs on Vercel: Hobby cron runs once a day; use Vercel Pro (`*/5`) or an external caller of
      `/health/sweep` every 5 minutes with `CRON_SECRET` (V-C5).
- [ ] Billing alerts: Google Maps, the database, storage, hosting.

## 9. Mobile release build

- [ ] Build with EAS profile `production` (`APP_VARIANT=production`, AAB) or `preview` (APK) from the release commit.
- [ ] `EXPO_PUBLIC_API_URL` = `https://` production API (the build refuses http in production); `ALLOW_CLEARTEXT`
      unset; cleartext traffic disabled (`expo-build-properties usesCleartextTraffic: false`).
- [ ] `GOOGLE_MAPS_ANDROID_API_KEY` = the restricted Android key; `EAS_PROJECT_ID` set if push is used.
- [ ] Package name final (section 4); `android.allowBackup: false` kept; permissions list unchanged (no microphone,
      no storage, no `SYSTEM_ALERT_WINDOW` outside development).
- [ ] Signing: EAS-managed credentials or a keystore kept outside git with its passwords in the secret manager;
      `credentials.json` / `keystore.properties` never committed (now in `.gitignore`).
- [ ] Mobile dependency advisories (F-L2): `npm audit fix` also moves Expo and native modules, so apply it only
      together with a build that is tested on a device; it was reverted in the audit for that reason.
- [ ] Device test plan passed on Xiaomi, Oppo, Vivo and a stock Android phone (ANDROID-DEVICE-TEST-PLAN.md) before
      offline/background tracking is promised to customers.
- [ ] Play Store: background-location declaration and prominent disclosure; privacy policy URL; data safety form.

## 10. Go / no-go

- [ ] Sections 0–9 ticked with evidence.
- [ ] HIGH finding F-H1 closed for the production deployment; MEDIUM findings accepted or fixed by the owner.
- [ ] Rollback path written down: previous image tag / Vercel deployment, database backup taken just before, owner
      of the decision.
