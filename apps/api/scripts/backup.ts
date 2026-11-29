/**
 * Database backup with pg_dump (custom format). Uses PG_BIN's pg_dump when set; otherwise the embedded
 * package's (not included on Windows: use db:backup:online there), or PATH's for an external DATABASE_URL.
 *   npm run db:backup                → <BACKUP_DIR>/geoattend-<timestamp>.dump.enc (or .dump), and its .manifest.json
 * With BACKUP_ENCRYPTION_KEY the dump is encrypted as it is written (AES-256-GCM, lib/backup-crypto.ts); in
 * production the key is required. Without it (development only) a plain .dump is written, with a warning.
 * The manifest records the size and SHA-256 of the stored file, the encryption parameters, and whether
 * pg_restore could read the (decrypted) dump. That is not a restore: try one on a test server.
 * A failure is recorded too, and the command exits 1.
 * Photos are stored separately (data/photos or the S3 bucket) — back them up too.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { config } from '../src/config.js';
import { embeddedBinary, ensureDatabase } from '../src/db/postgres.js';
import { clientEnvironment } from '../src/db/restore-target.js';
import { sha256, writeManifest, type BackupManifest } from '../src/lib/backups.js';
import { dumpToFile, ensurePrivateDir, openBackup, resolveBackupKey } from '../src/lib/backup-io.js';
import { backupFieldKeyId } from '../src/lib/backup-keys.js';
import { errorText, redact } from '../src/lib/redact.js';

const createdAt = new Date().toISOString();
const dir = config.backups.dir;
ensurePrivateDir(dir);
let key: Buffer | null;
let fieldKeyId: string;
try {
  fieldKeyId = backupFieldKeyId(process.env, config.isProduction); // which FIELD_ENCRYPTION_KEY a restore will need
  const resolved = resolveBackupKey(process.env, config.isProduction);
  key = resolved.key;
  if (resolved.warning) console.warn(`  WARNING: ${resolved.warning}`);
} catch (err) {
  console.error(`  Backup FAILED: ${(err as Error).message}`);
  process.exit(1);
}
const file = path.join(dir, `geoattend-${createdAt.replace(/[:.]/g, '-')}.dump${key ? '.enc' : ''}`);
if (fs.existsSync(file)) throw new Error(`${file} already exists; a backup is never overwritten.`);

const manifest: BackupManifest = { version: 1, kind: 'dump', status: 'FAILED', createdAt, finishedAt: createdAt, files: [], fieldKeyId };
const finish = async (status: BackupManifest['status'], error?: string) => {
  manifest.files = fs.existsSync(file) ? [{ path: path.basename(file), size: fs.statSync(file).size, sha256: await sha256(file) }] : [];
  Object.assign(manifest, { status, finishedAt: new Date().toISOString() }, error ? { error } : {});
  writeManifest(file, manifest);
};

try {
  const url = await ensureDatabase();
  const external = !!config.externalDatabaseUrl;
  const client = clientEnvironment(url);
  const env = { ...process.env, PGPASSWORD: client.password };
  // PG_BIN, when set, wins; else PATH for an external server, else the embedded package.
  const tool = async (name: 'pg_dump' | 'pg_restore') => (external && !process.env.PG_BIN ? name : await embeddedBinary(name));
  const enc = await dumpToFile({ pgDump: await tool('pg_dump'), args: ['--format=custom', '--no-owner', client.url], env, file, key, fieldKeyId, createdAt });
  if (enc) manifest.encryption = enc;
  manifest.files = [{ path: path.basename(file), size: fs.statSync(file).size, sha256: await sha256(file) }];
  const opened = await openBackup(file, key, { manifest }); // decrypts and checks the tag: the stored file is what is read
  try {
    execFileSync(await tool('pg_restore'), ['--list', opened.dumpPath], { stdio: 'ignore', windowsHide: true });
  } finally {
    opened.cleanup();
  }
  await finish('READABLE');
  console.log(`  Backup written to ${file}${enc ? ` (AES-256-GCM, key ${enc.keyId})` : ' (NOT encrypted)'}. pg_restore can read it; it has not been restored.`);
} catch (err) {
  const message = redact(errorText(err)).slice(0, 500);
  await finish('FAILED', message);
  console.error(`  Backup FAILED: ${message}`);
  process.exit(1);
}
