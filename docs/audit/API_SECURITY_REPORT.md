# API security report: authentication, authorization and per-endpoint checks

Audit of 29 Nov 2026 covering Phases 3 and 4 of the production-readiness review. Branch `au-api`, started from
`prod-audit` @ 4d0816e. Scope: `apps/api` authentication, the role model on all 269 routes, and API hardening.
Cross-company isolation belongs to the tenant agent. This report covers misuse of objects and roles within one
company. The full route × role table is in [PERMISSION_MATRIX.md](PERMISSION_MATRIX.md).

**Summary.** No CRITICAL or HIGH finding. Five MEDIUM findings: four are fixed with tests (AUTHZ-02 in the fix round on `au-fix`), one is
open (AUTH-07, recommendation). The LOW and INFO findings are listed below. The route guard (`lib/http.ts`), sessions
(`lib/auth.ts`) and platform sign-in were already strong. The new matrix test confirms that the code matches
ROLES.md on every route.

## Commits on `au-api`

| Commit | What |
|---|---|
| 38993af | Permission matrix test for every route × role. Fix AUTHZ-01: workplace details no longer show a supervisor workers outside their team |
| 45b3bb9 | Fix AUTH-05: the lockout is no longer a password oracle. Adds testable production rate limits, the refresh limits (AUTH-11), and fix AUTH-12: "sign out everywhere else" keeps the current sign-in |
| 6d640d8 | Fix HTTP-02: every /api answer is `private, no-store`. Production refuses long token lifetimes (AUTH-16). The platform console's refresh gets the same limits |
| (this file) | docs/audit/API_SECURITY_REPORT.md and PERMISSION_MATRIX.md |
| e37add8 | (fix round, branch `au-fix`) Fix AUTHZ-02: an owner can no longer demote a co-owner |
| 3ea4440 | (au-fix) Fix AUTH-18: the platform console's lockout is no longer a password oracle |
| 27a3602 | (au-fix) Fix AUTH-10: wrong current passwords on a password change count towards the lock |

New tests: `apps/api/test/audit-permission-matrix.test.ts` (15) and `apps/api/test/audit-auth-hardening.test.ts` (24).
On the previous code 11 of the 24 hardening tests failed, and the matrix test failed on `GET /workplaces/:id`
(AUTHZ-01). With the fixes, both files pass.

**Full API suite** (`npx vitest run` in apps/api, after all fixes): 60 test files (59 passed, 1 skipped), 1,054 tests
(**1,044 passed, 0 failed, 10 skipped**), 458 s. There were no timeouts.

## Findings by severity

### CRITICAL

None.

### HIGH

None. Integrator item 3 ("an access token stays valid up to 15 minutes after logout or deactivation") was checked
and is **not present**. On every request `lib/auth.ts resolveUser` re-reads the user and does three things:

- It refuses a deactivated user (401).
- It refuses a suspended company (403 `COMPANY_SUSPENDED`).
- It refuses a token whose sign-in (`sid` = refresh-token family) has no live refresh token (401 `TOKEN_EXPIRED`). So
  a sign-out, a password change or reset, a revoked session or a suspension ends the access token at once.

This costs one indexed lookup per request. Tests: AUTH-13 (sign-out, password change elsewhere, deactivation), PM-15
(role change, admin deactivation, worker deactivation, suspension through the platform API, and sign-ins that stay
ended after reactivation), and the existing `security.test.ts` "ends the access token at once…". The one residual
gap is AUTH-17, rated INFO.

### MEDIUM

