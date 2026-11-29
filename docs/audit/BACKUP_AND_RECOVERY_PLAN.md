# Backup and recovery plan (Phase 13)

Branch `au-db`. Date: 29 November 2026. Companion to [../BACKUPS.md](../BACKUPS.md) (how the nightly job works) and
[DATABASE_AUDIT_REPORT.md](DATABASE_AUDIT_REPORT.md). Everything here was run on throw-away clusters in
`D:\au-db-scratch` with synthetic data; no real database was read or written.

## Summary

| Severity | Finding | Status |
|---|---|---|
| HIGH | **Backups are not encrypted.** The dump (custom format, compressed only) holds password hashes, PAN/UAN numbers, names, phone numbers, every location reading kept, and the encrypted account numbers. The S3 upload sets no server-side or client-side encryption, and the local file is written with the default mode (`-rw-r--r--` observed) | **Fixed** (au-bak `ec2485e`): streaming AES-256-GCM envelope, random per-file data key wrapped by `BACKUP_ENCRYPTION_KEY` (required in production), authenticated header; manifest records algorithm, IV, tag, key fingerprint, SHA-256 of the encrypted and of the plain dump; restore verifies tag before creating anything; uploads ask for SSE `AES256` (`BACKUP_S3_SSE`); files `0600`, folder `0700` on POSIX (Windows: folder ACL, see BACKUPS.md). Legacy plain dumps still restore, with a warning. Drill R1–R8 |
| HIGH | **`FIELD_ENCRYPTION_KEY` is not in any backup.** A restored database without the same key cannot show or pay to any bank account (AES-256-GCM, no fallback) | **Fixed** (au-bak `6fa1c14`), key deliberately *not* added: its fingerprint is in every manifest and encrypted header; `db:restore` refuses a different key before creating anything and afterwards decrypts one stored account number (exit 2 if it fails). Custody procedure in BACKUPS.md *Keys*. Drill R3 |
| MEDIUM | With a verify login that may create databases but not roles (what BACKUPS.md asked for), **every `db:backup:production` run failed** after the full dump (`permission denied to create role`) | **Fixed** (03ce252): checked first, clear message; BACKUPS.md now says to create `geoattend_tenant` on the verify server |
| MEDIUM | The restore check fails (`--exit-on-error`) when the source database has an extension the verify login may not create (observed with `pg_stat_statements`, which managed providers often preinstall) | **Fixed** (au-bak `5e1149a`): monitoring/host extensions (allow-list) left out via `--use-list`, logged; PostGIS etc. still required. Drill E1 (source had `pg_stat_statements`) |
| MEDIUM | Restore proof compares **row counts only**; content could differ with equal counts | **Fixed** (au-bak `803a81e`): per-table count + content checksum in the dump's snapshot, stored in the manifest, compared by the production restore check and by `db:restore` (exit 3). Drill E1, R6 |
| MEDIUM | RPO is 24 h with nightly dumps; no point-in-time recovery is configured anywhere in the repository | Open (**user decision**): Neon history window ≥ 7 days on a paid plan + the nightly logical backup from another machine; concrete plan in *Production on Neon* below |
| LOW | Photos are not in the dump; they need their own versioned bucket | Documented in BACKUPS.md; not verified here |
| LOW | Off-site copy, timer, and alert delivery never run against real infrastructure | **BLOCKED** (no bucket, Linux server or alert channel) |

## Drill (29 November 2026)

Source: cluster A (port 5460), database `audit`, migrated 001→039 + 041 + 042, synthetic data of 3 companies × 500
employees × 90 days (DATABASE_AUDIT_REPORT.md §6): 1.57 GB on disk, 3,586,415 location readings, 112,555 sessions and
attendance records, 65 tables. PostgreSQL 18.4 server, client tools 18.4 (`PG_BIN=D:\gpgtools\pgsql\bin`).
Verify server: cluster B (5461), login `verifier` with `CREATEDB` only. Restore target: a **new** cluster C (5462).

