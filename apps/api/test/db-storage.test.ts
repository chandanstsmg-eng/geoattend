/**
 * Photo storage in the database (STORAGE_DRIVER=db, migration 040), as used on Vercel where the disk is temporary.
 * Same signed-token endpoints as the local driver; the bytes live in stored_objects.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { config } from '../src/config.js';
import { getPool } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { checkStorage, createDownloadUrl, deleteObject, inspectObject, readObject, signToken, writeLocalObject } from '../src/lib/storage.js';
import { createTestDatabase, fakeJpeg, seedBase } from './helpers.js';

describe('database photo storage', () => {
  let app: Express;
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  const saved = config.storage.driver;

  beforeAll(async () => {
    config.storage.driver = 'db';
    db = await createTestDatabase();
    await seedBase();
    app = createApp();
  });
  afterAll(async () => {
    config.storage.driver = saved;
    await db.drop();
  });

  const count = async (key: string) => Number((await getPool().query('SELECT count(*) FROM stored_objects WHERE key = $1', [key])).rows[0].count);

  it('writes once, reads back, inspects and deletes, all in the table', async () => {
    await checkStorage();
    const key = 'attendance/2026/11/test/one.jpg';
    const bytes = fakeJpeg();
    await writeLocalObject(key, bytes);
    expect(await count(key)).toBe(1);
    await expect(writeLocalObject(key, fakeJpeg())).rejects.toMatchObject({ code: 'EEXIST' });
    expect(Buffer.compare(await readObject(key), bytes)).toBe(0);
    expect(await inspectObject(key)).toMatchObject({ sizeBytes: bytes.length, type: 'image/jpeg' });
    await deleteObject(key);
    expect(await count(key)).toBe(0);
    expect(await inspectObject(key)).toBeNull();
    await expect(readObject(key)).rejects.toMatchObject({ status: 404 });
  });

  it('serves a stored photo through the signed download link, and refuses a bad token', async () => {
    const key = 'attendance/2026/11/test/two.jpg';
    const bytes = fakeJpeg();
    await writeLocalObject(key, bytes);
    const url = await createDownloadUrl(key);
    expect(url.startsWith('/api/v1/storage/object?token=')).toBe(true);
    const ok = await request(app).get(url).buffer(true).expect(200);
    expect(ok.headers['content-type']).toBe('image/jpeg');
    expect(Buffer.compare(ok.body, bytes)).toBe(0);
    await request(app).get('/api/v1/storage/object?token=nope.nope').expect(403);
    const missing = signToken({ op: 'get', key: 'attendance/2026/11/test/none.jpg', exp: Math.floor(Date.now() / 1000) + 60 });
    await request(app).get(`/api/v1/storage/object?token=${missing}`).expect(404);
  });

  it('refuses anything that is not a JPEG or PNG', async () => {
    await expect(writeLocalObject('attendance/2026/11/test/bad.jpg', Buffer.from('not an image'))).rejects.toMatchObject({ status: 415 });
  });

  it('the restricted company login cannot read the table', async () => {
    const grants = await getPool().query(`SELECT has_table_privilege('geoattend_tenant', 'stored_objects', 'SELECT') AS can`);
    expect(grants.rows[0].can).toBe(false);
  });
});

describe('scheduled jobs endpoint', () => {
  let app: Express;
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  const saved = config.jobs.cronSecret;
  beforeAll(async () => {
    db = await createTestDatabase();
    await seedBase();
  });
  afterAll(async () => {
    config.jobs.cronSecret = saved;
    await db.drop();
  });

  it('does not exist without CRON_SECRET, refuses a wrong secret, and runs the jobs with the right one', async () => {
    config.jobs.cronSecret = '';
    app = createApp();
    await request(app).get('/health/sweep').expect(404);
    config.jobs.cronSecret = 'x'.repeat(40);
    // Configured: 401 (what Vercel's cron log reports) without the secret, with a wrong one, a shorter or longer one,
    // or the right value without the Bearer prefix.
    await request(app).get('/health/sweep').expect(401);
    await request(app).get('/health/sweep').set('Authorization', `Bearer ${'y'.repeat(40)}`).expect(401);
    await request(app).get('/health/sweep').set('Authorization', `Bearer ${'x'.repeat(39)}`).expect(401);
    await request(app).get('/health/sweep').set('Authorization', `Bearer ${'x'.repeat(41)}`).expect(401);
    await request(app).get('/health/sweep').set('Authorization', 'x'.repeat(40)).expect(401);
    const r = await request(app).get('/health/sweep').set('Authorization', `Bearer ${'x'.repeat(40)}`).expect(200);
    expect(r.body.ok).toBe(true);
    const runs = await getPool().query(`SELECT count(*) FROM job_runs`);
    expect(Number(runs.rows[0].count)).toBeGreaterThan(0);
  });
});
