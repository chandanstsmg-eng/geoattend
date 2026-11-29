/**
 * Data retention. Raw location history is deleted after each company's configured
 * period; attendance records themselves (times, status, evidence summary) are kept for
 * payroll/legal record keeping. Photos are deleted only where photoDeletionAllowed() says so,
 * never while they are in use (see PHOTO_IN_USE), and each deletion has its own audit entry.
 * Each run is summarised in that company's audit log.
 *
 * Deletes go in batches (`retentionLimits.batchSize` rows per statement, each its own short transaction) until a
 * table is done or the run's time budget is spent; the rest waits for the next run. One statement for a backlog of
 * millions of rows exceeded the 30 s statement limit, so the job failed every hour and never caught up (database audit).
 */
import { asSystem, one, q, tx, withOrg } from '../../db/pool.js';
import { eachCompany, eachRecord, throwIfAny } from './runner.js';
import { audit } from '../../lib/audit.js';
import type { AuthUser } from '../../lib/auth.js';
import { deleteObject } from '../../lib/storage.js';
import { getSettings, photoDeletionAllowed } from '../settings/settings.service.js';

/** Rows per DELETE, and the time a run may spend deleting before it leaves the rest for the next run. Tests change them. */
export const retentionLimits = { batchSize: 10_000, budgetMs: 120_000 };

/**
 * Deletes the rows of `table` that `select` (a query returning their ctid) finds, `retentionLimits.batchSize` at a time,
 * until none are left or `deadline` has passed. `select` must take the batch size as its last parameter.
 */
async function deleteInBatches(table: string, select: string, params: unknown[], deadline: number) {
  let deleted = 0;
  for (;;) {
    const [r] = await q<{ n: number }>(
      `WITH d AS (DELETE FROM ${table} WHERE ctid = ANY(ARRAY(${select})) RETURNING 1) SELECT count(*)::int AS n FROM d`,
      [...params, retentionLimits.batchSize],
    );
    deleted += r!.n;
    if (r!.n < retentionLimits.batchSize) return { deleted, complete: true };
    if (Date.now() >= deadline) return { deleted, complete: false };
  }
}

/** Runs retention for one company, or for every company when `orgId` is omitted. */
export async function runRetention(actor: AuthUser | null = null, orgId?: string, now = new Date()) {
  if (orgId) return withOrg(orgId, () => runForOrg(orgId, actor, now));
  let last: Awaited<ReturnType<typeof runForOrg>> | null = null;
  try {
    await eachCompany(async (id) => {
      last = await runForOrg(id, actor, now);
    }, undefined, 'upkeep');
  } finally {
    // Platform-wide housekeeping: expired refresh tokens, and the job records.
    await asSystem(async () => {
      const deadline = Date.now() + retentionLimits.budgetMs;
      const sweep = (table: string, where: string) => deleteInBatches(table, `SELECT ctid FROM ${table} WHERE ${where} LIMIT $2`, [now], deadline);
      await sweep('refresh_tokens', `expires_at < $1::timestamptz - interval '7 days'`);
      await sweep('platform_sessions', `family_expires_at < $1::timestamptz - interval '7 days'`);
      await sweep('platform_login_challenges', `expires_at < $1::timestamptz - interval '1 day'`);
      await sweep('job_failures', `at < $1::timestamptz - interval '30 days'`);
      await sweep('job_runs', `started_at < $1::timestamptz - CASE WHEN status = 'OK' THEN interval '3 days' ELSE interval '30 days' END`);
      await sweep('ops_alerts', `closed_at < $1::timestamptz - interval '90 days'`);
    });
  }
  return last;
}

/**
 * A photo someone still depends on: the face reference, or the evidence for anything not yet decided.
 * Its time being up does not matter until the decision is made. `$p` is the photo id.
 */
const PHOTO_IN_USE = (p: string) => `(
  EXISTS (SELECT 1 FROM employee_faces f WHERE f.photo_id = ${p})
  OR EXISTS (SELECT 1 FROM employee_face_profiles fp WHERE ${p} = ANY(fp.photo_ids))
  OR EXISTS (SELECT 1 FROM attendance_records ar WHERE (ar.photo_id = ${p} OR ar.end_photo_id = ${p})
     AND (ar.verification_status IN ('PENDING_VERIFICATION', 'DISPUTED') OR ar.face_review = 'PENDING'
          OR EXISTS (SELECT 1 FROM review_requests r WHERE r.attendance_id = ar.id AND r.status = 'OPEN')))
  OR EXISTS (SELECT 1 FROM overtime_entries o WHERE (o.start_photo_id = ${p} OR o.end_photo_id = ${p}) AND o.status = 'PENDING'))`;

