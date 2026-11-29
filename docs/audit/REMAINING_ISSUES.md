# Remaining issues

29 Nov 2026, branch `prod-audit` with every audit fix merged. This lists only what is **not** closed. Everything
fixed, with its commit and test, is in [SECURITY_AUDIT_REPORT.md](SECURITY_AUDIT_REPORT.md) §3 and in the area
reports. No CRITICAL issue was found, and no HIGH issue is open in the code.

Status words: **OPEN** (work not done), **DECISION** (the owner of the product must choose), **BLOCKED** (cannot be
tested from the audit machine: needs credentials, a device or the live hosting), **ACCEPTED** (known limit, documented).

## A. Must be done before customers use it (go-live blockers)

These are not code defects. They are steps on the live hosting that the audit was not allowed to take.

| # | Item | Why it blocks | Who | Source |
|---|---|---|---|---|
| A1 | **Run the Vercel switch-over** (steps 1–9). The live projects still run the old demo build without production mode: the API map is public and production checks are off. | The fixed code is not deployed (F-H1) | User approves, ops runs | VERCEL_PRODUCTION_READINESS.md |
| A2 | **New Neon database for customers** (not `geoattend_demo`), restricted login created with SQL, direct (non-pooler) host, new `FIELD_ENCRYPTION_KEY`, new `JWT_SECRET` / `STORAGE_SIGNING_KEY` / `CRON_SECRET`. | Demo data and demo secrets must not carry into production | User decides (D1), ops | DEPLOYMENT_CHECKLIST §0, §1, §3 |
| A3 | **Key custody**: `FIELD_ENCRYPTION_KEY` and the new `BACKUP_ENCRYPTION_KEY` in a password manager two named people can read, plus a sealed offline copy. Move the copy now in `D:\vdeploy\secrets`. | Losing the field key makes every stored bank account number unreadable, and no backup can bring it back | User / ops | BACKUP_AND_RECOVERY_PLAN.md, CHECKLIST §7 |
| A4 | **Backups on the real setup**: Neon paid plan with ≥ 7 days of history, plus the nightly encrypted `db:backup:production` from another machine to an off-site bucket, with a backup-age alert that reaches a person. Then one timed restore drill with the custody keys only. | With the free plan the history is 6 h and there is no second copy (RPO today: none tested on Neon) | User picks plan and machine, ops sets up | BACKUP_AND_RECOVERY_PLAN.md |
| A5 | **Background jobs every 5 minutes** on Vercel: Pro cron or an external caller of `/health/sweep`. | Hobby cron runs once a day, so absence marking, alerts and clean-up would lag by a day (V-C5) | User decides | VERCEL V-C5 |
| A6 | **`UV_THREADPOOL_SIZE=8` as a Vercel project variable.** | Without it the sign-in fix is only partly effective (P3) | Ops | PERFORMANCE P3 |
| A7 | **Rate limits shared across instances**: Vercel Firewall rules on `/api/v1/auth/*` and `/api/v1/platform/auth/*`. | Limits are per instance today, so more instances mean more password guesses allowed (F-M2) | Ops | SECRETS F-M2 |
| A8 | **Phone tests on real devices** (WF-B1–B9): GPS, permission prompts, mock-location app, airplane mode and later sync, background and reboot, clock change, push, shared phone, SOS. | Not possible without a phone; these are core workflows that must not be marked as passed | Tester with Xiaomi / Oppo / Vivo / stock Android | END_TO_END_TEST_REPORT.md, ANDROID-DEVICE-TEST-PLAN.md |
| A9 | **Release phone app built from the release commit** (package `com.dhishaai.timesync`, `https://` API URL, restricted Android Maps key with the signing SHA-1). The APK in use was built outside the repo. | Shipped binary must match audited code (MB-16) | Developer / ops | CHECKLIST §4, §9 |
| A10 | **Live smoke checks after the switch-over**: `/api/v1/openapi.json` → 404, `Secure; HttpOnly` cookies, restricted login refused if it can bypass row security, the address the API sees for dashboard traffic, one sign-in and one check-in on each role. | Cannot be checked before deployment (BLOCKED items in §C) | Ops | VERCEL smoke checks |
| A11 | **Apply migration 044 at a quiet hour** (locks the attendance tables for seconds; reruns cleanly on lock timeout). | Avoids a short pause in check-ins | Ops | CHECKLIST §6 |

## B. Decisions for the product owner

