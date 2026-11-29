/**
 * FIELD_ENCRYPTION_KEY and backups (audit: the key was in no backup; a restore without it leaves every bank account
 * number unreadable). The key is never put in a backup: its fingerprint is, and a restore checks it.
 */
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_ROOT } from '../src/config.js';
import { dropDatabase, ensureDatabase } from '../src/db/postgres.js';
import { keyFingerprint, readHeader } from '../src/lib/backup-crypto.js';
import { backupFieldKeyId, checkFieldKey, configuredFieldKeyId } from '../src/lib/backup-keys.js';
import { bankAccountContext, fieldKeyId } from '../src/lib/field-crypto.js';

const F1 = crypto.randomBytes(32);
const F2 = crypto.randomBytes(32);
const B = crypto.randomBytes(32);
const fp = (k: Buffer) => keyFingerprint(k, 'field');

describe('key fingerprints', () => {
  it('identify a key without revealing it, and differ by purpose', () => {
    expect(fp(F1)).toMatch(/^hmac-sha256:[0-9a-f]{32}$/);
    expect(fp(F1)).toBe(fp(Buffer.from(F1)));
    expect(fp(F1)).not.toBe(fp(F2));
    expect(keyFingerprint(F1, 'backup')).not.toBe(fp(F1));
    expect(fp(F1)).not.toContain(F1.toString('hex').slice(0, 16));
  });

  it('a backup records the fingerprint from the key, or from FIELD_ENCRYPTION_KEY_ID; production requires one', () => {
    expect(backupFieldKeyId({ FIELD_ENCRYPTION_KEY: F1.toString('base64') }, true)).toBe(fp(F1));
    expect(backupFieldKeyId({ FIELD_ENCRYPTION_KEY_ID: fp(F2) }, true)).toBe(fp(F2));
    expect(() => backupFieldKeyId({ FIELD_ENCRYPTION_KEY_ID: 'abc' }, true)).toThrow(/keys:fingerprint/);
    expect(() => backupFieldKeyId({ FIELD_ENCRYPTION_KEY: 'short' }, true)).toThrow(/not 32 bytes/);
    expect(() => backupFieldKeyId({}, true)).toThrow(/FIELD_ENCRYPTION_KEY_ID/);
    expect(backupFieldKeyId({}, false)).toBe(fieldKeyId()); // development: the JWT_SECRET-derived key
    expect(configuredFieldKeyId({}, true)).toBeNull();
    expect(configuredFieldKeyId({ FIELD_ENCRYPTION_KEY: F1.toString('hex') }, true)).toBe(fp(F1));
  });

  it('a restore goes ahead only with the matching key', () => {
    const base = { production: true, allowMismatch: false };
    expect(checkFieldKey({ ...base, recorded: fp(F1), configured: fp(F1) }).action).toBe('ok');
    const wrong = checkFieldKey({ ...base, recorded: fp(F1), configured: fp(F2) });
    expect(wrong).toMatchObject({ action: 'refuse', message: expect.stringMatching(/Wrong FIELD_ENCRYPTION_KEY/) });
    expect(checkFieldKey({ ...base, allowMismatch: true, recorded: fp(F1), configured: fp(F2) }).action).toBe('warn');
    expect(checkFieldKey({ ...base, recorded: fp(F1), configured: null }).action).toBe('refuse');
    expect(checkFieldKey({ ...base, production: false, recorded: fp(F1), configured: null }).action).toBe('warn');
    expect(checkFieldKey({ ...base, recorded: null, configured: fp(F1) })).toMatchObject({ action: 'warn', message: expect.stringMatching(/does not record/) });
  });
});

// ── End to end with the real scripts (needs PG_BIN with pg_dump/pg_restore) ──
const exe = (n: string) => (os.platform() === 'win32' ? `${n}.exe` : n);
const PG_BIN = process.env.PG_BIN ?? '';
const haveTools = !!PG_BIN && fs.existsSync(path.join(PG_BIN, exe('pg_dump'))) && fs.existsSync(path.join(PG_BIN, exe('pg_restore')));
const source = `geoattend_test_fksrc_${crypto.randomBytes(3).toString('hex')}`;
const made: string[] = [source];

/** An account number encrypted exactly as lib/field-crypto.ts does, with key `k`. */
function box(plain: string, employeeId: string, k: Buffer) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  c.setAAD(Buffer.from(bankAccountContext(employeeId)));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return ['v1', ...[iv, c.getAuthTag(), body].map((b) => b.toString('base64url'))].join('.');
}

