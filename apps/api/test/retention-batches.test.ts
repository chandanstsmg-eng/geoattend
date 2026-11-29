/**
 * Retention deletes in batches (database audit: one DELETE per table; a backlog of millions of location rows exceeded
 * the 30 s statement limit, so the job failed every run and never caught up).
 */
import { DateTime } from 'luxon';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { one, q } from '../src/db/pool.js';
import { DEFAULT_ORG_ID } from '../src/lib/tenancy.js';
import { retentionLimits, runRetention } from '../src/modules/jobs/retention.js';
import { createEmployee, createTestDatabase, seedBase } from './helpers.js';

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
const limits = { ...retentionLimits };
beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
});
afterAll(() => db.drop());
afterEach(() => Object.assign(retentionLimits, limits));

async function oldHistory(rows: number, opts: { ended?: boolean } = {}) {
  const emp = await createEmployee({ workplaceId: base.workplaceId });
  const date = DateTime.utc().minus({ days: 400 }).toISODate()!;
  const s = await one(
    `INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state, started_at, ended_at, authorization_status)
     VALUES ($1,$2,$3,$4,$5,$6,'SHIFT_COMPLETED',$5,$7,'ENDED') RETURNING id`,
    [emp.id, base.shiftId, base.workplaceId, date, `${date}T09:00:00Z`, `${date}T17:00:00Z`, opts.ended === false ? null : `${date}T17:00:00Z`],
  );
  await q(
    `INSERT INTO location_updates (session_id, employee_id, client_event_id, latitude, longitude, accuracy_m, source, client_time, received_at, distance_m, classification, validation_status, workplace_config_version)
     SELECT $1, $2, gen_random_uuid(), 1, 1, 5, 'FOREGROUND', now(), now() - interval '400 days' + g * interval '1 second', 0, 'INSIDE', 'EVALUATED', 1 FROM generate_series(1, $3) g`,
    [s.id, emp.id, rows],
  );
  return { sessionId: s.id as string, employeeId: emp.id };
}
const left = async (sessionId: string) => Number((await one(`SELECT count(*) FROM location_updates WHERE session_id = $1`, [sessionId])).count);

describe('retention in batches', () => {
  it('deletes a backlog larger than one batch completely, in several short statements', async () => {
    const h = await oldHistory(2_345);
    retentionLimits.batchSize = 500;
    const r = await runRetention(null, DEFAULT_ORG_ID);
    expect(r!.locationUpdatesDeleted).toBe(2_345);
    expect(r).not.toHaveProperty('unfinished');
    expect(await left(h.sessionId)).toBe(0);
  });

  it('stops when the time budget is spent and finishes on the next runs, saying so in the summary', async () => {
    const h = await oldHistory(1_000);
    Object.assign(retentionLimits, { batchSize: 300, budgetMs: 0 });
    const first = await runRetention(null, DEFAULT_ORG_ID);
    expect(first!.locationUpdatesDeleted).toBe(300); // one batch, then the budget is gone
    expect((first as any).unfinished).toContain('location_updates');
    expect(await left(h.sessionId)).toBe(700);
    const run = await one(`SELECT after_data FROM audit_logs WHERE action = 'retention.run' AND org_id = $1 ORDER BY created_at DESC LIMIT 1`, [DEFAULT_ORG_ID]);
    expect(run.after_data.unfinished).toContain('location_updates');
    for (let i = 0; i < 3; i++) await runRetention(null, DEFAULT_ORG_ID);
    expect(await left(h.sessionId)).toBe(0);
    const last = await runRetention(null, DEFAULT_ORG_ID);
    expect(last!.locationUpdatesDeleted).toBe(0);
    expect(last).not.toHaveProperty('unfinished');
  });

  it("never touches a live session's trail, however old", async () => {
    const live = await oldHistory(50, { ended: false });
    retentionLimits.batchSize = 7;
    await runRetention(null, DEFAULT_ORG_ID);
    expect(await left(live.sessionId)).toBe(50);
  });

  it('each batch is its own statement: a batch size of 1 still clears everything', async () => {
    const h = await oldHistory(40);
    retentionLimits.batchSize = 1;
    const r = await runRetention(null, DEFAULT_ORG_ID);
    expect(r!.locationUpdatesDeleted).toBe(40);
    expect(await left(h.sessionId)).toBe(0);
  });
});
