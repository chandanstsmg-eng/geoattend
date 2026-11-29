/**
 * A source database with an extension the verify login may not create (pg_stat_statements, preinstalled by managed
 * hosts such as Neon) failed every restore check. Monitoring extensions are now left out with a note.
 */
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_ROOT, config } from '../src/config.js';
import { dropDatabase, ensureDatabase } from '../src/db/postgres.js';
import { withDatabase } from '../src/db/restore-target.js';
import { filterRestoreList, skippableExtensions } from '../src/lib/restore-extensions.js';

const TOC = `;
; Selected TOC Entries:
;
3; 3079 16429 EXTENSION - pg_buffercache
5037; 0 0 COMMENT - EXTENSION pg_buffercache
2; 3079 16385 EXTENSION - pg_stat_statements
5038; 0 0 COMMENT - EXTENSION pg_stat_statements
4; 3079 16500 EXTENSION - postgis
5039; 0 0 COMMENT - EXTENSION postgis
225; 1259 16446 TABLE public q postgres
5030; 0 16446 TABLE DATA public q postgres`;

describe('which extensions a restore leaves out', () => {
  it('drops monitoring extensions and their comments, keeps PostGIS and every application object', () => {
    const { list, skipped } = filterRestoreList(TOC, skippableExtensions({}));
    expect(skipped).toEqual(['pg_buffercache', 'pg_stat_statements']);
    expect(list).not.toMatch(/pg_stat_statements|pg_buffercache/);
    expect(list).toMatch(/EXTENSION - postgis/);
    expect(list).toMatch(/COMMENT - EXTENSION postgis/);
    expect(list).toMatch(/TABLE DATA public q/);
  });

  it('RESTORE_SKIP_EXTENSIONS adds names; nothing else is skipped', () => {
    expect(filterRestoreList(TOC, skippableExtensions({ RESTORE_SKIP_EXTENSIONS: 'postgis, bad name;' })).skipped).toEqual(['pg_buffercache', 'pg_stat_statements', 'postgis']);
    expect(filterRestoreList('225; 1259 16446 TABLE public pg_stat_statements_copy x', skippableExtensions({})).skipped).toEqual([]);
  });
});

const exe = (n: string) => (os.platform() === 'win32' ? `${n}.exe` : n);
const PG_BIN = process.env.PG_BIN ?? '';
const haveTools = !!PG_BIN && fs.existsSync(path.join(PG_BIN, exe('pg_dump'))) && fs.existsSync(path.join(PG_BIN, exe('pg_restore')));

describe.skipIf(!haveTools)('restore check of a source with pg_stat_statements (scripts, PG_BIN)', () => {
  const src = `geoattend_test_extsrc_${crypto.randomBytes(3).toString('hex')}`;
  let url = '';
  let bdir = '';
  beforeAll(async () => {
    url = await ensureDatabase(src);
    // Created by the server's superuser, as a managed host does; the test owner (the verify login) may not create it.
    const su = new pg.Client({ connectionString: `postgresql://geoattend:${encodeURIComponent(config.pgPassword)}@localhost:${config.pgPort}/${src}` });
    await su.connect();
    await su.query('CREATE EXTENSION pg_stat_statements');
    await su.end();
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    await c.query(`CREATE TABLE t (id int)`);
    await c.query(`INSERT INTO t SELECT generate_series(1, 50)`);
    await c.end();
    bdir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-bk-ext-'));
  });
  afterAll(async () => {
    await dropDatabase(src);
    fs.rmSync(bdir, { recursive: true, force: true });
  });

  it('is RESTORE_PROVEN with a note instead of failing on permission denied', async () => {
    const r = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/backup-production.ts'], {
      cwd: API_ROOT,
      windowsHide: true,
      env: { ...process.env, PG_BIN, BACKUP_DIR: bdir, DATABASE_URL: url, GEOATTEND_ENV_FILE: path.join(bdir, 'none.env'), LOG_LEVEL: 'silent', BACKUP_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'), BACKUP_VERIFY_DATABASE_URL: withDatabase(url, 'postgres'), BACKUP_S3_BUCKET: '' },
    }).then(
      (x) => ({ code: 0, out: x.stdout + x.stderr }),
      (e: any) => ({ code: e.code as number, out: String(e.stdout) + String(e.stderr) }),
    );
    expect(r.out).not.toMatch(/permission denied to create extension/);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/extension pg_stat_statements is not restored/);
    expect(r.out).toMatch(/RESTORE_PROVEN/);
  }, 180_000);
});