| ID | Description | Impact | Files | Fix | Verification | Status |
|---|---|---|---|---|---|---|
| AUTH-05 | Account lockout worked as a password oracle. While an account was locked, wrong guesses were not counted, and the right password got 423 `ACCOUNT_LOCKED` instead of the generic 401. Someone guessing from many addresses could keep guessing for the whole lock and learn which guess was right. The per-account cap of 8 per 15 minutes only applied outside the lock | Distributed password guessing against one account, limited only by the per-address limiter (20 per address per 15 minutes) | `modules/auth/auth.routes.ts` | Guesses made during the lock are counted, and the lock is still never stretched. After 10 such guesses (`LOCKED_GUESSES`), the right password gets the same 401 body as a wrong one, compared against the dummy hash so the timing matches, until the lock ends. This is recorded once as `auth.locked_guessing`. A real user still sees 423 unless the account is under active guessing | `audit-auth-hardening.test.ts` AUTH-05 (fails before, passes after). Existing `security.test.ts` lockout tests unchanged and passing | FIXED |
| AUTHZ-01 | `GET /api/v1/workplaces/:id` is open to supervisors and returned `employees`: every person assigned to the site, with name and employee code, including workers outside the supervisor's team. This broke "supervisor strictly team-only" | A supervisor saw names and codes of the whole site | `modules/workplaces/workplaces.routes.ts` (tenant agent's file: a 1-line ownership filter plus import, listed under "Changes in other modules") | `AND ${teamFilter('u.id')}` on that list. It does nothing for owners and managers | `audit-permission-matrix.test.ts` PM-13 (failed before, passes after) | FIXED |
| HTTP-02 | Authenticated /api answers carried no `Cache-Control` (integrator item 1) | A browser or a misconfigured shared cache or proxy could keep personal data, pay data or tokens | `app.ts` | `Cache-Control: private, no-store` plus `Vary: Authorization, Cookie` on every `/api` response. Downloads and photos keep their own `no-store`, the SSE stream keeps `no-cache`, and CORS keeps `Vary: Origin` | AUTH hardening HTTP-02 (signed-in, sign-in, 401, 404 and CSV download) | FIXED |
| AUTH-07 | Lockout as denial of service. Anyone who knows an address can lock that account for 15 minutes with 8 wrong passwords, from any network, and repeat. This is by design and shared with the platform console | A targeted worker or admin cannot sign in during an attack. Existing sign-ins are unaffected | `modules/auth/auth.routes.ts` | Recommendation only, no change: keep existing sessions working (already true), alert the owner on `auth.locked`, and consider a CAPTCHA or e-mail unlock link after the first lock | none | OPEN (decision) |
| AUTHZ-02 | An owner can take over a co-owner's account. `POST /team/:id/reset-password` refuses another owner (`OWNER_ACCOUNT`), but an owner can first `PATCH /team/:id {access:'SUPERVISOR', siteIds:[…]}` on the other owner. That passes, because only "another active owner" is required and the caller is one. The reset is then allowed and returns a temporary password | Impersonation of a co-owner and a misleading audit trail. The power gained is the same, since both are owners | `modules/team/team.routes.ts` | Fixed in e37add8: `PATCH /team/:id` refuses changing another owner's role away from OWNER (400 `OWNER_ACCOUNT`, the same rule as reset and invitation). An owner can still step down themselves (last-owner rule kept), deactivate a co-owner and change a co-owner's away date. Deactivation was left allowed: it gives no takeover (reset and invitation stay refused for an owner) and is the only dashboard way to remove a departed co-owner | `audit-api-fixes.test.ts` AUTHZ-02: failed before (the demotion answered 200), passes after | FIXED |

### LOW