| ID | Step | Expected | Actual | Result | Evidence |
|---|---|---|---|---|---|
| B1 | `db:backup:production`, verify login without CREATEROLE, no tenant role on B | proven backup | **FAILED** after the dump: `permission denied to create role` | FAIL → fixed | manifest `…06-53-37-375Z` |
| B2 | Same after the fix | clear refusal, nothing left on B | `The role geoattend_tenant does not exist on this PostgreSQL server…`; B still had only its 3 databases | PASS | manifest `…06-57-38-637Z` |
| B3 | Tenant role created on B (NOLOGIN); source had a superuser-made extension | proven | **FAILED**: `permission denied to create extension "pg_stat_statements"` | FAIL (finding) | manifest `…07-02-15-431Z` |
| B4 | Extension removed from the scratch source; run again | `RESTORE_PROVEN` | `RESTORE_PROVEN, 65 tables restored and matching`; dump 408,161,673 bytes; whole run 6 min 29.5 s (dump ≈ 2 ½ min, restore check ≈ 4 min; another test run shared the machine) | PASS | manifest `…07-06-01-816Z` |
| B5 | SHA-256 of the dump computed independently | equals manifest | `d6517275…d3b3db` both | PASS | `sha256sum` |
| B6 | `db:restore` of that dump into a new database on new cluster C (tenant role created first, as documented) | restored | restored in **5 min 31 s** | PASS | `scripts/restore.ts` |
| B7 | Row count and content checksum of every table, source vs restored (md5 over sorted row md5s) | identical | **identical, 65 of 65 tables** (e.g. `location_updates` 3,586,415 rows, `attendance_records` 112,555) | PASS | `D:\au-db-scratch\cs-source.txt`, `cs-restored.txt` (3 min 50 s / 4 min 2 s to compute) |
| B8 | Migration state | identical | `schema_migrations` 41 versions identical; 207 indexes, 161 FKs, 53 policies, 10 triggers, 211 tenant grants on both | PASS | same files |
| B9 | Off-site upload, read-back, retention | — | not run: no bucket | BLOCKED | — |

Size note: the dump is 26 % of the database's on-disk size (indexes are rebuilt on restore, not stored).

## Drill 2: encryption, key checks, content checksums (29 November 2026, branch `au-bak`)

Scratch clusters in `D:\au-bak-run` (embedded PostgreSQL 18.4 server binaries, client tools 18.4 from
`D:\gpgtools\pgsql\bin`): **A** 5480 source, **B** 5481 verify server (login `verifier`, `CREATEDB` only, tenant role
`NOLOGIN`), **C** 5482 restore target (login `restorer`, `CREATEDB` only). Source `drill`: migrations 001→043, the
database agent's `synthetic.sql` (3 companies × 500 employees × 90 days; 1,573 MB, 3,331,650 location readings, 66
tables, generated in 8 min 12 s) + 300 bank account numbers encrypted with a throw-away `FIELD_ENCRYPTION_KEY`
(`seed-bank.mts`) + `pg_stat_statements` created by the superuser, as a managed host does. Throw-away keys in
`D:\au-bak-run\sec`, never printed. `NODE_ENV=production` for every script. Machine shared with another test run, so
timings are indicative.

