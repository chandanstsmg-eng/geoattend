/**
 * Production backup: dump, prove it restores, copy it off the machine, keep a bounded history.
 *   npm run db:backup:production -w @geoattend/api
 * Run it on a schedule (deploy/geoattend-backup.timer, or cron). Every run writes
 * <BACKUP_DIR>/geoattend-<time>.dump and its manifest; a failed run writes a FAILED manifest and exits 1,
 * and the hourly backup check then raises an operations alert (docs/BACKUPS.md).
 *
 * 1. Takes every table's row count and content checksum (lib/table-checksums.ts) and runs pg_dump in ONE database
 *    snapshot, so they describe the dump exactly; both go in the manifest.
 *    The dump streams from pg_dump into AES-256-GCM encryption (BACKUP_ENCRYPTION_KEY, required in production;
 *    lib/backup-crypto.ts): <BACKUP_DIR>/geoattend-<time>.dump.enc, created owner-only. No plain copy is written.
 * 2. Restores the dump into a new scratch database on BACKUP_VERIFY_DATABASE_URL (a login allowed to create
 *    databases, ideally on another server) and compares every table's count AND content checksum. Only then is it
 *    RESTORE_PROVEN.
 *    The encrypted file is decrypted for this into a private temporary folder (tag verified first) and that
 *    plain copy is deleted afterwards, so the proof covers decrypting the very file that is kept.
 *    The scratch database is always dropped afterwards; nothing else is ever dropped.
 * 3. With BACKUP_S3_BUCKET set, uploads the dump and its manifest, downloads the dump again and checks its
 *    SHA-256 (uploads ask for server-side encryption, BACKUP_S3_SSE, default AES256), then removes off-site copies beyond the newest BACKUP_OFFSITE_KEEP. Nothing is removed unless the
 *    new copy was verified first.
 *
 * Settings (environment): BACKUP_ENCRYPTION_KEY (required in production), FIELD_ENCRYPTION_KEY or FIELD_ENCRYPTION_KEY_ID
 * (its fingerprint is recorded, never the key; required in production), BACKUP_S3_SSE, DATABASE_URL (the database to back up), PG_BIN (folder holding pg_dump and
 * pg_restore of the server's major version; else they must be on PATH), BACKUP_VERIFY_DATABASE_URL,
 * BACKUP_S3_BUCKET, BACKUP_S3_ENDPOINT (non-AWS), BACKUP_S3_REGION, BACKUP_S3_ACCESS_KEY_ID,
 * BACKUP_S3_SECRET_ACCESS_KEY, BACKUP_S3_FORCE_PATH_STYLE, BACKUP_S3_PREFIX, BACKUP_OFFSITE_KEEP.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pg from 'pg';
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { config } from '../src/config.js';
import { ensureDatabase } from '../src/db/postgres.js';
import { clientEnvironment, databaseName, dropScratchDatabase, ensureTenantRole, prepareRestoreTarget, withDatabase } from '../src/db/restore-target.js';
import { sha256, writeManifest, type BackupManifest } from '../src/lib/backups.js';
import { ensurePrivateDir, openBackup, resolveBackupKey, snapshotDump } from '../src/lib/backup-io.js';
import { extensionSkipArgs } from '../src/lib/restore-extensions.js';
import { privateTempDir } from '../src/lib/backup-crypto.js';
import { compareFingerprints, tableFingerprints, type TableFingerprints } from '../src/lib/table-checksums.js';
import { backupFieldKeyId } from '../src/lib/backup-keys.js';
import { offsitePutOptions } from '../src/lib/backup-offsite.js';
import { errorText, redact } from '../src/lib/redact.js';

const run = promisify(execFile);
const env = (k: string, d = '') => (process.env[k] ?? d).trim();
const bin = (name: string) => (env('PG_BIN') ? path.join(env('PG_BIN'), name) : name);

const createdAt = new Date().toISOString();
const stamp = createdAt.replace(/[:.]/g, '-');
const dir = config.backups.dir;
ensurePrivateDir(dir);
// Refuses to start in production without a backup key: an unencrypted dump of personal data must not be made there.
let backupKey: Buffer | null;
let fieldKeyId: string;
try {
  fieldKeyId = backupFieldKeyId(process.env, config.isProduction); // which FIELD_ENCRYPTION_KEY a restore will need
  const resolved = resolveBackupKey(process.env, config.isProduction);
  backupKey = resolved.key;
  offsitePutOptions(process.env); // a wrong BACKUP_S3_SSE is refused before the dump, not after it
  if (resolved.warning) console.warn(`  WARNING: ${resolved.warning}`);
} catch (err) {
  console.error(`  Backup FAILED: ${(err as Error).message}`);
  process.exit(1);
}
const file = path.join(dir, `geoattend-${stamp}.dump${backupKey ? '.enc' : ''}`);
if (fs.existsSync(file)) throw new Error(`${file} already exists; a backup is never overwritten.`);

const manifest: BackupManifest = { version: 1, kind: 'dump', status: 'FAILED', createdAt, finishedAt: createdAt, files: [], fieldKeyId };
const describeFile = async () => {
  manifest.files = fs.existsSync(file) ? [{ path: path.basename(file), size: fs.statSync(file).size, sha256: await sha256(file) }] : [];
};
// Written exactly once, when everything (off-site copy included) has succeeded or failed: a manifest is never
// rewritten, so writing it early would leave a failure after that point unrecorded, and unalerted.
const save = () => {
  manifest.finishedAt = new Date().toISOString();
  writeManifest(file, manifest);
};

async function dumpAndCount(sourceUrl: string): Promise<TableFingerprints> {
  const { encryption, tables } = await snapshotDump(sourceUrl, { pgDump: bin('pg_dump'), file, key: backupKey, fieldKeyId, createdAt });
  if (encryption) manifest.encryption = encryption;
  manifest.tables = tables;
  return tables;
}

async function restoreCheck(verifyUrl: string, expected: TableFingerprints, dumpPath: string) {
  const scratch = `geoattend_restore_check_${Date.now()}`;
  await ensureTenantRole(verifyUrl); // checked before the scratch database is created
  const url = await prepareRestoreTarget(verifyUrl, scratch); // creates it; refuses any name already in use
  try {
    const client = clientEnvironment(url);
    // Monitoring extensions the verify login may not create (pg_stat_statements on managed hosts) are left out, with a note.
    const work = privateTempDir('timesync-restore-list-');
    try {
      const skip = await extensionSkipArgs(bin('pg_restore'), dumpPath, work);
      await run(bin('pg_restore'), ['--no-owner', '--exit-on-error', ...skip, `--dbname=${client.url}`, dumpPath], { env: { ...process.env, PGPASSWORD: client.password }, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    let restored: TableFingerprints;
    try {
      restored = await tableFingerprints(c);
    } finally {
      await c.end();
    }
    return compareFingerprints(expected, restored);
  } finally {
    // Only the scratch database made above is ever dropped, and only by its own generated name.
    // A failure to drop it must not hide the check's own result (drill, 29 Nov 2026): it is reported on its own.
    if (/^geoattend_restore_check_\d+$/.test(scratch)) {
      await dropScratchDatabase(verifyUrl, scratch).catch((e: Error) => {
        manifest.warnings = [...(manifest.warnings ?? []), redact(e.message).slice(0, 300)];
        console.warn(`  WARNING: ${e.message}`);
      });
    }
  }
}

function offsiteClient() {
  return new S3Client({
    region: env('BACKUP_S3_REGION', 'us-east-1'),
    endpoint: env('BACKUP_S3_ENDPOINT') || undefined,
    forcePathStyle: env('BACKUP_S3_FORCE_PATH_STYLE') === 'true',
    credentials: env('BACKUP_S3_ACCESS_KEY_ID') ? { accessKeyId: env('BACKUP_S3_ACCESS_KEY_ID'), secretAccessKey: env('BACKUP_S3_SECRET_ACCESS_KEY') } : undefined,
  });
}

async function copyOffsite(bucket: string) {
  const s3 = offsiteClient();
  const prefix = env('BACKUP_S3_PREFIX', 'geoattend/');
  const key = `${prefix}${path.basename(file)}`;
  const local = manifest.files[0]!;
  const sse = offsitePutOptions(process.env);
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: fs.createReadStream(file), ContentLength: local.size, ContentType: 'application/octet-stream', Metadata: { sha256: local.sha256 }, ...sse }));
  // Read it back: a copy counts only if what is stored is byte for byte what was made.
  const got = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const h = createHash('sha256');
  for await (const chunk of got.Body as AsyncIterable<Uint8Array>) h.update(chunk);
  const remote = h.digest('hex');
  if (remote !== local.sha256) throw new Error(`The off-site copy differs from the backup (sha256 ${remote.slice(0, 12)}… vs ${local.sha256.slice(0, 12)}…).`);
  manifest.offsite = { bucket, key, sha256: remote, verifiedAt: new Date().toISOString() };
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: `${key}.manifest.json`, Body: JSON.stringify(manifest, null, 1), ContentType: 'application/json', ...sse }));

  // Retention, only after the new copy was verified: the newest BACKUP_OFFSITE_KEEP dumps stay.
  const keep = Math.max(1, Number(env('BACKUP_OFFSITE_KEEP', '30')) || 30);
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    for (const o of page.Contents ?? []) if (o.Key && /geoattend-[^/]+\.dump(\.enc)?$/.test(o.Key)) keys.push(o.Key);
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  const old = keys.sort().reverse().slice(keep);
  for (const k of old) {
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: k }));
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: `${k}.manifest.json` }));
  }
  return { key, removed: old.length, kept: Math.min(keep, keys.length) };
}

try {
  const sourceUrl = config.externalDatabaseUrl || (await ensureDatabase());
  const counts = await dumpAndCount(sourceUrl);
  await describeFile();
  // Decrypt what was written (tag and plain SHA-256 checked) before calling it readable: the kept file is what is proven.
  const opened = await openBackup(file, backupKey, { manifest });
  try {
    await run(bin('pg_restore'), ['--list', opened.dumpPath], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    manifest.status = 'READABLE';
    manifest.databases = [databaseName(sourceUrl)];
    const verifyUrl = env('BACKUP_VERIFY_DATABASE_URL');
    if (verifyUrl) {
      const check = await restoreCheck(withDatabase(verifyUrl, databaseName(verifyUrl) || 'postgres'), counts, opened.dumpPath);
      manifest.tablesMatching = check.matching;
      manifest.tablesDifferent = check.different;
      if (check.different.length) throw new Error(`The restored copy differs in ${check.different.length} tables: ${check.different.slice(0, 3).join('; ')}`);
      manifest.status = 'RESTORE_PROVEN';
    }
  } finally {
    opened.cleanup();
  }
  const bucket = env('BACKUP_S3_BUCKET');
  const offsite = bucket ? await copyOffsite(bucket) : null;
  save();
  console.log(`  Backup ${path.basename(file)}${manifest.encryption ? ' (AES-256-GCM, key ' + manifest.encryption.keyId + ')' : ' (NOT encrypted)'}: ${manifest.status}${manifest.tablesMatching != null ? `, ${manifest.tablesMatching} tables restored with identical counts and content checksums` : ' (not restored: set BACKUP_VERIFY_DATABASE_URL)'}.`);
  console.log(offsite ? `  Off-site copy verified at ${bucket}/${offsite.key}; ${offsite.kept} kept, ${offsite.removed} older removed.` : '  No off-site copy: set BACKUP_S3_BUCKET. A backup on the same machine does not survive losing that machine.');
  process.exit(0);
} catch (err) {
  manifest.status = 'FAILED';
  manifest.error = redact(errorText(err)).slice(0, 500);
  delete manifest.offsite;
  await describeFile().catch(() => undefined);
  try {
    save();
  } catch (e) {
    console.error(`  Could not record the failure: ${errorText(e)}`);
  }
  console.error(`  Backup FAILED: ${manifest.error}`);
  process.exit(1);
}
