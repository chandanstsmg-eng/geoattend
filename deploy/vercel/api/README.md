# TimeSync API on Vercel (prebuilt)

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
   `timesync-api.vercel.app`). `vercel link` writes only the local file.
2. Write down the deployment that is live now (for rollback): Vercel dashboard → project → Deployments → the one
   marked *Current*, or `vercel ls geoattend-api --prod` (read-only).
3. Build (above), then from `deploy/vercel/api/out`:

   ```sh
   vercel deploy --prebuilt --prod
   ```

   `--prebuilt` uploads `out/.vercel/output` as it is; Vercel does not build anything. Environment variables
   are read by the function at run time, and `CRON_SECRET` is captured by the deployment for its cron.
4. Smoke checks (each must hold; any failure → roll back):

   ```sh
   API=https://timesync-api.vercel.app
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
     (`https://timesync-admin.vercel.app/api/v1/auth/login`) to see which address the API sees for dashboard
     traffic (see the readiness report, V-RL3).
   - Sign in on the dashboard: the `ga_at`, `ga_rt` and `ga_csrf` cookies are `Secure` (browser dev tools).
   - Phone: sign in, take an attendance photo; the dashboard shows it.
   - Vercel → project → Logs: no `Refusing to start` or `database logins are unsafe`.
   - Vercel → project → Settings → Cron Jobs lists `/health/sweep`; after its next run (06:00 IST) its log shows 200.

## Roll back

Instant, no rebuild: Vercel dashboard → project → Deployments → the previous production deployment → **Instant
Rollback** (or `vercel rollback <deployment-url>`). It also restores that deployment's cron and its copy of
`CRON_SECRET`. On the Hobby plan only the immediately previous production deployment can be restored.

Environment variables are not versioned with deployments: if the switch changed them (e.g. removed
`DEMO_MODE`), put the old values back **before** rolling back to a deployment that expects them, or that
deployment may refuse to start. Database migrations are not rolled back by this; see
`docs/migrations/<NNN>_rollback.sql` and the switch-over plan.

## Environment variables

Set in Vercel → project → Settings → Environment Variables, for **Production** (and Preview only if previews
use a separate scratch database — never the production one). Mark secrets *Sensitive*. Names only here; values
never go in git or in chat.

### API project (`geoattend-api` / timesync-api.vercel.app)

Required — the function refuses to start without them (`apps/api/src/config.ts` `productionConfigErrors`):

| Name | Value | How to generate / where from |
|---|---|---|
| `GA_DATABASE_URL` | owner login, **direct** Neon host (no `-pooler`), `?sslmode=require` | Neon console → Connection details, pooling **off**, role = the owner (e.g. `neondb_owner`), database = the production database |
| `GA_APP_DATABASE_URL` | `geoattend_tenant` login, same direct host and database | password set with SQL (see [Neon database logins](#neon-database-logins)) |
| `JWT_SECRET` | ≥ 32 random characters | `openssl rand -base64 48` (or `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`). Changing it signs everyone out, phones included |
| `STORAGE_SIGNING_KEY` | ≥ 32 random characters, different from `JWT_SECRET` | same command, new value. Changing it only cuts photo links in flight (≤ 5 min) |
| `FIELD_ENCRYPTION_KEY` | 32 random bytes, base64 | `openssl rand -base64 32` for a **new** database. For a database that already holds bank account numbers, keep the key it was written with (changing it makes them unreadable); keep a copy with the backups |
| `CRON_SECRET` | ≥ 32 characters, letters/digits/`-`/`_` only | `openssl rand -hex 32`. Vercel's cron sends it as `Authorization: Bearer …` |
| `PUBLIC_API_URL` | `https://timesync-api.vercel.app` (or the custom domain) | photo upload links are built from it |
| `DASHBOARD_URL` | `https://timesync-admin.vercel.app` (or custom) | links in e-mails and summaries |
| `CORS_ORIGINS` | `https://timesync-admin.vercel.app` (comma-separated if several) | |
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

### Dashboard project (timesync-admin.vercel.app, `apps/admin`)

| Name | Value |
|---|---|
| `GEOATTEND_RELEASE` | `true` (release build: refuses to build without the two below) |
| `API_INTERNAL_URL` | `https://timesync-api.vercel.app` (the dashboard proxies `/api/*` and `/health` there) |
| `PHOTO_ORIGIN` | `https://timesync-api.vercel.app` — must be https; with `STORAGE_DRIVER=db` photo links are same-origin (`/api/v1/storage/object`), so this only widens `img-src` to the API |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, `NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID` | browser Maps key, restricted to the dashboard's referrer (docs/GOOGLE-MAPS.md) |

### Website project (timesync-site.vercel.app, `apps/web`)

| Name | Value |
|---|---|
| `GEOATTEND_RELEASE` | `true` (refuses non-https addresses below) |
| `NEXT_PUBLIC_SITE_URL` | `https://timesync-site.vercel.app` (or custom) |
| `NEXT_PUBLIC_DASHBOARD_URL` | `https://timesync-admin.vercel.app` |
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
