/**
 * Encryption at rest for backups (audit: dumps were plain files, uploaded without server-side encryption, readable by
 * other OS users). Unit tests of the envelope, plus the real scripts against throw-away databases when PG_BIN holds
 * pg_dump/pg_restore of the test server's major version (skipped otherwise: the Windows embedded package has none).
 */
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API_ROOT, productionConfigErrors } from '../src/config.js';
import { dropDatabase, ensureDatabase } from '../src/db/postgres.js';
import { backupFileKind, backupKeyProblem, decryptToFile, encryptToFile, keyFingerprint, readHeader } from '../src/lib/backup-crypto.js';
import { dumpToFile, openBackup, resolveBackupKey } from '../src/lib/backup-io.js';
import { offsitePutOptions } from '../src/lib/backup-offsite.js';
import { listBackups, sha256, writeManifest } from '../src/lib/backups.js';

const exe = (n: string) => (os.platform() === 'win32' ? `${n}.exe` : n);
const K1 = crypto.randomBytes(32);
const K2 = crypto.randomBytes(32);
const SECRET = 'ABCDE1234F-very-personal-PAN';
let dir: string;
beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-bk-enc-'))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const payload = (n = 300_000) => Buffer.concat([Buffer.from('PGDMP'), crypto.randomBytes(n), Buffer.from(SECRET)]);
async function encrypted(data = payload(), key = K1, extra = {}, name = 'geoattend-2026-11-29T01-00-00-000Z.dump.enc') {
  const file = path.join(dir, name);
  const rec = await encryptToFile(Readable.from([data.subarray(0, 1000), data.subarray(1000)]), file, key, extra);
  return { file, rec, data };
}