| ID | Description | Files | Fix / recommendation | Verification | Status |
|---|---|---|---|---|---|
| AUTH-11 | Refresh endpoints relied only on the global limit of 1200 per minute per address (integrator item 2) | `lib/rate-limits.ts`, `modules/auth/auth.routes.ts`, `app.ts` | `refreshLimiters()`: 300 per address per 15 minutes, and 10 uses of one refresh token per minute (keyed by its SHA-256). Refresh tokens are single-use, so per-token is the per-step limit of a family. Applied to `/auth/refresh` and `/platform/auth/refresh` | AUTH-11 (three tests) | FIXED |
| AUTH-12 | `POST /auth/sessions/revoke-others` decided which sign-in was "this one" from the refresh cookie or the token's device id. A phone or API client signed in without a device id therefore signed itself out, and `GET /auth/sessions` marked nothing as current | `modules/auth/auth.routes.ts`, `lib/auth.ts` (`AuthUser.sessionId`) | The current sign-in is now the access token's `sid` | AUTH-12 | FIXED |
| AUTH-16 | Token lifetimes had no bounds in production: a typo such as `ACCESS_TOKEN_TTL_SEC=86400` would be accepted | `config.ts productionConfigErrors` | Production now needs access 60..3600 s and refresh 1..90 days (defaults 900 s / 30 d) | AUTH-16 | FIXED |
| AUTH-02/03 | Sign-in limits were fixed at load time to 1000 under test, so the production numbers were never tested | `lib/rate-limits.ts` | `ceiling(n)` is read per request, and `realLimitsInTests.on` lets a test use the real values | AUTH-02/03: 20 per account+address, 200 per address, 5 reset e-mails per address per hour across networks, 10 link tries per address | FIXED (testability) |
| AUTH-08 | The reset e-mail limit (5 per hour) is per target address, so anyone can use up a victim's reset e-mails for an hour | `auth.routes.ts` | Accept as is (it protects inboxes), or key it per address and target pair and add a global per-target daily cap | AUTH-02/03 shows the limit | OPEN |
| AUTH-09 | Company `change-password` accepts the current password as the new one. The platform console refuses this | `auth.routes.ts` | Tried, then reverted: `platform.test.ts:284` deliberately changes a password to itself to show a read-only company can still change passwords. Changing that test is the integrator's call | AUTH-09 covers wrong current password, weak password and other sign-ins ended | OPEN |
| AUTH-10 | Wrong *current* passwords on `change-password` do not count towards the lock. They are limited only per address, 10 per 15 minutes | `auth.routes.ts` | Fixed in 27a3602: a wrong current password counts on `failed_login_count` like a failed sign-in (8 lock for 15 minutes; audited `auth.change_password_failed` / `auth.locked`). While locked the change answers 423 without comparing the password (no oracle); a successful change clears the count. The same-password rule (AUTH-09) is untouched | `audit-api-fixes.test.ts` AUTH-10 (2 tests): failed before, pass after | FIXED |
| AUTH-18 | Platform console sign-in has the same 423 oracle as AUTH-05 (lock after 5). Second-factor codes are counted, so with 2FA on (required by default) the impact is small | `modules/platform/platform.routes.ts` | Fixed in 3ea4440, same change as AUTH-05: guesses during the lock are counted (never stretching it); past 10 (`LOCKED_GUESSES`) the right password gets the generic 401, compared against the dummy hash; recorded once as `platform.auth.locked_guessing` | `audit-api-fixes.test.ts` AUTH-18: failed before (423 for the right password), passes after; `platform.test.ts` / `platform-console.test.ts` lock tests unchanged and passing | FIXED |
| AUTH-19 | Sign-up reveals that an e-mail is registered (409 `EMAIL_TAKEN`), limited to 10 per address per hour. Sign-up is usually off (`platform_settings.signup.enabled`) | `auth.routes.ts` | Accept, or answer 202 and send a "you already have an account" e-mail | none | OPEN (accept) |
| RES-01 | `POST /employees/import` hashes up to 500 temporary passwords (scrypt, 32 MB each) in one owner request | `modules/employees` | Accept (owner only, 512 kb body). Or hash in a job | none | OPEN (accept) |

### INFO

