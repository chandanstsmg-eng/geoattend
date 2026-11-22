import { Router } from 'express';
import { audit } from '../../lib/audit.js';
import { z } from 'zod';
import { one, q } from '../../db/pool.js';
import { dayEndSql, dayStartSql } from '../../lib/dates.js';
import { isoDate, mount, paging, route } from '../../lib/http.js';
import { siteFilter } from '../../lib/tenancy.js';
import { employmentFilter, employmentParams, employmentQuery } from '../../lib/employment.js';

export const geofenceEventsRouter = Router();
mount(geofenceEventsRouter, '/api/v1/geofence-events', 'geofence-events', [
  route({
    method: 'get',
    path: '/',
    summary: 'Geofence events (entries, exits, returns, accuracy problems)',
    access: 'admin',
    query: z.object({
      from: isoDate.optional(),
      to: isoDate.optional(),
      employeeId: z.guid().optional(),
      workplaceId: z.guid().optional(),
      eventType: z.string().max(40).optional(),
      ...paging,
    }),
    handler: async ({ query, user, req }) => {
      await audit({ actor: user, action: 'location.view', resourceType: 'geofence_events', after: { employeeId: query.employeeId ?? null, from: query.from ?? null, to: query.to ?? null }, req });
      return q(
        `SELECT g.*, u.full_name, w.name AS workplace_name FROM geofence_events g JOIN users u ON u.id = g.employee_id JOIN workplaces w ON w.id = g.workplace_id
         WHERE u.org_id = $8 AND ${siteFilter('g.workplace_id', '$9', 'g.employee_id')} AND ($1::date IS NULL OR g.event_time >= ${dayStartSql('$1', '$8')}) AND ($2::date IS NULL OR g.event_time < ${dayEndSql('$2', '$8')})
           AND ($3::uuid IS NULL OR g.employee_id = $3) AND ($4::uuid IS NULL OR g.workplace_id = $4) AND ($5::text IS NULL OR g.event_type = $5)
         ORDER BY g.event_time DESC LIMIT $6 OFFSET $7`,
        [query.from ?? null, query.to ?? null, query.employeeId ?? null, query.workplaceId ?? null, query.eventType ?? null, query.limit, query.offset, user.orgId, user.sites],
      );
    },
  }),
]);

export const absenceRouter = Router();
mount(absenceRouter, '/api/v1/absence-intervals', 'absence', [
  route({
    method: 'get',
    path: '/',
    summary: 'Absence intervals (workplace exits during shifts)',
    access: 'admin',
    query: z.object({
      from: isoDate.optional(),
      to: isoDate.optional(),
      employeeId: z.guid().optional(),
      workplaceId: z.guid().optional(),
      status: z.enum(['OPEN', 'RETURNED', 'SHIFT_ENDED']).optional(),
      prolongedOnly: z.enum(['true', 'false']).optional(),
      /** In-house or contract staff; `agency`: contract staff of one agency (any case), as in the reports. */
      ...employmentQuery,
      ...paging,
    }),
    handler: async ({ query, user }) => {
      const where = `a.employee_id IN (SELECT id FROM users WHERE org_id = $7) AND ${siteFilter('a.workplace_id', '$8', 'a.employee_id')}
           AND ($1::date IS NULL OR a.started_at >= ${dayStartSql('$1', '$7')}) AND ($2::date IS NULL OR a.started_at < ${dayEndSql('$2', '$7')})
           AND ($3::uuid IS NULL OR a.employee_id = $3) AND ($4::uuid IS NULL OR a.workplace_id = $4) AND ($5::text IS NULL OR a.status = $5)
           AND ($6::boolean IS NOT TRUE OR a.prolonged_at IS NOT NULL) AND ${employmentFilter('a.employee_id', '$9', '$10')}`;
      const params = [query.from ?? null, query.to ?? null, query.employeeId ?? null, query.workplaceId ?? null, query.status ?? null, query.prolongedOnly === 'true', user.orgId, user.sites, ...employmentParams(query)];
      const items = await q(
        `SELECT a.*, u.full_name, ep.employee_code, ep.employment_type, ep.contractor_agency, w.name AS workplace_name,
                ROUND(EXTRACT(EPOCH FROM (COALESCE(a.ended_at, now()) - a.started_at)) / 60)::int AS duration_minutes
         FROM absence_intervals a JOIN users u ON u.id = a.employee_id LEFT JOIN employee_profiles ep ON ep.user_id = u.id JOIN workplaces w ON w.id = a.workplace_id
         WHERE ${where} ORDER BY a.started_at DESC LIMIT $11 OFFSET $12`,
        [...params, query.limit, query.offset],
      );
      const total = await one(`SELECT count(*)::int AS n FROM absence_intervals a WHERE ${where}`, params);
      return { items, total: total.n };
    },
  }),
]);

export const auditRouter = Router();
mount(auditRouter, '/api/v1/audit-logs', 'audit', [
  route({
    method: 'get',
    path: '/',
    summary: 'Audit log (append-only)',
    access: 'admin',
    ownerOnly: true,
    query: z.object({
      action: z.string().max(80).optional(),
      resourceType: z.string().max(60).optional(),
      resourceId: z.string().max(80).optional(),
      actorId: z.guid().optional(),
      from: isoDate.optional(),
      to: isoDate.optional(),
      ...paging,
    }),
    handler: async ({ query, user }) => {
      const where = `a.org_id = $7 AND ($1::text IS NULL OR a.action ILIKE $1 || '%') AND ($2::text IS NULL OR a.resource_type = $2) AND ($3::text IS NULL OR a.resource_id = $3)
        AND ($4::uuid IS NULL OR a.actor_id = $4) AND ($5::date IS NULL OR a.created_at >= ${dayStartSql('$5', '$7')}) AND ($6::date IS NULL OR a.created_at < ${dayEndSql('$6', '$7')})`;
      const params = [query.action ?? null, query.resourceType ?? null, query.resourceId ?? null, query.actorId ?? null, query.from ?? null, query.to ?? null, user.orgId];
      const items = await q(`SELECT a.*, u.full_name AS actor_name FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id WHERE ${where} ORDER BY a.created_at DESC, a.id DESC LIMIT $8 OFFSET $9`, [...params, query.limit, query.offset]);
      const total = await one(`SELECT count(*)::int AS n FROM audit_logs a WHERE ${where}`, params);
      return { items, total: total.n };
    },
  }),
]);