/**
 * Deletes one photo. The row is locked and checked again first, in case it came into use after the list was
 * made. Its file goes last, inside the transaction: if storage fails nothing changes and the next run tries
 * again, and if the commit fails the next run finds the file already gone, which is not an error.
 */
async function deletePhoto(orgId: string, id: string, now: Date, actor: AuthUser | null) {
  return tx(async (db) => {
    const p = await one(
      `SELECT p.id, p.object_key, p.employee_id, p.status, p.retention_until FROM attendance_photos p
       WHERE p.id = $1 AND p.deleted_at IS NULL AND NOT ${PHOTO_IN_USE('p.id')} FOR UPDATE OF p`,
      [id],
      db,
    );
    if (!p) return false;
    await q(`UPDATE attendance_photos SET status = 'DELETED', deleted_at = $2, deleted_reason = 'retention policy' WHERE id = $1`, [id, now], db);
    await audit({ actor, orgId, action: 'attendance_photo.delete', resourceType: 'attendance_photo', resourceId: id, before: { status: p.status, employeeId: p.employee_id, retentionUntil: p.retention_until }, reason: 'retention policy' }, db);
    await deleteObject(p.object_key);
    return true;
  });
}

async function runForOrg(orgId: string, actor: AuthUser | null, now: Date) {
  const settings = await getSettings(orgId);
  const { retention } = settings;
  const inOrg = `employee_id IN (SELECT id FROM users WHERE org_id = $3)`;

  const deadline = Date.now() + retentionLimits.budgetMs;
  const p = [now, retention.locationDays, orgId];
  // 1. Raw location history (only of closed sessions — never cut a live session's trail).
  const loc = await deleteInBatches(
    'location_updates',
    `SELECT lu.ctid FROM location_updates lu JOIN tracking_sessions s ON s.id = lu.session_id
     WHERE s.ended_at IS NOT NULL AND lu.received_at < $1::timestamptz - make_interval(days => $2) AND lu.${inOrg} LIMIT $4`,
    p,
    deadline,
  );
  const geo = await deleteInBatches('geofence_events', `SELECT ctid FROM geofence_events WHERE event_time < $1::timestamptz - make_interval(days => $2) AND ${inOrg} LIMIT $4`, p, deadline);
  const perm = await deleteInBatches('permission_status_events', `SELECT ctid FROM permission_status_events WHERE received_at < $1::timestamptz - make_interval(days => $2) AND ${inOrg} LIMIT $4`, p, deadline);

  // 2. Photos: attached ones past retention, and abandoned uploads after a day.
  const photos = await q(
    `SELECT p.id FROM attendance_photos p
     WHERE p.deleted_at IS NULL AND p.employee_id IN (SELECT id FROM users WHERE org_id = $2)
       AND NOT ${PHOTO_IN_USE('p.id')}
       AND (
       (p.status = 'ATTACHED' AND p.retention_until IS NOT NULL AND p.retention_until < $1)
       OR (p.status IN ('PENDING_UPLOAD', 'UPLOADED', 'EXPIRED') AND p.created_at < $1::timestamptz - interval '1 day'))`,
    [now, orgId],
  );
  // On hold, the photos stay and are only counted, so the run can say what is waiting.
  const deleting = photoDeletionAllowed(settings);
  const photosHeld = deleting ? 0 : photos.length;
  let photosDeleted = 0;
  const failures = await eachRecord(deleting ? photos : [], async (p) => {
    if (await deletePhoto(orgId, p.id, now, actor)) photosDeleted++;
  });

  // 3. Old notifications.
  const notes = await deleteInBatches('notifications', `SELECT ctid FROM notifications WHERE created_at < $1::timestamptz - make_interval(days => $2) AND org_id = $3 LIMIT $4`, [now, retention.notificationDays, orgId], deadline);

  // A backlog bigger than one run's time budget is finished by the next runs; the summary says so.
  const unfinished = [['location_updates', loc], ['geofence_events', geo], ['permission_status_events', perm], ['notifications', notes]].filter(([, r]) => !(r as { complete: boolean }).complete).map(([t]) => t as string);
  const summary = { locationUpdatesDeleted: loc.deleted, photosDeleted, photosHeld, photosFailed: failures.length, notificationsDeleted: notes.deleted, ...(unfinished.length ? { unfinished } : {}), policy: retention };
  if (actor || loc.deleted || photosDeleted || failures.length || notes.deleted) {
    await audit({ actor, orgId, action: 'retention.run', resourceType: 'retention', after: summary });
  }
  throwIfAny(failures); // a photo that could not be deleted must show as a failing job, not pass as a good run
  return summary;
}