| ID | Note |
|---|---|
| AUTH-17 | An access token *without* a `sid` claim skips the session check. Every token the API issues carries `sid`, so only someone holding `JWT_SECRET` could make one, and they could forge anything anyway. Requiring `sid` would need `test/dates.test.ts` and `test/isolation.test.ts` to sign tokens with one (handoff, optional) |
| AUTH-20 | The CSRF cookie could use the `__Host-` prefix against cookie tossing from a sibling subdomain. With SameSite=Strict and a JSON-only body parser this is defence in depth |
| HTTP-03 | `docs/openapi.json` is committed in the repository (not served). The API itself publishes no map, docs or demo routes in production (tested) |
| OPS-01 | `CRON_SECRET` (integrator item 4) does not exist in this branch. Jobs run in-process or with `npm run worker`. `/health/jobs` and `/api/v1/ops` sit behind `OPS_TOKEN`, which production already requires to be at least 32 characters if set. Nothing to change |
| OPS-02 | Unsafe database role on an external database outside production (integrator item 6, report only). `productionConfigErrors` requires `APP_DATABASE_URL` to differ from `DATABASE_URL` in production, and `test/isolation.test.ts` checks that requests run as the restricted login. Outside production nothing refuses a superuser `DATABASE_URL`. Recommendation: in `assertRuntimeConfig`, when `DATABASE_URL` is external, check `rolsuper`/`rolbypassrls` of the `APP_DATABASE_URL` login at start-up and refuse, whatever `NODE_ENV` is |
| PROXY-01 | Client address (integrator item 5). Express uses `TRUST_PROXY` hops. Production requires it to be set and refuses `true`. In the documented layout (Caddy replaces the browser's `X-Forwarded-For`, and the dashboard's `/api` rewrite and stream proxy pass it on without adding a hop), `TRUST_PROXY=1` is right and the address is the last entry. AUTH-04 proves that with `TRUST_PROXY=1`, forged entries before it do not escape the sign-in limit. **Deployment caveat:** if a layer forwards a browser-supplied `X-Forwarded-For` unchanged *and* adds no hop of its own, a client could choose its own address. The per-account lock (AUTH-05/07) does not depend on the address, so guessing stays capped either way. On Vercel, check that the platform overwrites `X-Forwarded-For` and set `TRUST_PROXY` to the real hop count |

## Per-check table

