# iamin365 API on Vercel (prebuilt)

The API runs on Vercel as **one Node.js function** built from this repository and uploaded already built
(`vercel deploy --prebuilt`). The dashboard (`apps/admin`) and the website (`apps/web`) are ordinary Next.js
projects on Vercel. The database is Neon (PostgreSQL). Photos are stored in the database
(`STORAGE_DRIVER=db`, migration 040), because a Vercel function has no lasting disk.

| File | What it is |
|---|---|
| `src/env.ts` | Runs first. Maps `GA_DATABASE_URL` / `GA_APP_DATABASE_URL` to the names the API reads, **forces `NODE_ENV=production`**, ignores any `.env`, and on Vercel defaults `TRUST_PROXY=1`, `MAX_PHOTO_BYTES=4194304` and `BACKUP_MAX_AGE_HOURS=0` |
| `src/entry.ts` | The function. Imports the API from `../../../../apps/api/src` (this repository), runs the same start-up refusals as `server.ts`, checks the two database logins once per instance (503 until they are safe), runs due background jobs after a request at most once a minute (`waitUntil`) |
| `vercel-output.json` | Routes, the daily cron (`/health/sweep`, `30 0 * * *` UTC = 06:00 IST) and the function settings (Node 22, region `sin1`, 300 s) |
| `build.mjs` | Writes `out/.vercel/output/` (Build Output API v3). Never deploys, reads no secret |
| `function-lock.json` | Lock file for the packages installed next to the bundle (pdfkit, exceljs, pino, face models, swagger-ui-dist). Versions come from the root `package-lock.json` |
| `local-serve.mjs` | Serves the built function on this machine the way Vercel calls it (replaces `X-Forwarded-For`, `VERCEL=1`, tracks `waitUntil`), for a smoke test before deploying |
| `out/` | Build output. Git-ignored. `out/.vercel/project.json` (the project link) survives rebuilds |

Nothing in this folder holds a secret. All values live in the Vercel project's environment variables.

## Build

From a clean checkout of the release commit (Windows or Linux, Node 22 or newer):

```sh
git status                      # clean, on the commit you mean to deploy
npm ci                          # repository root
cd deploy/vercel/api
npm ci                          # @vercel/functions only
node build.mjs                  # → out/.vercel/output/  (about 4 minutes on Windows, most of it npm)
```

The last line names the bundle size, the external packages and the cron. If it says
`function-lock.json written (versions changed)`, a dependency moved in the root lock file: commit
`function-lock.json` with that change.

Optional smoke test of the built function against a **scratch** database (never Neon):

```sh
node --env-file=<throw-away env file> local-serve.mjs    # http://127.0.0.1:5480
```