| ID | Step | Expected | Actual | Result |
|---|---|---|---|---|
| L1 | Legacy backup with the **previous** `db:backup` (commit 2833f8e) | plain dump | `geoattend-…09-04-00-622Z.dump`, 378,888,348 bytes, `PGDMP` header, 103.5 s | PASS (baseline) |
| E1a | `db:backup:production` (first run of the new code) | `RESTORE_PROVEN` | **FAILED** after a correct dump: `permission denied to terminate process` from `DROP DATABASE … WITH (FORCE)`: an autovacuum worker was running in the restored scratch database and the non-superuser verify login may not end it; the error replaced the check's result | FAIL → fixed `fa2918e` |
| E1 | Same after the fix | `RESTORE_PROVEN` by content | `RESTORE_PROVEN, 66 tables restored with identical counts and content checksums`; note "extension pg_stat_statements is not restored"; scratch database dropped; **811.8 s** whole run (dump + checksums in one snapshot, decrypt, restore on B, checksums of the restored copy) | PASS |
| E2 | SHA-256 of the `.dump.enc`, computed independently (`sha256sum`) | = manifest | `34c068c1…912eb5c2` both; manifest: AES-256-GCM, key id `hmac-sha256:3b05…96ff`, plain size 378,888,348, `fieldKeyId hmac-sha256:6cc0…8ec4` | PASS |
| E3 | Plain markers in the encrypted file (`PGDMP`, `synthetic.test`) | none | 0 | PASS |
| E4 | File permissions on Windows (`icacls`) | — | inherited: Administrators F, SYSTEM F, **Authenticated Users M, Users RX**: Node's `0600` has no effect on Windows; the folder ACL decides (BACKUPS.md gives the `icacls` command). Mode `0600`/`0700` is asserted on POSIX only (`backup-encryption.test.ts`) | INFO (documented) |
| R1 | `db:restore` with the wrong `BACKUP_ENCRYPTION_KEY` | refused, nothing created | `Wrong BACKUP_ENCRYPTION_KEY: … encrypted with key hmac-sha256:3b05…, the configured key is hmac-sha256:f77d…`; 46.8 s (the whole file was hashed before the key was looked at). Changed afterwards: both keys are now checked from the header/manifest first (see *After the drill*) | PASS |
| R2 | Right backup key, wrong `FIELD_ENCRYPTION_KEY` | refused, nothing created | decrypted and verified in 58.1 s, then `Wrong FIELD_ENCRYPTION_KEY … Nothing was restored`; 78.2 s | PASS |
| R3 | One byte flipped at offset 200,000,000 of a copy (no manifest beside it) | refused | `The backup failed its integrity check (AES-GCM authentication tag) … Nothing was restored`; 95.9 s; no partial plain file left | PASS |
| R1b | R1 again after the reorder (header fingerprint first) | refused fast | refused, **10.7 s** via `npx tsx` (≈ 2.0 s with `node --import tsx` directly: tool start-up dominates); a first re-run during heavy load from other work on the machine took 73.0 s | PASS |
| R2b | R2 again after the reorder | refused before decrypting | refused, **15.0 s** (first re-run under the same load: 67.1 s) | PASS |
| R4 | Databases on C after R1–R3 | none | none | PASS |
| R5 | Restore into a fresh database on C, right keys | restored | `drill_restored`: decrypted and tag + manifest SHA-256s verified in **73.2 s**, `FIELD_ENCRYPTION_KEY matches the backup`, note for `pg_stat_statements`, restored; **493.6 s** whole command (pg_restore ≈ 331 s) | PASS |
| R6 | Content check against the manifest (in `db:restore`) | 66/66 equal | `Content check: 66 tables, every count and content checksum equal to the backup's (89.2 s)` | PASS |
| R7 | Bank account probe | one decrypted | `Bank account numbers: one of 300 decrypted with the configured FIELD_ENCRYPTION_KEY` | PASS |
| R8 | Legacy plain dump (L1) restored with the new `db:restore` | restored, with warning | `drill_legacy` restored in **299.0 s**, with three warnings: not encrypted; no field-key fingerprint (the account probe proves the key instead: one of 300 decrypted); no table checksums in the old manifest | PASS |
| R9 | Independent cross-check with the database agent's `checksums.sql` (md5 over sorted row md5s, a different method), A vs C | identical | `diff` of the outputs: source = `drill_restored` **IDENTICAL**, source = `drill_legacy` **IDENTICAL** (66 tables e.g. `location_updates` 3,331,650, `attendance_records` 111,055, `employee_pay_identity` 300; 43 migrations; 208 indexes, 161 FKs, 53 policies, 11 triggers, 211 tenant grants); 294.8 s for the three in parallel | PASS |