| # | Decision | Recommendation |
|---|---|---|
| B1 | Where the demo lives after the switch-over (D2) | Separate Vercel project or local only |
| B2 | Custom API domain before the launch phone app is built (D3) | Yes: the domain is compiled into the app |
| B3 | AUTH-07: eight wrong passwords lock any account for a while, so someone who knows an e-mail can lock that person out | Accept for launch; add an owner alert on lockouts next |
| B4 | AUTH-08 (anyone can use up a person's reset e-mails for an hour), AUTH-19 (sign-up reveals that an e-mail is registered), RES-01 (an import of 500 employees hashes 500 passwords in one request) | Accept for launch |
| B5 | AUTH-09: a company user may "change" a password to the same password | Small change; can wait |
| B6 | How long to keep coordinates outside the location table (sessions, evidence, absences, SOS, audit data) | Set a period in the privacy policy |
| B7 | Whether to delete old photos automatically (`PHOTO_AUTO_DELETE_ENABLED`) | After legal review; off until then |
| B8 | Play Integrity before relying on the "block attendance" policy for mock location / rooted phones | Those flags are reported by the phone itself; treat them as warnings until then |
| B9 | Repository private and collaborator list reviewed (F-I2) | Confirm |
| B10 | Whether payroll is enabled at launch (`PAYROLL_ENABLED`) and which mail / push providers are used | As decided for the client release |

## C. Blocked verifications (not passed, not failed)

| What | Why it could not be run |
|---|---|
| Production mode, cookies, proxy addresses and database logins on the live Vercel/Neon setup | No deployment or Neon access allowed |
| Neon history restore and a logical backup against Neon; real off-site bucket, backup timer and alert | No Neon access, bucket, server or alert channel |
| Real S3, SMTP, Web Push, Expo push, WhatsApp | No credentials (`s3-storage.test.ts` skips without `S3_TEST_*`) |
| Google Maps key restrictions (browser and Android) | Needs Google Cloud console |
| Android signing key location and its backup | Not visible from the repo |
| All phone behaviour on a device (see A8) | No phone or emulator build |
| Docker image builds (company-server path) | Docker not available on this machine |
| GitHub CI | Never observed running |
| Capacity of the production database | Only measured on a laptop; Neon compute size is the lever (P1) |

## D. Open, can follow launch (developer work)

| ID | Severity | Item |
|---|---|---|
| F-M3 | MEDIUM | One `JWT_SECRET` signs company and platform tokens; no rotation path. Add a separate platform key |
| F-M5 | MEDIUM | CI is not a release gate (no permissions block, actions not pinned, no audit or secret-scan job) |
| FE-14, FE-15 | MEDIUM / LOW | Dashboard CSP allows inline scripts and `*.google.com`; move to a nonce CSP |
| F-M4 | MEDIUM | docker-compose gives the app the MinIO root key (company-server path only) |
| P1 rest | — | More than ~20 uncached dashboards at once saturate a small database |
| P3 rest | — | Sign-in speed is CPU-bound; the last phones of a big burst still wait several seconds |
| P5 | — | Cold start 12–30 s (ship compiled code, load Excel/PDF/face libraries lazily) |
| P6, P7 | — | Attendance CSV per-row sub-queries; tenant pool size fixed at 15 |
| DB-tenant-grants | LOW | Restricted login can UPDATE approved payslips/runs and UPDATE/DELETE `audit_logs` rows; revoke or guard with a trigger |
| DB-fieldkey-rotation | LOW | No re-encryption path for `FIELD_ENCRYPTION_KEY`: never rotate it until one exists |
| MB-12, MB-17 | LOW | Library-added biometric/boot permissions; payslip PDFs stay in the app cache after sign-out (next device-tested build) |
| F-L1, F-L2 | LOW | Dependency advisories: `uuid` via exceljs (not reachable); mobile build tools (with a device-tested build) |
| F-L7 | LOW | Container images not pinned by digest (company-server path) |
| FE-12 | LOW | Dashboard proxy forwards client `X-Forwarded-For`; settle with the live check in A10 |
| F2 | LOW | PDF over-limit message says "2,000 rows" when there are more |
| AUTH-17, T H-2, AUTH-20, OPS-02 | INFO | Tokens without a session id skip the session check; two live tokens during the 60 s refresh grace; `__Host-` cookie prefix; role check refuses only in production |
| T1–T3 | — | 29 routes with no literal test path; no website tests; the browser E2E suite is outside the repo and CI |
| `audit-tenant-fixes.test.ts:75` | — | Stale `it.todo` for T-06, which migration 043 fixed |

## E. Accepted limits

- **Owner database login bypasses row security** by design (migrations, sign-in, platform console). Child rows are not
  tied to their parent's company by a database constraint on that login; run the check query in DATABASE_AUDIT_REPORT §2
  after any manual data fix or import.
- **The owner login can truncate `audit_logs`** or disable its trigger. The API holds that login.
- **Location and integrity flags come from the phone** and can be faked by a modified app (see B8).
- **Coordinates and photos are personal data** kept per the decisions in B6/B7.
- `Access-Control-Allow-Origin: *` on Vercel's static website files (no data there).