describe.skipIf(!haveTools)('restore refuses the wrong FIELD_ENCRYPTION_KEY (scripts, PG_BIN)', () => {
  let url = '';
  let bdir = '';
  let file = '';
  beforeAll(async () => {
    url = await ensureDatabase(source);
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    await c.query(`CREATE TABLE employee_pay_identity (employee_id uuid PRIMARY KEY, bank_account_enc text)`);
    const id = crypto.randomUUID();
    await c.query(`INSERT INTO employee_pay_identity VALUES ($1, $2)`, [id, box('123456789012', id, F1)]);
    await c.end();
    bdir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-bk-keys-'));
  });
  afterAll(async () => {
    for (const d of made) await dropDatabase(d);
    fs.rmSync(bdir, { recursive: true, force: true });
  });
  const script = (name: string, args: string[], env: Record<string, string>) =>
    promisify(execFile)(process.execPath, ['--import', 'tsx', `scripts/${name}`, ...args], {
      cwd: API_ROOT,
      windowsHide: true,
      env: { ...process.env, PG_BIN, BACKUP_DIR: bdir, DATABASE_URL: url, GEOATTEND_ENV_FILE: path.join(bdir, 'none.env'), LOG_LEVEL: 'silent', BACKUP_ENCRYPTION_KEY: B.toString('base64'), ...env },
    }).then(
      (r) => ({ code: 0, out: r.stdout + r.stderr }),
      (e: any) => ({ code: e.code as number, out: String(e.stdout) + String(e.stderr) }),
    );
  const exists = async (db: string) => {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    try {
      return (await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [db])).rowCount === 1;
    } finally {
      await c.end();
    }
  };
  const target = (t: string) => {
    const n = `geoattend_test_fk${t}_${crypto.randomBytes(3).toString('hex')}`;
    made.push(n);
    return n;
  };

  it('the backup records the fingerprint in its manifest and its encrypted header, never the key', async () => {
    const r = await script('backup.ts', [], { FIELD_ENCRYPTION_KEY: F1.toString('base64') });
    expect(r.code, r.out).toBe(0);
    file = path.join(bdir, fs.readdirSync(bdir).find((f) => f.endsWith('.dump.enc'))!);
    const manifest = fs.readFileSync(`${file}.manifest.json`, 'utf8');
    expect(JSON.parse(manifest).fieldKeyId).toBe(fp(F1));
    expect(readHeader(file).header.fieldKeyId).toBe(fp(F1));
    for (const k of [F1, B]) for (const enc of ['base64', 'hex'] as const) expect(manifest + fs.readFileSync(file, 'latin1')).not.toContain(k.toString(enc));
  }, 120_000);

  it('a different key is refused before anything is created', async () => {
    const t = target('wrong');
    const r = await script('restore.ts', [file, t], { FIELD_ENCRYPTION_KEY: F2.toString('base64') });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Wrong FIELD_ENCRYPTION_KEY/);
    expect(r.out).not.toContain(F2.toString('base64'));
    expect(await exists(t)).toBe(false);
  }, 120_000);

  it('forced through, the account check after the restore still fails loudly (exit 2)', async () => {
    const r = await script('restore.ts', [file, target('forced')], { FIELD_ENCRYPTION_KEY: F2.toString('base64'), RESTORE_ALLOW_FIELD_KEY_MISMATCH: 'true' });
    expect(r.code, r.out).toBe(2);
    expect(r.out).toMatch(/does NOT open the restored bank account numbers/);
  }, 120_000);

  it('the right key restores and opens an account number', async () => {
    const r = await script('restore.ts', [file, target('right')], { FIELD_ENCRYPTION_KEY: F1.toString('base64') });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/FIELD_ENCRYPTION_KEY matches the backup/);
    expect(r.out).toMatch(/one of 1 decrypted/);
  }, 120_000);

  it('a production backup job without the key or its fingerprint is refused', async () => {
    const r = await script('backup.ts', [], { NODE_ENV: 'production', FIELD_ENCRYPTION_KEY: '', FIELD_ENCRYPTION_KEY_ID: '' });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/FIELD_ENCRYPTION_KEY_ID/);
    const ok = await script('backup.ts', [], { NODE_ENV: 'production', FIELD_ENCRYPTION_KEY: '', FIELD_ENCRYPTION_KEY_ID: fp(F1) });
    expect(ok.out).not.toMatch(/FIELD_ENCRYPTION_KEY_ID/);
  }, 120_000);
});
