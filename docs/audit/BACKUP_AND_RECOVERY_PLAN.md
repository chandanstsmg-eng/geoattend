# Backup and recovery plan (Phase 13)

Branch `au-db`. Date: 29 November 2026. Companion to [../BACKUPS.md](../BACKUPS.md) (how the nightly job works) and
[DATABASE_AUDIT_REPORT.md](DATABASE_AUDIT_REPORT.md). Everything here was run on throw-away clusters in
`D:\au-db-scratch` with synthetic data; no real database was read or written.

## Summary

| Severity | Finding | Status |
|---|---|---|
| HIGH | **Backups are not encrypted.** The dump (custom format, compressed only) holds password hashes, PAN/UAN numbers, names, phone numbers, every location reading kept, and the encrypted account numbers. The S3 upload sets no server-side or client-side encryption, and the local file is written with the default mode (`-rw-r--r--` observed) | Open: encrypt before upload (e.g. `age`/GPG with a key not stored on the server) or enforce bucket SSE-KMS with a key policy; `chmod 600` / `umask 077` for the backup job |
| HIGH | **`FIELD_ENCRYPTION_KEY` is not in any backup.** A restored database without the same key cannot show or pay to any bank account (AES-256-GCM, no fallback) | Open: store the key in a secret manager **and** an offline copy, separately from the dump bucket; recovery runbook step added below |
| MEDIUM | With a verify login that may create databases but not roles (what BACKUPS.md asked for), **every `db:backup:production` run failed** after the full dump (`permission denied to create role`) | **Fixed** (03ce252): checked first, clear message; BACKUPS.md now says to create `geoattend_tenant` on the verify server |
| MEDIUM | The restore check fails (`--exit-on-error`) when the source database has an extension the verify login may not create (observed with `pg_stat_statements`, which managed providers often preinstall) | Open: on Neon/managed sources, verify with a login that can create those extensions, or restore to a server where they exist |
| MEDIUM | Restore proof compares **row counts only**; content could differ with equal counts | Mitigated in this drill by per-table checksums (below); recommend adding the checksum query to the job |
| MEDIUM | RPO is 24 h with nightly dumps; no point-in-time recovery is configured anywhere in the repository | Open: enable the provider's PITR (Neon has it per branch) before launch |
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

## Recovery point (RPO) and recovery time (RTO), honestly

| | Value | Basis |
|---|---|---|
| RPO, as built | **up to 24 h** (+ a failed night = 48 h before the 26 h alert fires and someone acts) | nightly timer 02:30, `BACKUP_MAX_AGE_HOURS=26` |
| RPO, with provider PITR | minutes | not configured or tested here |
| RTO, database only, at the drill size (1.6 GB, 1,500 employees, 90 days) | **≈ 15–20 min** of machine time: download (not measured) + restore 5 min 31 s + count/checksum check 4 min + app start (migrations, seconds) | B6, B7 |
| RTO, realistic first incident | **1–3 h**: someone must be reached, find the right manifest, provision a server, create the roles, set `FIELD_ENCRYPTION_KEY`, repoint `DATABASE_URL`/`APP_DATABASE_URL` | not rehearsed with people |
| Scaling | restore time grows roughly linearly with location history; a year of history for 5,000 employees is ~15× this drill (order of 1–1½ h restore) | extrapolation, not measured |

Losing `FIELD_ENCRYPTION_KEY` is not covered by any RTO: account numbers are then unrecoverable and must be collected again.

## What a backup contains and who can read it

- Everything in the database: credentials as scrypt hashes, token hashes, TOTP secrets encrypted with a key derived
  from `JWT_SECRET` (so `JWT_SECRET` must also be kept to restore platform 2FA), bank accounts encrypted with
  `FIELD_ENCRYPTION_KEY`, PAN/UAN/ESI/PF numbers and Aadhaar last 4 in clear, location history within retention,
  audit logs. Not photos.
- Local copies: `BACKUP_DIR` (default `data/backups`), plain files; readable by any account that can read the folder.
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
| `FIELD_ENCRYPTION_KEY` | bank account numbers unreadable (payslips still show the last 4) |
| `JWT_SECRET` | everyone signs in again (expected); platform administrators' TOTP secrets cannot be opened → 2FA must be reset |
| `STORAGE_SIGNING_KEY`, S3 credentials | photo links / photo access |
| Owner and tenant database passwords | set new ones (roles are server objects, not in the dump) |

Keep these in the secret manager used for deployment **and** an offline, access-controlled copy, reviewed at each
rotation. Never in the same bucket as the dumps.

## Recovery runbook additions

Insert into BACKUPS.md "Restoring after a loss" between steps 3 and 5:

1. Before restoring: on the target server create `geoattend_owner` and `geoattend_tenant` (COMPANY-ISOLATION.md), and
   any extension the source had (`pg_restore --list <dump> | grep EXTENSION`).
2. After restoring, compare per-table checksums, not only counts (query in `D:\au-db-scratch\sql\checksums.sql`,
   proposed for `scripts/`).
3. Set the **same** `FIELD_ENCRYPTION_KEY` and `JWT_SECRET` as the source; open one employee's bank details through the
   audited reveal to prove the key.
4. Check `SELECT max(version) FROM schema_migrations` against the code you deploy; the API applies newer migrations on
   start (041 and 043 stop on bad data and say how to fix it).

## Monitoring that a backup is healthy

- Hourly in the API: the newest proven manifest must be younger than `BACKUP_MAX_AGE_HOURS`, else an `ops_alerts`
  entry is sent to `ALERT_WEBHOOK_URL` / `OPS_ALERT_EMAILS` (BACKGROUND-JOBS.md). Delivery to a person: **BLOCKED**
  (no channel configured anywhere available to this audit).
- `npm run db:backup:verify` re-hashes every dump against its manifest.
- Recommended before launch: one real run against the production database with a real bucket, a restore of the
  downloaded copy on a separate server, and a test alert to the on-call channel.
