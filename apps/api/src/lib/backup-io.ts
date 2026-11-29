/**
 * Writing a dump into a backup file, and opening a backup file for pg_restore, for scripts/backup.ts,
 * scripts/backup-production.ts and scripts/restore.ts.
 *
 * - With BACKUP_ENCRYPTION_KEY the dump is streamed from pg_dump straight into an AES-256-GCM envelope
 *   (lib/backup-crypto.ts): no plain copy is written while backing up. In production the key is required.
 * - Backup files and manifests are created owner-only (0600) on POSIX. On Windows Node cannot set that; the
 *   file inherits the folder's ACL (docs/BACKUPS.md says how to restrict it with icacls).
 * - A legacy plain dump (made before encryption) can still be restored; a warning says so.
 */
import { spawn } from 'node:child_process';
import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { backupFileKind, backupKeyBytes, createPrivateWriteStream, decryptToFile, encryptToFile, keyFingerprint, privateTempDir, readHeader, type EncryptedHeader, type EncryptionRecord } from './backup-crypto.js';
import { sha256, type BackupManifest } from './backups.js';
import { tableFingerprints, type TableFingerprints } from './table-checksums.js';
import { clientEnvironment } from '../db/restore-target.js';

/** The backup key, or null where running unencrypted is allowed (never in production). */
export function resolveBackupKey(env: Record<string, string | undefined>, production: boolean): { key: Buffer | null; warning: string | null } {
  const raw = (env.BACKUP_ENCRYPTION_KEY ?? '').trim();
  if (raw) return { key: backupKeyBytes(raw), warning: null };
  if (production) throw new Error('BACKUP_ENCRYPTION_KEY is required for backups in production (32 random bytes, base64: openssl rand -base64 32). Keep it apart from the backups (docs/BACKUPS.md).');
  return { key: null, warning: 'BACKUP_ENCRYPTION_KEY is not set: this backup is NOT encrypted (allowed outside production only).' };
}

/** Folder for backups: created 0700 on POSIX. */
export function ensurePrivateDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/**
 * Runs pg_dump (custom format, to stdout) and writes its output to `file`, encrypted when `key` is given.
 * Rejects when pg_dump fails; the partial file stays so the FAILED manifest can describe it.
 */
export async function dumpToFile(o: { pgDump: string; args: string[]; env: NodeJS.ProcessEnv; file: string; key: Buffer | null; fieldKeyId?: string; createdAt?: string }): Promise<EncryptionRecord | null> {
  const child = spawn(o.pgDump, [...o.args], { env: o.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
  const exited = new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
  let record: EncryptionRecord | null = null;
  const writing = o.key ? encryptToFile(child.stdout, o.file, o.key, { fieldKeyId: o.fieldKeyId, createdAt: o.createdAt }).then((r) => void (record = r)) : pipeline(child.stdout, createPrivateWriteStream(o.file));
  const [code] = await Promise.all([exited, writing]);
  if (code !== 0) throw new Error(`pg_dump exited with code ${code}: ${stderr.trim().slice(-500)}`);
  return record;
}

/**
 * pg_dump and every table's count and content checksum in ONE snapshot, so the checksums describe exactly what the
 * dump holds. The checksums are read while pg_dump runs (same exported snapshot), not after it.
 */
export async function snapshotDump(sourceUrl: string, o: { pgDump: string; file: string; key: Buffer | null; fieldKeyId?: string; createdAt?: string }): Promise<{ encryption: EncryptionRecord | null; tables: TableFingerprints }> {
  const c = new pg.Client({ connectionString: sourceUrl });
  await c.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshot = (await c.query('SELECT pg_export_snapshot() AS s')).rows[0].s as string;
    const client = clientEnvironment(sourceUrl);
    const dumping = dumpToFile({ ...o, args: ['--format=custom', '--no-owner', `--snapshot=${snapshot}`, client.url], env: { ...process.env, PGPASSWORD: client.password } });
    dumping.catch(() => undefined); // awaited below; a failure while checksumming must not leave it unhandled
    const tables = await tableFingerprints(c);
    const encryption = await dumping;
    await c.query('COMMIT');
    return { encryption, tables };
  } finally {
    await c.end().catch(() => undefined);
  }
}

export const manifestFileFor = (file: string) => `${file}.manifest.json`;

export function readManifestFor(file: string): BackupManifest | null {
  try {
    return JSON.parse(fs.readFileSync(manifestFileFor(file), 'utf8'));
  } catch {
    return null;
  }
}

export interface OpenedBackup {
  /** A plain pg_dump file pg_restore can read. */
  dumpPath: string;
  encrypted: boolean;
  header: EncryptedHeader | null;
  manifest: BackupManifest | null;
  warnings: string[];
  /** Removes the decrypted copy. Always call it. */
  cleanup: () => void;
}

/**
 * Makes a backup file restorable: checks it against its manifest (when there is one), decrypts it into a private
 * temporary folder and verifies the authentication tag. Nothing is created in any database here, so a wrong key
 * or an altered file stops the restore before it starts.
 */
export async function openBackup(file: string, key: Buffer | null, opts: { manifest?: BackupManifest | null; tempDir?: string } = {}): Promise<OpenedBackup> {
  if (!fs.existsSync(file)) throw new Error(`Backup file not found: ${file}`);
  const manifest = opts.manifest === undefined ? readManifestFor(file) : opts.manifest;
  const warnings: string[] = [];
  const kind = backupFileKind(file);
  // A missing or wrong key is refused from the header, before the whole file is hashed (drill: 47 s saved at 380 MB).
  if (kind === 'encrypted') {
    if (!key) throw new Error('This backup is encrypted: set BACKUP_ENCRYPTION_KEY to the key it was made with.');
    const { header } = readHeader(file);
    const configured = keyFingerprint(key, 'backup');
    if (header.keyId !== configured) throw new Error(`Wrong BACKUP_ENCRYPTION_KEY: this backup was encrypted with key ${header.keyId}, the configured key is ${configured}. Nothing was restored.`);
  }
  const listed = manifest?.files?.find((f) => f.path === path.basename(file));
  if (listed) {
    if ((await sha256(file)) !== listed.sha256) throw new Error(`${path.basename(file)} does not match the SHA-256 in its manifest: it was changed or damaged. Nothing was restored.`);
  } else warnings.push('No manifest beside this file, so its SHA-256 could not be checked against one.');
  if (kind === 'plain-dump') {
    warnings.push('This backup is NOT encrypted (made before encryption at rest, or without BACKUP_ENCRYPTION_KEY). Restoring it anyway; keep such files only where nobody else can read them, and delete them once newer encrypted backups exist.');
    return { dumpPath: file, encrypted: false, header: null, manifest, warnings, cleanup: () => undefined };
  }
  if (kind !== 'encrypted') throw new Error(`${path.basename(file)} is neither an encrypted TimeSync backup nor a pg_dump custom-format file.`);
  if (!key) throw new Error('This backup is encrypted: set BACKUP_ENCRYPTION_KEY to the key it was made with.');
  const dir = opts.tempDir ?? privateTempDir();
  const out = path.join(dir, `${path.basename(file).replace(/\.enc$/, '')}`);
  try {
    const { header } = await decryptToFile(file, out, key, manifest?.encryption);
    return { dumpPath: out, encrypted: true, header, manifest, warnings, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}
