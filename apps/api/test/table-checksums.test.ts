/**
 * Restore proof by content, not only by row counts (audit: equal counts with different content passed).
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
import { withDatabase } from '../src/db/restore-target.js';
import { compareFingerprints, tableFingerprints } from '../src/lib/table-checksums.js';

const tag = crypto.randomBytes(3).toString('hex');
const A = `geoattend_test_csa_${tag}`;
const B = `geoattend_test_csb_${tag}`;
const made = [A, B];
let urlA = '';
let urlB = '';
afterAll(async () => {
  for (const d of made) await dropDatabase(d);
});

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
const schema = `CREATE TABLE t (id int, at timestamptz, v double precision, b bytea, j jsonb)`;

describe('table content checksums', () => {
  beforeAll(async () => {
    urlA = await ensureDatabase(A);
    urlB = await ensureDatabase(B);
    for (const [url, order] of [[urlA, 'ASC'], [urlB, 'DESC']] as const) {
      await withClient(url, async (c) => {
        await c.query(schema);
        await c.query(`INSERT INTO t SELECT g, '2026-11-29 10:00+05:30'::timestamptz + g * interval '1 min', g / 3.0, sha256(g::text::bytea), jsonb_build_object('g', g) FROM generate_series(1, 2000) g ORDER BY g ${order}`);
      });
    }
  });

  it('equal data in a different physical order, read under different session time zones, is equal', async () => {
    const a = await withClient(urlA, async (c) => (await c.query(`SET TimeZone = 'Asia/Kolkata'`), tableFingerprints(c)));
    const b = await withClient(urlB, async (c) => (await c.query(`SET TimeZone = 'America/New_York'`), tableFingerprints(c)));
    expect(a['public.t']!.rows).toBe(2000);
    expect(compareFingerprints(a, b)).toEqual({ matching: 1, different: [] });
  });

  it('one changed value with the same row count is found (a count-only check passes it)', async () => {
    await withClient(urlB, (c) => c.query(`UPDATE t SET v = v + 1e-9 WHERE id = 1234`));
    const a = await withClient(urlA, tableFingerprints);
    const b = await withClient(urlB, tableFingerprints);
    expect(a['public.t']!.rows).toBe(b['public.t']!.rows);
    expect(compareFingerprints(a, b).different).toEqual(['public.t: same 2000 rows, different content']);
    await withClient(urlB, (c) => c.query(`UPDATE t SET v = 1234 / 3.0 WHERE id = 1234`));
    expect(compareFingerprints(a, await withClient(urlB, tableFingerprints)).different).toEqual([]);
  });

  it('swapping a row for a duplicate of another is found, and so are missing tables', async () => {
    await withClient(urlB, (c) => c.query(`DELETE FROM t WHERE id = 7; INSERT INTO t SELECT * FROM t WHERE id = 8`));
    const a = await withClient(urlA, tableFingerprints);
    const b = await withClient(urlB, tableFingerprints);
    expect(compareFingerprints(a, b).different).toEqual(['public.t: same 2000 rows, different content']);
    expect(compareFingerprints({ ...a, 'public.gone': { rows: 1, sum: '1:1' } }, b).different).toContain('public.gone: missing from the restored copy');
  });
});

// ── The production job and db:restore check content (needs PG_BIN) ──
const exe = (n: string) => (os.platform() === 'win32' ? `${n}.exe` : n);
const PG_BIN = process.env.PG_BIN ?? '';
const haveTools = !!PG_BIN && fs.existsSync(path.join(PG_BIN, exe('pg_dump'))) && fs.existsSync(path.join(PG_BIN, exe('pg_restore')));

describe.skipIf(!haveTools)('restore verification by content (scripts, PG_BIN)', () => {
  const src = `geoattend_test_cssrc_${tag}`;
  let url = '';
  let bdir = '';
  beforeAll(async () => {
    made.push(src);
    url = await ensureDatabase(src);
    await withClient(url, async (c) => {
      await c.query(schema);
      await c.query(`INSERT INTO t SELECT g, now(), g * 1.5, NULL, '{}' FROM generate_series(1, 300) g`);
    });
    bdir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-bk-cs-'));
  });
  afterAll(() => fs.rmSync(bdir, { recursive: true, force: true }));
  const script = (name: string, args: string[], env: Record<string, string> = {}) =>
    promisify(execFile)(process.execPath, ['--import', 'tsx', `scripts/${name}`, ...args], {
      cwd: API_ROOT,
      windowsHide: true,
      env: { ...process.env, PG_BIN, BACKUP_DIR: bdir, DATABASE_URL: url, GEOATTEND_ENV_FILE: path.join(bdir, 'none.env'), LOG_LEVEL: 'silent', BACKUP_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'), ...env },
    }).then(
      (r) => ({ code: 0, out: r.stdout + r.stderr }),
      (e: any) => ({ code: e.code as number, out: String(e.stdout) + String(e.stderr) }),
    );

  it('db:backup:production records every table checksum and proves the restore by content', async () => {
    const key = crypto.randomBytes(32).toString('base64');
    const r = await script('backup-production.ts', [], { BACKUP_ENCRYPTION_KEY: key, BACKUP_VERIFY_DATABASE_URL: withDatabase(url, 'postgres'), BACKUP_S3_BUCKET: '' });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/RESTORE_PROVEN, 1 tables restored with identical counts and content checksums/);
    const file = path.join(bdir, fs.readdirSync(bdir).find((f) => f.endsWith('.dump.enc'))!);
    const manifestFile = `${file}.manifest.json`;
    const m = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    expect(m.tables['public.t']).toMatchObject({ rows: 300, sum: expect.stringMatching(/^-?\d+:-?\d+$/) });

    // db:restore checks the restored database against those checksums: equal passes...
    const ok = await script('restore.ts', [file, `geoattend_test_csok_${tag}`], { BACKUP_ENCRYPTION_KEY: key });
    made.push(`geoattend_test_csok_${tag}`);
    expect(ok.code, ok.out).toBe(0);
    expect(ok.out).toMatch(/Content check: 1 tables, every count and content checksum equal/);
    // ...and a difference (here: the recorded checksum altered, same count) fails with exit 3.
    m.tables['public.t'].sum = '1:1';
    fs.chmodSync(manifestFile, 0o600);
    fs.writeFileSync(manifestFile, JSON.stringify(m));
    const bad = await script('restore.ts', [file, `geoattend_test_csbad_${tag}`], { BACKUP_ENCRYPTION_KEY: key });
    made.push(`geoattend_test_csbad_${tag}`);
    expect(bad.code, bad.out).toBe(3);
    expect(bad.out).toMatch(/public\.t: same 300 rows, different content/);
  }, 180_000);
});
