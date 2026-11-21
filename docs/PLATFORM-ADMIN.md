





# Platform administration, companies and sign-in

GeoAttend serves many companies from one installation. This page covers the four kinds of account, how they are created, editions and subscriptions, and the development demo company. Migrations: `032_platform_and_subscriptions` and `035_platform_sessions_and_two_factor` ([MIGRATIONS.md](MIGRATIONS.md)). Step by step: [Provisioning a client end to end](#provisioning-a-client-end-to-end) and the [Operations checklist](#operations-checklist).

## The four account roles

| Role | Signs in at | Sees | Created by |
|---|---|---|---|
| **Platform super administrator** | Dashboard `/platform/login` | Every company's registration, status, plan, active-people counts and owners. Never attendance, locations, photos, leave or pay | Whoever runs the server, with `npm run platform:admin` (no web sign-up exists) |
| **Company owner** | Dashboard `/login` | Their whole company | The platform (new company or "Add owner"), another owner, or self sign-up when it is open |
| **Supervisor** | Dashboard `/login` | Only their own team, at their own workplaces, including SOS | An owner (Supervisors page) |
| **Employee** | GeoAttend mobile app | Their own attendance, shifts, leave and notifications | An owner (Employees page, or import) |

Platform administrators are a separate table with their own token key, cookies (scoped to `/api/v1/platform`) and CSRF token. A company token is refused by the platform API and the other way round. A platform sign-in rotates its token on every refresh, idles out after 2 hours and ends after 12 hours whatever happens. A used token that comes back ends the whole sign-in, except within 60 seconds while the sign-in is still alive: two console tabs refreshing at the same instant both stay signed in (each gets its own token), and a refresh retried with the same `requestId` after a lost answer gets the same token again. This is the fix migration 030 made for company sign-ins, copied by migration 035. After a sign-out or a password change an old token never brings the sign-in back.

## Creating accounts

**First platform administrator** (on the server, after a backup and after migration 032 is applied):

```
npm run platform:admin -w @geoattend/api -- create you@yourcompany.com "Your Name"
npm run platform:admin -w @geoattend/api -- list
npm run platform:admin -w @geoattend/api -- reset-password you@yourcompany.com
npm run platform:admin -w @geoattend/api -- deactivate someone@yourcompany.com
npm run platform:admin -w @geoattend/api -- reset-2fa someone@yourcompany.com   # lost phone and recovery codes
```

`create` and `reset-password` print a random temporary password once. It must be changed at the first sign-in; until then only the password change is allowed. Nothing is hard-coded. The script never applies migrations itself.

**Companies and their owners**: Platform › Companies › New company: name, registration details, edition, subscription (trial or active, start, term or renewal date), first owner. The owner gets an **invitation link** by default (they choose their own password), or a one-time temporary password.

**Supervisors and employees**: the owner adds them as before. "Create a temporary password" stays the default; "Send an invitation link" lets the person choose their own. Someone who has never signed in can be sent a new link; the old one stops working.

**Links.** Invitations last 7 days, password resets 60 minutes. Each works once, is stored only as a hash, and travels after `#` in the address so it never reaches server logs. Choosing a password from a link ends every existing sign-in of that account. With SMTP configured the link is e-mailed. Without it, an invitation link is shown to whoever sent it, to pass on privately, and in development the e-mail text is written to the API log. **In production without SMTP, "Forgot password" sends nothing**: set `SMTP_URL` and `EMAIL_FROM` before launch.

**Forgot password** is on the sign-in page and works for owners, supervisors and employees (the mobile app has the same link). It answers the same whether or not the address exists. Platform administrators reset with the server script only. For a company owner the platform can also send the reset link (company page › Owners › Send password reset link): it goes to the owner's own address and is never shown in the console. The platform never sees or sets an owner's password.

**Sessions.** Account menu › Signed-in devices lists each sign-in (browser or phone) with "Sign out" and "Sign out everywhere else". Access tokens last 15 minutes; refresh tokens rotate and last 30 days unused (`REFRESH_TOKEN_TTL_DAYS`).

## Two-step sign-in for platform administrators

Account › Two-step sign-in, with any authenticator app (Google or Microsoft Authenticator, 1Password, Authy…):

1. **Set up**: enter your password, then scan the QR code (or type the secret). Nothing changes yet; the setup lasts 30 minutes.
2. **Confirm** with the current 6-digit code. Two-step sign-in is on, your other sign-ins end, and **10 recovery codes** are shown once. Keep them offline; each works once.
3. **Signing in** then takes the password and a code (or a recovery code). The password alone gives a 5-minute single-use ticket, not a session. A ticket allows 5 codes; wrong codes count towards the same lock as wrong passwords (5 in a row lock the account for 15 minutes); the code step is also rate-limited per address. Each code is accepted once.
4. **New recovery codes** or **turning it off** need your password and a current code. On a new phone, set it up again (**Set up on a new phone**): that needs your password **and** a current code from the old authenticator or an unused recovery code (used up by this), so a stolen session plus a phished password cannot move it; the old authenticator stops working when the new one is confirmed. Turning it on, off or onto a new phone ends your other sign-ins.
5. **Lost phone and recovery codes**: on the server, `npm run platform:admin -- reset-2fa <email>` clears it and ends that account's sign-ins.

**Ending a platform sign-in takes effect at once.** A platform access token (10 minutes) names the sign-in it belongs to, and every platform request checks that this sign-in is still alive (in the query that already re-reads the administrator). So signing out, changing the password (or `reset-password`), and turning two-step sign-in on, off or onto a new phone stop older access tokens immediately, and also void any open second-step ticket won with the old password.

**Require it for everyone**: Platform › Settings › Security. Whoever switches it on must have it set up. While it is required, an administrator without it can do nothing but set it up (every other platform request answers `TWO_FACTOR_SETUP_REQUIRED`), and nobody can turn theirs off.

The secret is stored only encrypted (AES-256-GCM, key derived from `JWT_SECRET`), recovery codes only as hashes. **Changing `JWT_SECRET` makes every enrolled authenticator useless**: recovery codes still work; then set it up again (or use `reset-2fa`). Every step is in the platform audit log (`platform.auth.two_factor_enabled|replaced|disabled`, `code_failed`, `locked`, `recovery_codes_replaced`; a login records which factor was used).

Codes are computed by `lib/totp.ts` (RFC 6238, checked against the RFC test vectors; no library). The QR code is drawn by **`qrcode-generator`** (MIT, no dependencies of its own, about 600 KB unpacked, mostly ports to other languages; the part loaded is one file), the one new dependency: drawing QR codes correctly is not worth hand-writing, and the QR must be made on the server so the secret never goes to an outside QR service or into the browser's bundle.

## Editions and subscriptions

| Edition | Employees | Supervisors | Optional modules |
|---|---|---|---|
| Starter | 25 | 2 | none |
| Professional | 200 | 10 | announcements, tasks, overtime |
| Enterprise | no limit | no limit | announcements, tasks, overtime, payroll |

Attendance, GPS geofencing, leave, approvals, reports, CSV exports, SOS and notifications are in every edition (no report or export route belongs to a module; `test/platform-console.test.ts` checks it), and stay available to a read-only company. Payroll is an Enterprise module only, and also needs `PAYROLL_ENABLED` on the server, which stays off. The platform can switch one module on or off for one company (company page › Plan › Modules) without changing its edition.

- Assigning an edition **copies** its limits and modules onto the company; the platform can then change them for that company. Editing an edition later does not change companies that already have it.
- **Limits** count active employees and active supervisors; **owners are never counted** (an owner is the client's own account holder, and a company must always be able to have one; see Open decisions). At the limit, adding, reactivating, or changing an owner into a supervisor is refused with `PLAN_LIMIT_REACHED`. Lowering a limit deactivates nobody.
- **Modules** not in the plan: their dashboard pages are hidden and their administrator API answers `FEATURE_NOT_IN_PLAN`. The employee app is never restricted.
- **Expiry.** The renewal date is the last day covered. The platform overview lists companies ending within the warning period (14 days), in the grace period (7 days after), expired, or suspended. After the grace period the company's administrators can still sign in, view and export, but cannot change anything (`SUBSCRIPTION_EXPIRED`); employees keep recording attendance; **no data is removed or hidden**. Renewing restores everything at once.
- **Suspension** (platform, with a reason) refuses every sign-in and request of that company at once and ends its sign-ins. Nothing is deleted. Reactivating restores access.
- **Self sign-up** (`/signup`) stays open by default and starts the company on a Starter trial (30 days). The platform can close it or change the edition and trial length in Platform › Settings.
- Every platform action is in the platform audit log (a test checks that every changing platform route writes it); actions on a company are also in that company's own audit log. The company page shows its newest 50; `GET /api/v1/platform/audit?orgId=…` pages through all of them.
- **Company page** (Platform › Companies › a company): registration, status with its reason, edition, limits and modules, subscription, owners ("Resend invitation" for one who never signed in, "Send password reset link" for one who has), history, and usage: active employees, supervisors and owners, active workplaces, inactive employees, last sign-in, last shift started, last phone contact, and the latest of these as "last activity". Counts and times only: the platform never sees whose attendance, where, or pay.

## Background jobs and a company's standing

| Job | Active (incl. grace) | Read-only (past grace) | Suspended |
|---|---|---|---|
| Shift reminders, no-show alerts, overdue-approval escalations, digests | run | **skipped** | **skipped** |
| Push and e-mail delivery | sent | **dropped** (`GAVE_UP`), except SOS | **dropped** |
| Live monitoring of shifts in progress (left the site, breaks, stale phones, face checks) | run | run (employees still record attendance) | **skipped** |
| Closing a shift when its window ends, ending overtime when the phone goes quiet, retention | run | run | run |

- Nothing is deleted or changed by being skipped. In-app notifications stay in the company's inbox; only the push or e-mail copy is dropped, so a renewal or reactivation does not release a burst of stale messages.
- Day-closing keeps running while suspended on purpose: otherwise a shift open at the moment of suspension would be closed days late at reactivation and count days of work.
- An **SOS** from a read-only company is still pushed and e-mailed: a safety alert never waits on a renewal. A suspended company's people cannot sign in, so they cannot raise one.
- In code: `CompanyScope` in `modules/jobs/runner.ts` (`upkeep`, `serving`, `messaging`), chosen by each job; tests in `test/platform-console.test.ts`.

## Provisioning a client end to end

1. **Before**: SMTP configured (`SMTP_URL`, `EMAIL_FROM`), or be ready to pass the invitation link on privately. Agree the edition, term, limits and any module exceptions with the client. Get the owner's name and work e-mail.
2. **Create the company**: Platform › Companies › New company. Name, registration details (legal name, tax id, address, contact), edition, subscription (Active or Trial; start date; the edition's term or a renewal date), first owner (name, e-mail, phone). Keep "Send an invitation link".
3. **Invitation**: the owner gets an e-mail with a one-time link valid 7 days. Without SMTP the console shows the link once: send it to the owner privately, never in a shared channel. The company page shows the invitation as open until it is used.
4. **The owner sets their password** from the link and signs in at `/login`. Link expired or lost: company page › Owners › Resend invitation (the old link stops working).
5. **Adjust the plan if agreed**: company page › Plan: edition, per-company limits (empty = no limit), modules on or off, renewal date, with a reason. Saving warns when more people are active than a lowered limit allows.
6. **The owner configures the company**: workplaces (address and geofence radius), shifts, company settings (time zone, alerts, leave), then supervisors and employees (or the import). Employees install the GeoAttend app and sign in; each new phone waits for approval.
7. **Check**: the company page shows the workplaces, employees and a recent "last activity"; the company is Active in Platform › Overview.

## Operations checklist

**Go-live (once)**
- [ ] Backup taken; migrations 032 and 035 applied; rollbacks in `docs/migrations/` at hand.
- [ ] First platform administrator created with the script; temporary password changed at the first sign-in.
- [ ] Every platform administrator has set up two-step sign-in and keeps the recovery codes offline; then Platform › Settings › Security › Require two-step sign-in.
- [ ] SMTP set and tested (an owner password reset link arrives).
- [ ] Platform › Settings: self sign-up open or closed as decided; grace (7) and warning (14) days; support e-mail and phone.
- [ ] `JWT_SECRET` kept safe and not rotated casually (rotating it ends every sign-in and invalidates authenticators).

**Weekly**
- [ ] Platform › Overview › Needs attention: companies expiring within the warning period, in grace, expired or suspended. Renew (company page › Renew) once paid; contact the others.
- [ ] Platform › Audit: unexpected sign-ins, `platform.auth.locked`, `platform.auth.refresh_reuse`, changes nobody recalls.
- [ ] `npm run jobs:status -w @geoattend/api`: jobs running, no repeated failures.

**When something happens**
- Unpaid after grace: nothing to do; the company becomes read-only by itself. To stop access entirely: Suspend, with the reason (for example the invoice number). Reactivate, with a reason, when settled.
- Owner cannot sign in: Send password reset link (signed in before) or Resend invitation (never signed in). Owner has left: Add owner; the new owner then deactivates the old one.
- Platform administrator lost their phone: a recovery code, then set up again; with no recovery codes, `reset-2fa` on the server. A platform administrator leaves: `deactivate` (ends their sign-ins at once).
- Client wants more people or a module: company page › Plan, with a reason. Changing edition copies its defaults first, then any per-company values given.

## Demo company (development only)

```
npm run demo:provision -w @geoattend/api -- --confirm-development
npm run demo:provision -w @geoattend/api -- --confirm-development --reset-passwords
```

Creates "GeoAttend Demo Company" (Professional): `owner@demo-company.test`, `supervisor1@` and `supervisor2@demo-company.test`, and `employee01` to `employee10@demo-company.test` (01–05 in supervisor 1's team, 06–10 in supervisor 2's), one workplace in Bengaluru and a 09:00–18:00 Monday–Saturday shift. Each account gets its own random temporary password and must change it at first sign-in. Passwords are never printed: they go to `<DATA_DIR>/demo-credentials/`, outside git. Delete the file once handed out.

It refuses to run with `NODE_ENV=production`, without `--confirm-development`, or on an external database unless `ALLOW_DEMO_ON_EXTERNAL_DB=1`. Nothing runs it automatically. Phone binding applies as usual: an employee's first sign-in on a new phone waits until an owner or supervisor approves the phone (Approvals › Approve phone, or in the employee's details).

## Open decisions

- **Owners are not counted against any limit** (kept as stated above; code and page agree). A company could add extra owners instead of supervisors to get round the supervisor limit. Owners can do everything, so this limits itself, and the platform sees the owner count on the company page. If it is abused, give owners a limit of their own rather than counting them as supervisors.
- **Live monitoring in a read-only company** (left the site, stale phone) still creates in-app notifications, because its employees keep recording attendance; only the push and e-mail copies are dropped (SOS excepted). Decide whether read-only should stop those in-app alerts too.

### Open decisions / known risk: platform refresh grace

Platform refresh tokens rotate on every use and a rotated token presented again ends the whole sign-in, **except** within the 60-second grace (`PLATFORM_REFRESH_GRACE_MS`) while its successor is still alive: two console tabs refreshing at the same instant both send the same cookie, and the second must not be taken for theft. This mirrors company sessions (`lib/auth.ts`) and is kept as designed. The known risk: someone who copies a refresh token and presents it within 60 seconds of its rotation, while the real sign-in is alive, gets a **new token of their own** in the same sign-in (same absolute end, 12 hours at most; each is cut by sign-out, a password change or a second-factor change, which end every token of the sign-in). Nothing is logged for it, because it looks exactly like a second tab. Mitigation options, none taken yet:

- **Re-deliver instead of mint**: within the grace answer only with the successor the first refresh already created (the request-id re-delivery already does this when the client sends the same id); a reuse without it would get the same token back or nothing, never a second live one. Needs the console's tabs to share one refresh (for example a `BroadcastChannel` or Web Locks lock around refresh) so the second tab no longer needs its own token.
- **Bind the grace to the client**: allow it only from the same IP and user agent as the rotation; a copied token used from elsewhere then ends the sign-in. Cheap, but breaks on networks that change address between requests.
- **Shorten the grace** to a few seconds (tab races are within milliseconds), or **audit** grace uses (`platform.auth.refresh_grace`) so a pattern shows up in the platform log.

## Not done

- The mobile app's "Forgot password?" (commit bfcf954) asks for the same reset link as the web page; mobile is still untested on real devices.
- No second factor for company owners, supervisors or employees (platform administrators have one).
- Platform administrators are created, deactivated and reset with the server script only; no console page manages them.
- No billing or payment collection: subscriptions are set by hand by the platform.