| ID | Description | Expected | Actual | Result | Evidence | Files | Fix |
|---|---|---|---|---|---|---|---|
| AUTH-01 | Password hashing | Memory-hard KDF, OWASP parameters, per-hash salt, constant-time compare, upgrade of old hashes | scrypt N=2^15 r=8 p=3, 64-byte key, 16-byte salt, `timingSafeEqual`, re-hash at sign-in | PASS | `lib/password.ts`; `security.test.ts` "upgrades an old password hash" | — | — |
| AUTH-02 | Sign-in limit per address and account | Limited | 20 per 15 minutes per address+account, 200 per address | PASS | AUTH-02/03 | `auth.routes.ts`, `lib/rate-limits.ts` | testable ceilings |
| AUTH-03 | Reset and invitation link limits | Limited | 10 per address per 15 minutes, 5 reset e-mails per target per hour | PASS | AUTH-02/03 | same | — |
| AUTH-04 | Forged `X-Forwarded-For` behind one proxy | Cannot dodge the limit | 429 after 20 whatever the forged entry | PASS | AUTH-04 | `app.ts`, `config.ts` | — |
| AUTH-05 | Lockout | 8 failures lock for 15 minutes, no account confirmation, no oracle | Oracle during the lock | FAIL → PASS | AUTH-05; `security.test.ts` sign-in | `auth.routes.ts` | guess budget |
| AUTH-06 | Reset flow | 256-bit token, stored as a hash, single use, 60 minutes, same answer for unknown accounts, ends sign-ins | As expected | PASS | AUTH-06; `platform.test.ts` reset tests | `lib/account-tokens.ts` | — |
| AUTH-06b | Invitations | Single use, 7 days, a newer one cancels older ones, cancelled at sign-in | As expected | PASS | `platform.test.ts` invitations | `lib/account-tokens.ts` | — |
| AUTH-07 | Lockout DoS | — | Possible (by design) | OPEN | — | — | recommendation |
| AUTH-09 | Password policy | At least 10 characters, letters and digits, at most 200 | As expected; the same password is accepted | PASS (LOW open) | AUTH-09 | `lib/password.ts` | — |
| AUTH-11 | Refresh limits | Dedicated | Only the global limit | FAIL → PASS | AUTH-11 | `lib/rate-limits.ts` | added |
| AUTH-12 | Session list and revoke-others | Keep the current sign-in | Signed itself out (no device id) | FAIL → PASS | AUTH-12 | `auth.routes.ts`, `lib/auth.ts` | `sid` |
| AUTH-13 | Logout, password change, reset, deactivation, suspension end existing tokens at once | 401/403 at once | As expected | PASS | AUTH-13, AUTH-06, PM-15, `security.test.ts` | `lib/auth.ts` | — |
| AUTH-14 | Cookie flags | HttpOnly, SameSite=Strict, Secure in production, refresh path `/api/v1/auth`; CSRF cookie readable; no tokens in the dashboard body | As expected | PASS | AUTH-14 | `lib/auth.ts`, `lib/platform-auth.ts` | — |
| AUTH-15 | CSRF | Double-submit header on cookie writes; JSON-only body so cross-site forms do nothing; Bearer clients unaffected | As expected | PASS | AUTH-15 | `lib/auth.ts`, `app.ts` | — |
| AUTH-16 | Token lifetimes | Access 15 minutes, refresh 30 days, rotated, bounded in production | No bound | FAIL → PASS | AUTH-16 | `config.ts` | bounds |
| AUTH-21 | Refresh rotation and reuse detection | Rotate on every use; reuse after the 60 s grace revokes the family and is audited | As expected | PASS | `security.test.ts` refresh tokens | `lib/auth.ts` | — |
| AUTH-22 | Platform admin: 2FA and session separation | Separate table, key, audience, cookies and paths; TOTP plus recovery codes; codes count towards the lock; 12 h maximum and 2 h idle | As expected; oracle (AUTH-18, fixed in 3ea4440) | PASS | `platform.test.ts`, `platform-console.test.ts`, PM-04 | `lib/platform-auth.ts`, `lib/platform-two-factor.ts` | — |
| AUTHZ-00 | Route × role matrix | As in ROLES.md | As expected on all 269 | PASS | PM-01..09 | `lib/http.ts` | — |
| AUTHZ-01 | Supervisor team rule on every page | Team only | Workplace details leaked the site's roster | FAIL → PASS | PM-12..14 | `workplaces.routes.ts` | teamFilter |
| AUTHZ-02 | Owner over co-owner | Takeover refused | Possible through demotion | FAIL → PASS | `audit-api-fixes.test.ts` AUTHZ-02 | `team.routes.ts` | e37add8 |
| AUTHZ-03 | Worker BOLA (payslip, loan, leave, task, message, session × 19 routes) | 403/404, nothing changes | As expected | PASS | PM-10, PM-11 | modules/* | — |
| AUTHZ-04 | Function-level: accountant cannot approve, reject or reopen payroll; supervisors and managers no pay; workers no admin route | As expected | As expected | PASS | PM-05..09; `roles.test.ts` | `lib/http.ts` | — |
| API-01 | SQL injection | No user input in SQL text | All values are bound parameters. The only interpolations are fixed fragments, zod-validated integers (`LIMIT`/`OFFSET` in loans) and enums (overtime `which`). No dynamic `ORDER BY` or column names from input | PASS | grep; `penetration.test.ts` SQL injection | — | — |
| API-02 | XSS in stored text | Text never rendered as HTML | E-mails are plain text, PDFs are pdfkit text, push is plain text, the dashboard escapes (React, no `dangerouslySetInnerHTML` with data). CSV formula injection is guarded (`lib/csv.ts`) | PASS | grep; `exports.test.ts` | — | — |
| API-03 | Mass assignment | No role, org_id or salary from input | zod objects drop unknown keys; `access` only on owner-only team routes; pay only on owner/accountant routes; org from the token | PASS | grep of body schemas | — | — |
| API-04 | Input limits | Bounded | JSON 512 kb, photos 5 MB, strings `.max()`, arrays `.max()` (50–500), paging at most 500, import 500 rows | PASS | `app.ts`, schemas | — | — |
| API-05 | Resource consumption | Bounded | Exports read only the period with data, in 14-day chunks, streamed; PDF at most 2000 rows; XLSX at most 1M; dashboard and split at most 366 days; 60 exports per minute per user | PASS | `lib/export.ts`, `report-files.ts`, `export-headers.test.ts` | — | — |
| API-06 | File uploads | Signed slot, type, size, magic bytes, no traversal, safe serving | As expected; `nosniff`, `inline`, `private, no-store` | PASS | `penetration.test.ts` files and photos | `lib/storage.ts`, `attendance.routes.ts` | — |
| API-07 | Error answers | No stack or SQL | Generic `INTERNAL`; known pg codes mapped to safe messages; validation details only name fields | PASS | HTTP-01 errors test | `app.ts` | — |
| API-08 | CORS | Allow-list with credentials | As expected; OPTIONS from an unknown origin gets 403 | PASS | HTTP-01 | `app.ts` | — |
| API-09 | Security headers | helmet, CSP `frame-ancestors 'none'`, nosniff, no-referrer, HSTS in production, no `x-powered-by` | As expected | PASS | HTTP-01 | `app.ts` | — |
| API-10 | Caching of API answers | `private, no-store` | Missing | FAIL → PASS | HTTP-02 | `app.ts` | added |
| API-11 | Audit log of sensitive actions | Reveal of a bank account, role changes, payroll approve/reject/process/paid/reopen, loans, resets, sign-in events | Present, with reason, IP and user agent | PASS | grep of `audit(`; existing tests | modules/* | — |
| API-12 | Secrets in answers | No hashes, tokens or encrypted fields | `publicUser`, `SELECT` lists without hashes; bank number only via the audited reveal; dashboard sign-in returns no token | PASS | AUTH-14; grep | — | — |
| API-13 | API docs in production | Not published | `/api/v1/openapi.json`, `/api/docs*` and `/api/v1/demo/*` give 404 | PASS | HTTP-01 production test | `app.ts` | — |

## Changes in other modules (for the integrator)

| File | Change | Why |
|---|---|---|
| `apps/api/src/modules/workplaces/workplaces.routes.ts` | Import `teamFilter`; add `AND ${teamFilter('u.id')}` to the `employees` list of `GET /:id` (1 line + import) | AUTHZ-01. It is an ownership filter and does nothing for owners and managers |

## Handoffs

1. **Done in e37add8.** team.routes.ts (AUTHZ-02, MEDIUM): refuse changing another OWNER's role from the dashboard (for example
   `if (before.access === 'OWNER' && params.id !== user.id && access !== 'OWNER') throw badRequest('OWNER_ACCOUNT', …)`),
   or refuse `/reset-password` and `/invitation` for anyone who was an owner recently. Add a test.
2. **Done in 3ea4440.** platform.routes.ts (AUTH-18, LOW): apply the AUTH-05 guess budget to platform sign-in (`LOCK_AFTER` 5).
3. **AUTH-09:** if the same-password rule is wanted, change `platform.test.ts:284` to use a new password and add
   `SAME_PASSWORD` to company `change-password`.
4. **AUTH-17 (optional):** require the `sid` claim in `resolveUser`. Before that, `test/dates.test.ts` and
   `test/isolation.test.ts` must sign their tokens with a real session.
5. **OPS-02 (optional):** start-up check of the restricted login's `rolsuper`/`rolbypassrls`.
6. **Migrations:** none needed.

## Blockers

None. Not covered: Vercel's real `X-Forwarded-For` behaviour (PROXY-01), which needs the deployed environment.
