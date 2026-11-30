# Security pass, 30 Nov 2026 (live Vercel deployment)

Follow-up to the 29 Nov audit (SECURITY_AUDIT_REPORT.md, REMAINING_ISSUES.md), run against the **live** deployment
after the production switch-over: `timesync-api`, `timesync-admin`, `timesync-site` `.vercel.app`, Neon `geoattend_demo`.
Scripts used are outside the repo (D:\vdeploy\probe-live.mjs, bundle-scan.mjs, neon-sec*.mjs).

## Checked from outside (black box) — all passed

| Area | Result |
|---|---|
| Exposed files | 24 paths × 3 hosts (`.env*`, `.git/*`, `package.json`, `.vercel/`, config files, `/data`, `/backups`, OpenAPI, `/api/docs`, demo/ops/debug routes): none served |
| Source maps | none public on dashboard or website |
| Secrets in browser JavaScript | 22 scripts scanned (dashboard login/sign-up/platform/forgot-password, website en/hi): none |
| Secrets in the APK | none (only the public API address) |
| Security headers | HSTS 1 year + subdomains, CSP with `frame-ancestors 'none'`, `nosniff`, referrer policy, X-Frame-Options on all three hosts; `X-Powered-By` hidden |
| Debug mode | production mode; malformed JSON and unknown routes give short JSON errors, no stack traces |
| Admin / company routes without sign-in | 401 (employees, payroll, platform, settings, audit logs); ops and reports 404 |
| Forged `alg=none` token | refused (Vercel firewall, 403) |
| CORS | foreign origin gets no `Access-Control-Allow-Origin`; foreign preflight 403 |
| HTTPS | http → 308 to https |
| Sign-in rate limit | 20 tries per address+e-mail, then 429 (verified live); 200 per address across e-mails; lockout after 8 failures on real accounts |

## Checked inside

| Area | Result |
|---|---|
| Git history | no `.env`, key, keystore or dump ever committed (only `.env.example` files). Six commits match secret patterns: all synthetic test values or `REPLACE_ME` placeholders |
| `.gitignore` | covered `.env*`, data, dumps, keystores, `.pem/.key/.p12`, `.vercel/`; **added** `secrets/`, `*.pfx`, `*.secret(s)` |
| Vercel variables | every app secret is type Sensitive (not readable back); `DEMO_MODE` absent. **Finding V-1** below |
| Password hashing | scrypt N=2^15 r=8 p=3 (OWASP), 16-byte random salt, constant-time compare, dummy hash for unknown accounts, automatic rehash of weaker hashes |
| Database access | restricted login `geoattend_tenant`: not superuser, no BYPASSRLS, no CREATEROLE; every public table it can read has row security except PostGIS `spatial_ref_sys` (public reference data). The API refuses to start in production otherwise |
| XSS | no `dangerouslySetInnerHTML` with data (only a constant one-line script in the website layout); the API's only HTML page (API docs) is 404 in production; e-mail preview served under a script-blocking CSP |
| Input validation | every API route validates body/query/params with zod schemas (lib/http.ts `route()`) |
| Dependencies | `npm audit --omit=dev`: 0 critical, 0 high, 2 moderate (`uuid` inside exceljs, not reachable — F-L1). **Updated** jose 6.2.18, express-rate-limit 8.7.5, nodemailer 10.6.1, @aws-sdk/client-s3 + presigner 3.1180.0. Next.js, React, Express already current |

Tests after the update: API type check clean; full suite 1,463 pass / 8 fail under parallel load. Re-run alone, the
rate-limit (24/24) and tenant-isolation (19/19) files pass. The remaining failure (`features.test.ts` daily summaries)
fails identically on unchanged `release-test`: it depends on today's sample schedule, not on this change.

## Findings that need the owner (not changed by this pass)

| # | Severity | Finding | Recommended action |
|---|---|---|---|
| V-1 | MEDIUM — **FIXED 30 Nov** | The Neon integration put 18 variables on the API project (`DATABASE_URL`, `PGPASSWORD`, `POSTGRES_PASSWORD`, `POSTGRES_URL*`, …) as readable **Config**, for Production, Preview and Development. They contain the database **owner** password, readable by anyone with project access and given to every preview build. The app uses only the Sensitive `GA_DATABASE_URL` / `GA_APP_DATABASE_URL`. | **Done (owner approved):** `neondb_owner` password rotated (old one verified refused), `GA_DATABASE_URL` updated, all 18 integration variables removed, API redeployed with the same build and verified (health, sign-in, dashboard); old API deployments deleted. About 2–3 minutes of database errors during the first attempt (the CLI refused the variable change without `--confirm-name`; old password restored, then redone). New owner URL: `D:\vdeploy\secrets\neon-owner-url.txt` (move to a password manager). |
| V-2 | MEDIUM | No platform super-admin has two-factor sign-in (`admin@dhishaai.local`, `chandanstsmg@gmail.com`). These accounts control every company. | Turn on 2FA in the platform console (Account) for each; deactivate `admin@dhishaai.local` if no longer needed. |
| V-3 | LOW | Two backup databases on the live Neon server (`geoattend_demo_bak_20261126`, `…b`, 63 MB) hold the pre-release demo data (people, hashed passwords, bank fields under the old key). | Drop them now that the release backup (`D:\vdeploy\backups\…20261129.dump`) is proven. |
| V-4 | LOW | Old addresses `geoattend-api/-dashboard/-site.vercel.app` still serve the same app. | Remove the old domains from the projects (the phone app and site use the TimeSync ones). |
| V-5 | LOW | Plain-text secrets on this PC: `D:\vdeploy\secrets\*`, `D:\vdeploy\platform-login-chandan.txt`, `D:\vdeploy\gmail-app-password.txt`, `D:\android\keys\*.txt`. | Move into a password manager (REMAINING_ISSUES A3), then delete the files. |
| — | — | Still open from 29 Nov: A4 backups on a paid Neon plan, A5 jobs every 5 min, A7 shared rate limits (Vercel Firewall), A8 real-device tests; D: nonce CSP (dashboard allows inline scripts), separate platform JWT key. | See REMAINING_ISSUES.md |

`/health/sweep` answers 401 (not 404) to a wrong secret by design (29 Nov audit); its secret is ≥ 32 random characters.