describe('backup envelope (AES-256-GCM, per-file data key)', () => {
  it('round-trips, and the stored file holds neither the plain dump nor any key', async () => {
    const { file, rec, data } = await encrypted();
    const stored = fs.readFileSync(file);
    expect(backupFileKind(file)).toBe('encrypted');
    expect(stored.includes(Buffer.from(SECRET))).toBe(false);
    expect(stored.includes(Buffer.from('PGDMP'))).toBe(false);
    expect(stored.includes(K1)).toBe(false);
    expect(stored.toString('latin1')).not.toContain(K1.toString('base64'));
    expect(rec).toMatchObject({ algorithm: 'AES-256-GCM', keyWrap: 'AES-256-GCM', keyId: keyFingerprint(K1, 'backup'), plainSize: data.length, plainSha256: crypto.createHash('sha256').update(data).digest('hex') });
    expect(rec.iv).toBe(readHeader(file).header.iv);
    const out = path.join(dir, 'plain.dump');
    await decryptToFile(file, out, K1, rec);
    expect(fs.readFileSync(out).equals(data)).toBe(true);
  });

  it('two backups of the same data share neither key nor IV', async () => {
    const data = payload(1000);
    const a = await encryptToFile(Readable.from([data]), path.join(dir, 'a'), K1);
    const b = await encryptToFile(Readable.from([data]), path.join(dir, 'b'), K1);
    expect(a.iv).not.toBe(b.iv);
    expect(readHeader(path.join(dir, 'a')).header.wrap.key).not.toBe(readHeader(path.join(dir, 'b')).header.wrap.key);
    expect(fs.readFileSync(path.join(dir, 'a')).equals(fs.readFileSync(path.join(dir, 'b')))).toBe(false);
  });

  it('one changed byte in the body fails the tag, and no plain output is left behind', async () => {
    const { file } = await encrypted();
    const bytes = fs.readFileSync(file);
    bytes[bytes.length - 5000] ^= 0x01;
    fs.writeFileSync(file, bytes);
    const out = path.join(dir, 'plain.dump');
    await expect(decryptToFile(file, out, K1)).rejects.toThrow(/integrity check/);
    expect(fs.existsSync(out)).toBe(false);
  });

  it('a truncated file and a changed header are refused', async () => {
    const { file } = await encrypted();
    const bytes = fs.readFileSync(file);
    fs.writeFileSync(file, bytes.subarray(0, bytes.length - 100));
    await expect(decryptToFile(file, path.join(dir, 'x'), K1)).rejects.toThrow(/integrity check/);
    // The header is additional authenticated data: e.g. a swapped field-key fingerprint is detected.
    const other = await encrypted(payload(), K1, { fieldKeyId: 'hmac-sha256:' + 'a'.repeat(32) }, 'other.enc');
    expect(readHeader(other.file).header.fieldKeyId).toContain('aaaa');
    const forged = fs.readFileSync(other.file);
    forged.write('b'.repeat(32), forged.indexOf(Buffer.from('a'.repeat(32))), 'latin1');
    fs.writeFileSync(other.file, forged);
    await expect(decryptToFile(other.file, path.join(dir, 'y'), K1)).rejects.toThrow(/integrity check/);
  });

  it('a wrong key is refused by fingerprint, without printing either key', async () => {
    const { file } = await encrypted();
    const err = await decryptToFile(file, path.join(dir, 'x'), K2).catch((e: Error) => e);
    expect(String(err)).toMatch(/Wrong BACKUP_ENCRYPTION_KEY/);
    for (const k of [K1, K2]) {
      expect(String(err)).not.toContain(k.toString('base64'));
      expect(String(err)).not.toContain(k.toString('hex'));
    }
  });

  it('files are created owner-only where the OS supports modes', async () => {
    const { file } = await encrypted();
    if (os.platform() === 'win32') {
      // Windows has no POSIX modes: Node maps 0600 to "not read-only", and the file inherits the folder's ACL.
      // docs/BACKUPS.md says how to restrict the backup folder with icacls. Nothing more can be asserted here.
      expect(fs.statSync(file).isFile()).toBe(true);
    } else {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it('validates BACKUP_ENCRYPTION_KEY, and requires it for backups in production only', () => {
    expect(backupKeyProblem('')).toMatch(/required/);
    expect(backupKeyProblem('short')).toMatch(/exactly 32 bytes/);
    expect(backupKeyProblem(K1.toString('base64'))).toBeNull();
    expect(backupKeyProblem(K1.toString('hex'))).toBeNull();
    expect(() => resolveBackupKey({}, true)).toThrow(/required for backups in production/);
    expect(resolveBackupKey({}, false)).toMatchObject({ key: null, warning: expect.stringMatching(/NOT encrypted/) });
    expect(resolveBackupKey({ BACKUP_ENCRYPTION_KEY: K1.toString('base64') }, true).key!.equals(K1)).toBe(true);
    const field = crypto.randomBytes(32).toString('base64');
    expect(productionConfigErrors({ FIELD_ENCRYPTION_KEY: field, BACKUP_ENCRYPTION_KEY: 'nope' }).some((e) => e.startsWith('BACKUP_ENCRYPTION_KEY must be exactly'))).toBe(true);
    expect(productionConfigErrors({ FIELD_ENCRYPTION_KEY: field, BACKUP_ENCRYPTION_KEY: field }).some((e) => e.includes('different from FIELD_ENCRYPTION_KEY'))).toBe(true);
    expect(productionConfigErrors({ FIELD_ENCRYPTION_KEY: field, BACKUP_ENCRYPTION_KEY: K1.toString('base64') }).some((e) => e.includes('BACKUP_ENCRYPTION_KEY'))).toBe(false);
  });

  it('off-site uploads ask for server-side encryption (AES256 by default)', () => {
    expect(offsitePutOptions({})).toEqual({ ServerSideEncryption: 'AES256' });
    expect(offsitePutOptions({ BACKUP_S3_SSE: 'aws:kms', BACKUP_S3_SSE_KMS_KEY_ID: 'arn:k' })).toEqual({ ServerSideEncryption: 'aws:kms', SSEKMSKeyId: 'arn:k' });
    expect(offsitePutOptions({ BACKUP_S3_SSE: 'none' })).toEqual({});
    expect(() => offsitePutOptions({ BACKUP_S3_SSE: 'rot13' })).toThrow(/BACKUP_S3_SSE/);
  });

  it('encrypted dumps are listed, checked and monitored like plain ones', async () => {
    const { file } = await encrypted();
    const at = new Date().toISOString();
    writeManifest(file, { version: 1, kind: 'dump', status: 'READABLE', createdAt: at, finishedAt: at, files: [{ path: path.basename(file), size: fs.statSync(file).size, sha256: await sha256(file) }] });
    expect((await listBackups(dir, true))[0]).toMatchObject({ name: path.basename(file), status: 'OK' });
  });
});

describe('opening a backup for a restore', () => {
  it('decrypts after checking the manifest, and refuses a missing key, an altered file and a wrong key', async () => {
    const { file, rec, data } = await encrypted();
    const manifest = { version: 1 as const, kind: 'dump' as const, status: 'READABLE' as const, createdAt: 'x', finishedAt: 'x', files: [{ path: path.basename(file), size: fs.statSync(file).size, sha256: await sha256(file) }], encryption: rec };
    const o = await openBackup(file, K1, { manifest });
    expect(fs.readFileSync(o.dumpPath).equals(data)).toBe(true);
    expect(o.warnings).toEqual([]);
    o.cleanup();
    expect(fs.existsSync(o.dumpPath)).toBe(false);
    await expect(openBackup(file, null, { manifest })).rejects.toThrow(/set BACKUP_ENCRYPTION_KEY/);
    await expect(openBackup(file, K2, { manifest })).rejects.toThrow(/Wrong BACKUP_ENCRYPTION_KEY/);
    fs.appendFileSync(file, 'x');
    await expect(openBackup(file, K1, { manifest })).rejects.toThrow(/does not match the SHA-256 in its manifest/);
  });

  it('the backup key is checked from the header first, before the whole file is hashed', async () => {
    const { file } = await encrypted();
    const stale = { version: 1 as const, kind: 'dump' as const, status: 'READABLE' as const, createdAt: 'x', finishedAt: 'x', files: [{ path: path.basename(file), size: 1, sha256: '0'.repeat(64) }] };
    await expect(openBackup(file, K2, { manifest: stale })).rejects.toThrow(/Wrong BACKUP_ENCRYPTION_KEY/);
    await expect(openBackup(file, null, { manifest: stale })).rejects.toThrow(/set BACKUP_ENCRYPTION_KEY/);
    await expect(openBackup(file, K1, { manifest: stale })).rejects.toThrow(/SHA-256 in its manifest/);
  });

  it('a legacy plain dump is still restorable, with a warning', async () => {
    const file = path.join(dir, 'geoattend-old.dump');
    fs.writeFileSync(file, payload(100));
    const o = await openBackup(file, null, { manifest: null });
    expect(o).toMatchObject({ encrypted: false, dumpPath: file });
    expect(o.warnings.join(' ')).toMatch(/NOT encrypted/);
  });

  it('streams pg_dump output into the envelope and reports a failing pg_dump', async () => {
    const node = process.execPath;
    const file = path.join(dir, 'x.dump.enc');
    const rec = await dumpToFile({ pgDump: node, args: ['-e', `process.stdout.write('PGDMP' + 'z'.repeat(200000))`], env: process.env, file, key: K1 });
    expect(rec!.plainSize).toBe(200005);
    await expect(dumpToFile({ pgDump: node, args: ['-e', `process.stderr.write('boom'); process.exit(3)`], env: process.env, file: path.join(dir, 'y.dump.enc'), key: K1 })).rejects.toThrow(/code 3: boom/);
  });
});

// ── The real scripts, end to end, when pg_dump/pg_restore are available ──
const PG_BIN = process.env.PG_BIN ?? '';
const haveTools = !!PG_BIN && fs.existsSync(path.join(PG_BIN, exe('pg_dump'))) && fs.existsSync(path.join(PG_BIN, exe('pg_restore')));
const source = `geoattend_test_bksrc_${crypto.randomBytes(3).toString('hex')}`;
const made: string[] = [source];
let sourceUrl = '';

describe.skipIf(!haveTools)('db:backup and db:restore scripts (PG_BIN)', () => {
  let bdir: string;
  beforeAll(async () => {
    sourceUrl = await ensureDatabase(source);
    const c = new pg.Client({ connectionString: sourceUrl });
    await c.connect();
    await c.query(`CREATE TABLE people (id int PRIMARY KEY, pan text)`);
    await c.query(`INSERT INTO people SELECT g, $1 || g FROM generate_series(1, 500) g`, [SECRET]);
    await c.end();
    bdir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-bk-scripts-'));
  });
  afterAll(async () => {
    for (const d of made) await dropDatabase(d);
    fs.rmSync(bdir, { recursive: true, force: true });
  });

  const script = (name: string, args: string[], env: Record<string, string>) =>
    promisify(execFile)(process.execPath, ['--import', 'tsx', `scripts/${name}`, ...args], {
      cwd: API_ROOT,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, PG_BIN, BACKUP_DIR: bdir, DATABASE_URL: sourceUrl, GEOATTEND_ENV_FILE: path.join(bdir, 'none.env'), LOG_LEVEL: 'silent', ...env },
    }).then(
      (r) => ({ code: 0, out: r.stdout + r.stderr }),
      (e: any) => ({ code: e.code as number, out: String(e.stdout) + String(e.stderr) }),
    );
  const newest = (suffix: string) => fs.readdirSync(bdir).filter((f) => f.endsWith(suffix)).sort().pop()!;
  const count = async (db: string) => {
    const c = new pg.Client({ connectionString: sourceUrl.replace(`/${source}`, `/${db}`) });
    await c.connect();
    try {
      return Number((await c.query(`SELECT count(*) FROM people WHERE pan LIKE $1`, [`${SECRET}%`])).rows[0].count);
    } finally {
      await c.end();
    }
  };
  const exists = async (db: string) => {
    const c = new pg.Client({ connectionString: sourceUrl });
    await c.connect();
    try {
      return (await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [db])).rowCount === 1;
    } finally {
      await c.end();
    }
  };

  it('db:backup writes an encrypted, owner-only file; db:restore decrypts it into a new database', async () => {
    const r = await script('backup.ts', [], { BACKUP_ENCRYPTION_KEY: K1.toString('base64') });
    expect(r.code, r.out).toBe(0);
    const file = path.join(bdir, newest('.dump.enc'));
    expect(backupFileKind(file)).toBe('encrypted');
    expect(fs.readFileSync(file).includes(Buffer.from(SECRET))).toBe(false);
    const manifest = JSON.parse(fs.readFileSync(`${file}.manifest.json`, 'utf8'));
    expect(manifest).toMatchObject({ status: 'READABLE', encryption: { algorithm: 'AES-256-GCM', keyId: keyFingerprint(K1, 'backup') }, files: [{ sha256: await sha256(file) }] });
    expect(JSON.stringify(manifest)).not.toContain(K1.toString('base64'));
    const target = `geoattend_test_bkdst_${crypto.randomBytes(3).toString('hex')}`;
    made.push(target);
    const rr = await script('restore.ts', [file, target], { BACKUP_ENCRYPTION_KEY: K1.toString('base64') });
    expect(rr.code, rr.out).toBe(0);
    expect(await count(target)).toBe(500);
  }, 120_000);

  it('a wrong key creates nothing', async () => {
    const file = path.join(bdir, newest('.dump.enc'));
    const target = `geoattend_test_bkwrong_${crypto.randomBytes(3).toString('hex')}`;
    made.push(target);
    const r = await script('restore.ts', [file, target], { BACKUP_ENCRYPTION_KEY: K2.toString('base64') });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Wrong BACKUP_ENCRYPTION_KEY/);
    expect(r.out).not.toContain(K2.toString('base64'));
    expect(await exists(target)).toBe(false);
  }, 120_000);

  it('production refuses an unencrypted backup; elsewhere a plain one is made, and old plain dumps still restore', async () => {
    const p = await script('backup.ts', [], { NODE_ENV: 'production', BACKUP_ENCRYPTION_KEY: '', FIELD_ENCRYPTION_KEY_ID: keyFingerprint(K2, 'field') });
    expect(p.code).toBe(1);
    expect(p.out).toMatch(/BACKUP_ENCRYPTION_KEY is required/);
    const r = await script('backup.ts', [], { BACKUP_ENCRYPTION_KEY: '' });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/NOT encrypted/);
    const file = path.join(bdir, newest('.dump'));
    expect(backupFileKind(file)).toBe('plain-dump');
    const target = `geoattend_test_bklegacy_${crypto.randomBytes(3).toString('hex')}`;
    made.push(target);
    const rr = await script('restore.ts', [file, target], { BACKUP_ENCRYPTION_KEY: '' });
    expect(rr.code, rr.out).toBe(0);
    expect(rr.out).toMatch(/NOT encrypted/);
    expect(await count(target)).toBe(500);
  }, 120_000);
});