Timings: backup with content proof 13.5 min vs 6.5 min for the count-only run of drill 1 (B4): the checksum pass reads
every row twice more (source, in the dump's snapshot while pg_dump runs; restored copy). Restore of the encrypted dump
8.2 min, of which decryption 73 s and content check 89 s; the legacy plain restore 5.0 min.

**After the drill:** R1/R2 showed a wrong key was refused only after hashing (47 s) or decrypting (58 s) 380 MB.
`openBackup` now compares the backup key's fingerprint from the file header first, and `db:restore` checks the field
key from the header/manifest before decrypting; re-measured above (R1b/R2b). The drill also found the autovacuum /
`DROP … WITH (FORCE)` failure (E1a), fixed in `fa2918e`.

## Recovery point (RPO) and recovery time (RTO), honestly

| | Value | Basis |
|---|---|---|
| RPO, as built | **up to 24 h** (+ a failed night = 48 h before the 26 h alert fires and someone acts) | nightly timer 02:30, `BACKUP_MAX_AGE_HOURS=26` |
| RPO, with provider PITR | minutes | not configured or tested here; Neon plan above |
| RTO, database only, at the drill size (1.6 GB, 1,500 employees, 90 days) | **≈ 15–20 min** of machine time: download (not measured) + restore 5 min 31 s + count/checksum check 4 min + app start (migrations, seconds) | B6, B7 |
| RTO, realistic first incident | **1–3 h**: someone must be reached, find the right manifest, provision a server, create the roles, set `FIELD_ENCRYPTION_KEY`, repoint `DATABASE_URL`/`APP_DATABASE_URL` | not rehearsed with people |
| RTO, database only, drill 2 (encrypted, content-checked, 1.6 GB) | **8.2 min** `db:restore` (decrypt 73 s, pg_restore ≈ 5.5 min, content check 89 s) + download (not measured) | R5–R6, measured locally |
| Scaling | restore time grows roughly linearly with location history; a year of history for 5,000 employees is ~15× this drill (order of 1–1½ h restore) | extrapolation, not measured |

Losing `FIELD_ENCRYPTION_KEY` is not covered by any RTO: account numbers are then unrecoverable and must be collected again.

## Production on Neon (now): the concrete plan

The project's backup job **cannot run on Vercel**: a function has no lasting disk, no `pg_dump`, and a 300 s limit.
Two independent layers instead:

**1. Neon's own history (point-in-time restore).** Per Neon's docs (*History window*, read 29 Nov 2026; check the
console, it changes): Free 6 h (max 6 h, 1 GB of history), Launch default 1 day, max **7 days**, Scale default 1 day,
max **30 days**; history is billed at $0.20/GB-month on paid plans. Set it in the console under *Settings → Instant
restore* (also shown as *Settings → Postgres*). Recommendation: a paid plan with **7 days** at launch. This covers
"someone deleted data / a bad migration" within the window; it does **not** cover losing the Neon project or account,
and it is not encrypted with our key (Neon encrypts storage at rest with its own keys).

Restoring from Neon history **into a new branch** (never over production first):

```
neon branches create --project-id <project> --name restore-<yyyymmdd-hhmm> --parent 2026-12-05T09:30:00Z
neon connection-string restore-<yyyymmdd-hhmm> --project-id <project> --database-name <db> --role-name <owner>
```

(the timestamp is RFC 3339, inside the history window; console: *Branches → Create branch → Past data*). Check the
branch with `SELECT max(version) FROM schema_migrations` and a few counts, then either repoint `GA_DATABASE_URL` /
`GA_APP_DATABASE_URL` on Vercel to the branch's direct (non `-pooler`) host and redeploy, or use Neon's *instant
restore* of the production branch (`neon branches restore <branch> ^self@<timestamp> --preserve-under-name <branch>_old`),
which keeps a copy of the state before the restore. The tenant login and its password are per branch roles: check
`APP_DATABASE_URL` works on the new branch before switching.

**2. A nightly logical backup, encrypted, off Neon.** Run from another machine (the office PC now, the company server
later) — never from Vercel. Prerequisites on that machine: Node 22 + this repository at the deployed commit and
`npm ci`; PostgreSQL client tools of Neon's major version (Neon runs 16/17: `PG_BIN` must be ≥ that); a second
PostgreSQL server for the restore check (a local one is fine) with a `CREATEDB` login and the `geoattend_tenant` role
(`NOLOGIN`); an S3-compatible bucket in **another** provider/account with versioning or object lock. A settings file
outside the repository, readable only by the backup user (on Windows: its folder restricted with `icacls`, BACKUPS.md):

```
NODE_ENV=production
DATABASE_URL=postgresql://<owner>:<password>@<endpoint>.<region>.aws.neon.tech/<db>?sslmode=require   # direct host, not -pooler
PG_BIN=<folder with pg_dump/pg_restore 17>
BACKUP_DIR=<private folder>
BACKUP_ENCRYPTION_KEY=<32 bytes base64, NOT the field key>
FIELD_ENCRYPTION_KEY_ID=<output of npm run keys:fingerprint where the field key is>
BACKUP_VERIFY_DATABASE_URL=postgresql://verifier:<pw>@localhost:<port>/postgres
BACKUP_S3_BUCKET=… BACKUP_S3_REGION=… BACKUP_S3_ENDPOINT=… BACKUP_S3_ACCESS_KEY_ID=… BACKUP_S3_SECRET_ACCESS_KEY=…
BACKUP_S3_SSE=AES256   (or none for a provider that rejects the header; the file is encrypted by us anyway)
BACKUP_MAX_AGE_HOURS=26
```

The exact command (scheduled daily, e.g. Windows Task Scheduler at 02:30 IST, or the systemd timer on Linux):

```
cd <repo> && set GEOATTEND_ENV_FILE=<settings file> && npm run db:backup:production -w @geoattend/api
```

then `npm run db:backup:prune -w @geoattend/api -- --apply`. Neon notes: the job keeps one read-only
`REPEATABLE READ` transaction open for the whole dump + checksum pass (13.5 min at the drill size, E1), which keeps
Neon's compute awake and holds back cleanup for that time; checksums read every row once more (compute cost);
`pg_stat_statements`/`neon` extensions are left out of the restore check with a note (5e1149a). Because Vercel's
`BACKUP_MAX_AGE_HOURS` is 0 (no backup folder there), the age alert must come from the backup machine itself
(its API/worker with `BACKUP_MAX_AGE_HOURS=26`, or a scheduled `npm run db:backup:verify` whose failure e-mails
someone) — **not set up yet**.

Restoring a logical backup into a Neon branch: create a new branch (`neon branches create --project-id <project>
--name restore-<date>`; or a new Neon project if the old one is lost), make sure its owner role may create databases
(Neon's default role can) and that `geoattend_tenant` exists on it (COMPANY-ISOLATION.md), then from the backup machine:

```
set DATABASE_URL=postgresql://<owner>:<pw>@<branch endpoint, no -pooler>/neondb?sslmode=require
set BACKUP_ENCRYPTION_KEY=<from custody> & set FIELD_ENCRYPTION_KEY=<from custody> & set RESTORE_CONFIRM=geoattend_restored
npm run db:restore -w @geoattend/api -- <file.dump.enc> geoattend_restored
```

(`db:restore` creates the named database itself on that server and refuses an existing name.) It decrypts, checks the
tag, the manifest SHA-256s and the field key fingerprint, restores, compares all 66 tables' checksums with the
manifest and decrypts one account number. Not run against Neon by this audit (no access, by rule).

### RPO / RTO for Neon production

| | Value | Status |
|---|---|---|
| RPO, Neon history inside the window | seconds to minutes (any timestamp) | **target, not measured** (Neon feature, not tested here) |
| RPO, if the Neon project/account is lost | up to 24 h (+ a missed night) from the nightly logical backup | **target**; the job has not run against Neon |
| RTO, Neon branch from history | minutes to create the branch + repoint Vercel + redeploy (≈ 15–30 min with a person who knows the steps) | **target, not measured** |
| RTO, logical backup at the drill size (1.6 GB, 1,500 employees, 90 days) | measured locally: decrypt+verify 73.2 s, restore + content check 493.6 s (8.2 min) (R5–R6); over the internet to Neon add the upload of ~380 MB and Neon's write speed | **measured locally only** |
| RTO, first real incident | 1–3 h (people, keys from custody, new branch, roles, env vars) | estimate |

## What a backup contains and who can read it

- Everything in the database: credentials as scrypt hashes, token hashes, TOTP secrets encrypted with a key derived
  from `JWT_SECRET` (so `JWT_SECRET` must also be kept to restore platform 2FA), bank accounts encrypted with
  `FIELD_ENCRYPTION_KEY`, PAN/UAN/ESI/PF numbers and Aadhaar last 4 in clear, location history within retention,
  audit logs. Not photos.
- Local copies: `BACKUP_DIR` (default `data/backups`). Since au-bak: `.dump.enc`, AES-256-GCM, readable only with
  `BACKUP_ENCRYPTION_KEY`; created `0600` on POSIX. On Windows the folder ACL decides (drill E4: inherited
  `Users:(RX)`), but the content is ciphertext either way. Older plain `.dump` files stay readable by anyone who can
  read the folder: delete them once encrypted backups exist.
  The API container mounts it read-only for the hourly check.
- Off-site: whoever holds the bucket credentials. BACKUPS.md asks for a bucket in another account with versioning or
  object lock and write-only credentials; the script itself also needs `GetObject` (read-back) and `DeleteObject`
  (retention), so "write-only" is not possible as written: use object lock for immutability instead.
- Retention: 14 proven local dumps (`BACKUP_KEEP`), 30 off-site (`BACKUP_OFFSITE_KEEP`). Failed and unproven backups are
  never pruned automatically. Deleting old off-site dumps also deletes old copies of personal data (DPDP), so the 30-day
  window is also the erasure delay for a deleted employee's data.

## Secrets to keep outside the database backup

| Secret | Without it after a restore |
|---|---|
| `BACKUP_ENCRYPTION_KEY` | **no encrypted backup can be restored** (keep every old key while backups made with it are retained) |
| `FIELD_ENCRYPTION_KEY` | bank account numbers unreadable (payslips still show the last 4); `db:restore` refuses a different key by fingerprint |
| `JWT_SECRET` | everyone signs in again (expected); platform administrators' TOTP secrets cannot be opened → 2FA must be reset |
| `STORAGE_SIGNING_KEY`, S3 credentials | photo links / photo access |
| Owner and tenant database passwords | set new ones (roles are server objects, not in the dump) |

Keep these in the secret manager used for deployment **and** an offline, access-controlled copy, reviewed at each
rotation. Never in the same bucket as the dumps.

## Recovery runbook additions

Insert into BACKUPS.md "Restoring after a loss" between steps 3 and 5:

1. Before restoring: on the target server create `geoattend_owner` and `geoattend_tenant` (COMPANY-ISOLATION.md), and
   any extension the source had (`pg_restore --list <dump> | grep EXTENSION`).
2. After restoring, compare per-table checksums, not only counts: **automated** since au-bak (`db:restore` compares
   all tables with the manifest, exit 3 on a difference; the production job proves the same before `RESTORE_PROVEN`).
3. Set the **same** `FIELD_ENCRYPTION_KEY` and `JWT_SECRET` as the source (from the custody copies, BACKUPS.md *Keys*);
   `db:restore` refuses a different field key by fingerprint and decrypts one stored account number itself.
4. Check `SELECT max(version) FROM schema_migrations` against the code you deploy; the API applies newer migrations on
   start (041 and 043 stop on bad data and say how to fix it).

## Monitoring that a backup is healthy

- Hourly in the API: the newest proven manifest must be younger than `BACKUP_MAX_AGE_HOURS`, else an `ops_alerts`
  entry is sent to `ALERT_WEBHOOK_URL` / `OPS_ALERT_EMAILS` (BACKGROUND-JOBS.md). Delivery to a person: **BLOCKED**
  (no channel configured anywhere available to this audit).
- `npm run db:backup:verify` re-hashes every dump against its manifest.
- Recommended before launch: one real run against the production database with a real bucket, a restore of the
  downloaded copy on a separate server, and a test alert to the on-call channel.

## Tests (branch au-bak, `npx vitest run` in apps/api, `PG_BIN` = PostgreSQL 18.4 client tools)

| Run | Files | Tests | Time |
|---|---|---|---|
| Full suite after items 1–4, 6 | 77 passed, 1 skipped (78) | **1,180 passed, 12 skipped, 1 todo, 0 failed** | 6 min 30 s |
| Full suite at the final commit, machine heavily loaded by other work | 72 passed, 5 failed, 1 skipped | 1,177 passed, 5 failed, 12 skipped, 1 todo (1,195) | 8 min 2 s |
| Those 5 files alone (`audit-permission-matrix`, `audit-tenant-cross`, `penetration`, `platform`, `tenancy`) | 4 passed, 1 failed | 94 passed, 1 failed (`penetration`, `connect EADDRINUSE`) | 3 min |
| `penetration.test.ts` alone | 1 passed | 27 passed | — |

The 5 failures were `connect EADDRINUSE 127.0.0.1:<port>` (4) and one `503` under load (`audit-tenant-cross` C5a); none in
files this branch changed, and all pass alone. New tests: `backup-encryption` (16), `backup-keys` (8),
`table-checksums` (4), `restore-extensions` (3), `retention-batches` (4), `restore-target` (+1).