The env file needs the variables in [Environment variables](#environment-variables), pointing at a scratch
PostgreSQL that has been migrated (`npx tsx scripts/migrate.ts` in `apps/api` with `GEOATTEND_ENV_FILE` set to
the same file). `docs/audit/VERCEL_PRODUCTION_READINESS.md` lists the checks that were run this way.

## Deploy

Deploying changes production. Do it only with the release owner's approval, after the database steps of the
switch-over plan (`docs/audit/VERCEL_PRODUCTION_READINESS.md`).

1. Link the output folder to the Vercel project once per machine. Either copy the existing link
   (`D:\vdeploy\apibuild\out\.vercel\project.json` → `deploy/vercel/api/out/.vercel/project.json`), or run
   `vercel link` inside `deploy/vercel/api/out` and choose the existing API project (`geoattend-api`, served as
   `iamin365-api.vercel.app`). `vercel link` writes only the local file.
2. Write down the deployment that is live now (for rollback): Vercel dashboard → project → Deployments → the one
   marked *Current*, or `vercel ls geoattend-api --prod` (read-only).
3. Build (above), then from `deploy/vercel/api/out`:

   ```sh
   vercel deploy --prebuilt --prod
   ```

   `--prebuilt` uploads `out/.vercel/output` as it is; Vercel does not build anything. The project's
   environment variables (including `CRON_SECRET` for the cron) are attached to the deployment when it is
   created: set them **before** this command; a later change needs another deploy.
4. Smoke checks (each must hold; any failure → roll back):

   ```sh
   API=https://iamin365-api.vercel.app
   curl -s $API/health                                          # {"status":"ok","database":"ok"}
   curl -s -o /dev/null -w '%{http_code}\n' $API/api/v1/openapi.json   # 404 (production mode)
   curl -s -o /dev/null -w '%{http_code}\n' $API/api/docs              # 404
   curl -s -o /dev/null -w '%{http_code}\n' $API/health/sweep          # 401 (CRON_SECRET set, none sent)
   curl -s -D - -o /dev/null -X POST -H 'content-type: application/json' \
        -d '{"email":"nobody@example.invalid","password":"x","client":"web"}' $API/api/v1/auth/login \
        | grep -i -E 'ratelimit-policy|strict-transport'
   ```

   - The `RateLimit-Policy` `pk=` values must be the same when the last command is repeated with
     `-H 'X-Forwarded-For: 203.0.113.9'` (a client cannot choose its rate-limit key), and different when it is
     run from another network (a phone on mobile data). Repeat through the dashboard
     (`https://iamin365-admin.vercel.app/api/v1/auth/login`) to see which address the API sees for dashboard
     traffic (see the readiness report, V-RL3).
   - Sign in on the dashboard: the `ga_at`, `ga_rt` and `ga_csrf` cookies are `Secure` (browser dev tools).
   - Phone: sign in, take an attendance photo; the dashboard shows it.
   - Vercel → project → Logs: no `Refusing to start` or `database logins are unsafe`.
   - Vercel → project → Settings → Cron Jobs lists `/health/sweep`; after its next run (06:00 IST) its log shows 200.

## Roll back

Instant, no rebuild: Vercel dashboard → project → Deployments → the previous production deployment → **Instant
Rollback** (or `vercel rollback <deployment-url>`). It also restores that deployment's cron and its copy of
`CRON_SECRET`. On the Hobby plan only the immediately previous production deployment can be restored.

Each deployment keeps the environment variables it was created with (editing a variable changes nothing until
the next deploy), so a rollback also brings back the old values. What a rollback does **not** undo is anything
done to the database: migrations (`docs/migrations/<NNN>_rollback.sql`) and login passwords (if the switch
changed the `geoattend_tenant` password, the old deployment cannot connect until the old password is set again).
The switch-over plan avoids changing that password for this reason.

## Environment variables

Set in Vercel → project → Settings → Environment Variables, for **Production** (and Preview only if previews
use a separate scratch database — never the production one). Mark secrets *Sensitive*. Names only here; values
never go in git or in chat.

### API project (`geoattend-api` / iamin365-api.vercel.app)

Required — the function refuses to start without them (`apps/api/src/config.ts` `productionConfigErrors`):

| Name | Value | How to generate / where from |
|---|---|---|
| `GA_DATABASE_URL` | owner login, **direct** Neon host (no `-pooler`), `?sslmode=require` | Neon console → Connection details, pooling **off**, role = the owner (e.g. `neondb_owner`), database = the production database |
| `GA_APP_DATABASE_URL` | `geoattend_tenant` login, same direct host and database | password set with SQL (see [Neon database logins](#neon-database-logins)) |
| `JWT_SECRET` | ≥ 32 random characters | `openssl rand -base64 48` (or `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`). Changing it signs everyone out, phones included |
| `STORAGE_SIGNING_KEY` | ≥ 32 random characters, different from `JWT_SECRET` | same command, new value. Changing it only cuts photo links in flight (≤ 5 min) |
| `FIELD_ENCRYPTION_KEY` | 32 random bytes, base64 | `openssl rand -base64 32` for a **new** database. For a database that already holds bank account numbers, keep the key it was written with (changing it makes them unreadable); keep a copy with the backups |
| `CRON_SECRET` | ≥ 32 characters, letters/digits/`-`/`_` only | `openssl rand -hex 32`. Vercel's cron sends it as `Authorization: Bearer …` |
| `PUBLIC_API_URL` | `https://iamin365-api.vercel.app` (or the custom domain) | photo upload links are built from it |
| `DASHBOARD_URL` | `https://iamin365-admin.vercel.app` (or custom) | links in e-mails and summaries |
| `CORS_ORIGINS` | `https://iamin365-admin.vercel.app` (comma-separated if several) | |
| `TRUST_PROXY` | `1` | Vercel's edge replaces `X-Forwarded-For` with the address it saw; one trusted hop makes `req.ip` that address. Never `true` (refused). Defaulted to `1` by `env.ts` on Vercel |
| `COOKIE_SECURE` | `true` | (default in production; `false` is refused) |
| `STORAGE_DRIVER` | `db` | photos in `stored_objects` (migration 040) |

Must **not** be set (or must be `false`): `DEMO_MODE` (refused in production), `DEMO_PASSWORD`, `STORAGE_LOCAL_DIR`,
`PG_*`, `GEOATTEND_ENV_FILE`. `NODE_ENV` may be left unset: `env.ts` sets `production` whatever the project says.
The Neon integration's own `DATABASE_URL`/`DATABASE_URL_UNPOOLED`/`PG*` may stay; `GA_*` take precedence.

Recommended:

| Name | Value |
|---|---|
| `MAX_PHOTO_BYTES` | `4194304` (Vercel refuses request bodies over 4.5 MB; `env.ts` defaults to this on Vercel; production accepts 1–10485760 with `db`) |
| `BACKUP_MAX_AGE_HOURS` | `0` (no backup folder on Vercel; Neon's restore is the backup; defaulted by `env.ts`) |
| `OPS_TOKEN` | `openssl rand -hex 32` — enables `/health/jobs` and `/api/v1/ops` for monitoring |
| `ALERT_WEBHOOK_URL` and/or `OPS_ALERT_EMAILS` | where operational alerts go (https only) |
| `SMTP_URL`, `EMAIL_FROM`, `ALERT_EMAIL_RECIPIENTS` | e-mail (password resets, invitations, summaries). Without `SMTP_URL` no account e-mail is sent |
| `PAYROLL_ENABLED` | `true` if payroll is sold at launch |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | `npx web-push generate-vapid-keys` (new for production); subject `mailto:<ops address>` |
| `EXPO_PUSH_ENABLED`, `EXPO_ACCESS_TOKEN` | phone push (Expo account → Access tokens) |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_SUMMARY_TEMPLATE`, `WHATSAPP_TEMPLATE_LANGUAGE` | daily summaries on WhatsApp (Meta Business) |
| `FACE_MATCH_PROVIDER`, `FACE_MATCH_THRESHOLD` | `local` (default) or `off`; threshold in % |
| `PHOTO_AUTO_DELETE_ENABLED` | leave `false` until the retention rules are approved |
| `LOG_LEVEL` | `info` |

#### Load limits per instance (`apps/api/src/lib/busy.ts`, `lib/threadpool.ts`)

Vercel runs the API as many instances of one function: it starts more when requests arrive faster than the running
ones answer, and one instance may serve several requests at once (in-function concurrency). Every limit below is
**per instance**, so the platform total is the limit × the number of instances Vercel has running; the in-memory rate
limits are per instance in the same way. More instances do not make the database faster: the dashboard and the
reports are limited by Neon's compute (P1), so on a busy day raise the Neon compute size, not only the function count.

| Name | Default | What it does |
|---|---|---|
| `UV_THREADPOOL_SIZE` | unset = libuv's 4 | libuv's thread pool: password hashing (scrypt), file I/O, DNS look-ups of new database connections. Only a value in the environment the function **starts** with counts (a project variable does): libuv creates the pool while Node loads the code, so no code can change it (measured, see the report). With 4, at most 3 sign-ins hash at once per instance. Optional: `6`–`8` lets an instance hash 5–7 at once, which only helps if the function has that many CPUs |
| `PASSWORD_HASH_CONCURRENCY` | thread pool − 1 (at least 1) | sign-ins hashing at once; the other thread stays free for files and new database connections (a full pool once delayed a database connection past its 5 s limit: 503 DATABASE_UNAVAILABLE) |
| `PASSWORD_QUEUE`, `PASSWORD_WAIT_MS` | 100, 18000 | sign-ins waiting for a hash (18 s: under the phone app's 20 s request timeout, so a phone gets a clear answer); beyond either, `503 SIGN_IN_BUSY` with `Retry-After: 5` |
| `EXPORT_CONCURRENCY`, `EXPORT_QUEUE`, `EXPORT_WAIT_MS` | 2, 8, 90000 | heavy report files (Excel, PDF, long CSVs, all-employee statements) built at once and waiting; beyond either, `503 EXPORTS_BUSY` with `Retry-After: 30`. JSON report screens are not limited |

None of these needs to be set for launch.

### Dashboard project (iamin365-admin.vercel.app, `apps/admin`)

| Name | Value |
|---|---|
| `GEOATTEND_RELEASE` | `true` (release build: refuses to build without the two below) |
| `API_INTERNAL_URL` | `https://iamin365-api.vercel.app` (the dashboard proxies `/api/*` and `/health` there) |
| `PHOTO_ORIGIN` | `https://iamin365-api.vercel.app` — must be https; with `STORAGE_DRIVER=db` photo links are same-origin (`/api/v1/storage/object`), so this only widens `img-src` to the API |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, `NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID` | browser Maps key, restricted to the dashboard's referrer (docs/GOOGLE-MAPS.md) |

### Website project (iamin365-site.vercel.app, `apps/web`)

| Name | Value |
|---|---|
| `GEOATTEND_RELEASE` | `true` (refuses non-https addresses below) |
| `NEXT_PUBLIC_SITE_URL` | `https://iamin365-site.vercel.app` (or custom) |
| `NEXT_PUBLIC_DASHBOARD_URL` | `https://iamin365-admin.vercel.app` |
| `NEXT_PUBLIC_CONTACT_EMAIL`, `NEXT_PUBLIC_CONTACT_PHONE`, `NEXT_PUBLIC_CONTACT_WHATSAPP` | public contact details |

`NEXT_PUBLIC_*` values are compiled into the pages: change them, then redeploy the project.

### Phone app (build time, not Vercel)

`EXPO_PUBLIC_API_URL` = `PUBLIC_API_URL` (apps/mobile/README.md). App id `com.dhishaai.timesync`, link scheme `timesync`.

## Database migrations

The function never migrates. Before deploying code that adds migrations, from a trusted workstation, with
`DATABASE_URL=<owner URL of the target database, direct host>` as the only line of a throw-away env file
(delete it afterwards):

```sh
cd apps/api
GEOATTEND_ENV_FILE=<that file> npx tsx scripts/migrate.ts
```

Back up first (switch-over plan). Each migration has `docs/migrations/<NNN>_rollback.sql`.

## Neon database logins

Production mode needs two logins on the production database, as on any server (docs/COMPANY-ISOLATION.md):

| | Owner (`GA_DATABASE_URL`) | Restricted (`GA_APP_DATABASE_URL`) |
|---|---|---|
| Neon role | the project's owner role (e.g. `neondb_owner`), which is not a superuser on Neon | `geoattend_tenant`, **created with SQL** |
| Owns the tables, runs migrations | yes | no |
| Row-level security applies | no | **yes**: every signed-in request and every job runs on it |

On Neon, a role made in the **console, the API or `neon roles create`** is a member of `neon_superuser`, which has
`BYPASSRLS`, `CREATEROLE` and `CREATEDB`: one `SET ROLE` away from every company. A role made with `CREATE ROLE`
in SQL is not. Migration 025 creates `geoattend_tenant` with SQL if it does not exist, so a database migrated by
the owner normally has the right role. The API checks all of this when an instance starts and answers 503 to
every request while anything is wrong (Vercel log: `database logins are unsafe`, with the reasons).

The pooled Neon address (host with `-pooler`, PgBouncer in transaction mode) must not be used for either login:
the company of a request is set on its connection. The API refuses such a URL in production.

### Verify (read-only)

Neon console → SQL Editor → the production database, as the owner role. Every statement only reads.

```sql
-- V1 server, database and the login running this
SELECT version(), current_database(), current_user;

-- V2 the logins. Expected: geoattend_tenant f,f,f,f,f,t; the owner rolsuper = f.
SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication, rolcanlogin
FROM pg_roles WHERE rolname IN (current_user, 'geoattend_tenant', 'neon_superuser') ORDER BY rolname;

-- V3 roles the restricted login can become (directly or not). Expected: 0 rows.
SELECT x.rolname, x.rolsuper, x.rolbypassrls, x.rolcreaterole
FROM pg_roles r JOIN pg_roles x ON x.oid <> r.oid
WHERE r.rolname = 'geoattend_tenant' AND pg_has_role(r.oid, x.oid, 'MEMBER');

-- V4 who owns the schema's objects. Expected: only the owner login, never geoattend_tenant.
SELECT pg_get_userbyid(c.relowner) AS owner, c.relkind, count(*)
FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','S')
GROUP BY 1, 2 ORDER BY 1, 2;

-- V5 the restricted login cannot become the owner. Expected: f.
SELECT pg_has_role('geoattend_tenant', (SELECT relowner FROM pg_class WHERE oid = 'public.users'::regclass), 'MEMBER') AS tenant_can_become_owner;

-- V6 every table the restricted login can read has row-level security on. Expected: 0 rows.
SELECT c.relname FROM pg_class c
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
  AND has_table_privilege('geoattend_tenant', c.oid, 'SELECT') AND NOT c.relrowsecurity;

-- V7 the company policies exist. Expected: 53 at migration 040 (more once later migrations add tables).
SELECT count(*) AS tables_with_policy FROM pg_policies WHERE schemaname = 'public' AND policyname = 'company_isolation';

-- V8 photo, migration and platform tables are closed to the restricted login. Expected: f, f, f.
SELECT t AS table_name, has_table_privilege('geoattend_tenant', t, 'SELECT') AS tenant_can_read
FROM unnest(ARRAY['stored_objects', 'schema_migrations', 'platform_admins']) AS t;

-- V9 newest migrations. Expected first row: 040_stored_objects (or the newest file in apps/api/src/db/migrations).
SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 3;

-- V10 which logins the live API uses now. After the switch both the owner and geoattend_tenant appear.
SELECT usename, application_name, state, count(*) FROM pg_stat_activity
WHERE datname = current_database() GROUP BY 1, 2, 3 ORDER BY 1;
```

These statements were run against a scratch PostgreSQL shaped like Neon (owner in a `neon_superuser`-like role,
tenant created by the owner with SQL) and gave exactly the expected results; see the readiness report (V-DB rows).

### Create or fix (changes the database: approval first, backup first)

- **`geoattend_tenant` does not exist** (V2 has no row for it): as the owner,

  ```sql
  CREATE ROLE geoattend_tenant LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '<new>';
  ```

  `<new>` from `openssl rand -hex 24` (hex needs no escaping in a URL). Then run the migrations
  ([Database migrations](#database-migrations)): 025 grants it what it needs and creates the policies.
- **V3 returns rows** (the role was made in the Neon console): try, as the owner,
  `REVOKE neon_superuser FROM geoattend_tenant;` and run V3 again. If Neon refuses, stop: the role has to be
  replaced by one created with SQL, and the policies point at it. Plan that as its own change, not a launch-day step.
- **V2 shows `t` anywhere but `rolcanlogin` for `geoattend_tenant`**:
  `ALTER ROLE geoattend_tenant NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;`
- **V4 lists `geoattend_tenant`**: `ALTER TABLE <name> OWNER TO <owner role>;` for each object listed.
- **The restricted login's password.** The role is shared by every database of the Neon project. While
  `GA_APP_DATABASE_URL` was unset, the API derived its password from the owner's
  (`apps/api/src/db/pool.ts` `derivedTenantUrl`). Production must set `GA_APP_DATABASE_URL` explicitly. Two ways:
  1. *Keep the current password* (no database change; a rollback keeps working). The derived password is the hex
     SHA-256 of `geoattend-tenant-login:<owner password>`. On a trusted machine, with the owner URL in the
     environment variable `OWNER_URL` (so it is not in the shell history), this prints the tenant URL to paste
     into Vercel; run it in your own terminal only:

     ```sh
     node -e "const u=new URL(process.env.OWNER_URL);const p=require('crypto').createHash('sha256').update('geoattend-tenant-login:'+decodeURIComponent(u.password)).digest('hex');u.username='geoattend_tenant';u.password=p;console.log(u.toString())"
     ```

     If `GA_APP_DATABASE_URL` is already set on the project, keep that value instead.
  2. *New password* (`ALTER ROLE geoattend_tenant PASSWORD '<new>';`): every deployment still using the old one
     stops connecting, including the one a rollback would restore. Do it as a separate change after launch.

## Moving to the company's own server later

The same code runs on a server (`npm start` / `server.ts`, or `docker-compose.yml`; docs/DEPLOYMENT.md,
docs/UBUNTU-SERVER.md). Nothing in this folder is used there. What changes:

| Topic | On Vercel now | On the company server |
|---|---|---|
| Process | one function per request; jobs after requests (`waitUntil`) and the daily cron | one long-running API (`JOBS_ENABLED=true`, jobs every 15 s) or API + `npm run worker` |
| Database URLs | `GA_DATABASE_URL`, `GA_APP_DATABASE_URL` | `DATABASE_URL`, `APP_DATABASE_URL` (the `GA_*` mapping is Vercel-only) |
| Roles | Neon owner role + `geoattend_tenant` | `geoattend_owner` + `geoattend_tenant` (docs/COMPANY-ISOLATION.md, `docker/db-init/01-roles.sh`) created **before** the restore |
| Photos | `STORAGE_DRIVER=db` (in the database, so a `pg_dump` carries them) | either keep `db` (accepted in production; `docker-compose.yml` sets `s3`, change that line) or move to the MinIO bucket (`s3`): that needs a one-off copy of `stored_objects` rows to objects with the same keys, which is **not written yet** |
| `MAX_PHOTO_BYTES` | 4 MiB (Vercel's 4.5 MB body limit) | may go back to 5 MiB; Caddy's `request_body` limit must stay above it |
| `TRUST_PROXY` | `1` (Vercel's edge replaces `X-Forwarded-For`) | `1` **only** with Caddy in front and the API port bound to 127.0.0.1 (as in `docker-compose.yml`). Exposed directly, `TRUST_PROXY=1` would let a client pick its own rate-limit key (seen in the local test) |
| `CRON_SECRET` | required, Vercel cron calls `/health/sweep` | optional; unset removes the endpoint |
| Backups | Neon point-in-time restore; `BACKUP_MAX_AGE_HOURS=0` | `deploy/geoattend-backup.*` + `BACKUP_MAX_AGE_HOURS=26` (production default) so a missed backup raises an alert |
| Rate limits | in memory per function instance (weak) | in memory in one process (effective); a shared store only for several API processes |
| Secrets | Vercel environment variables | `.env` with mode 600 (`deploy/staging-bootstrap.sh`). Move `FIELD_ENCRYPTION_KEY` **unchanged** (bank account numbers); keep `JWT_SECRET` to avoid signing everyone out |

Moving the data: stop writes (stop the Vercel API or show a maintenance page), take a Neon branch as a fallback,
`pg_dump -Fc --no-owner` over the **direct** Neon address (keep privileges: the grants to `geoattend_tenant` are in
the dump; row-level policies always are), create both roles on the server first, `pg_restore --no-owner` as the
server's owner login (`npm run db:restore` wraps this; docs/BACKUPS.md), run checks V2–V9 above on the server,
start the API, smoke-test, then switch DNS.

**Do this now to make the move cheap:** give the API a custom domain on Vercel (e.g. `api.<company domain>`) and
build the phone app against it. Then moving is a DNS change; with `iamin365-api.vercel.app` baked into the
app, every phone needs an app update.

## Addresses (24 Dec 2026)

The product was renamed iamin365. The projects now answer on `iamin365-api.vercel.app`, `iamin365-admin.vercel.app` and
`iamin365-site.vercel.app`. The old `timesync-site` and `timesync-admin` addresses redirect (308) to the new ones;
`timesync-api.vercel.app` still serves the API directly (no redirect), because app versions up to 1.1.0 call it.
`CORS_ORIGINS` lists both the old and the new dashboard and site origins.
