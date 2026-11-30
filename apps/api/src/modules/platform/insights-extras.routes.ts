/**
 * Platform console extras (docs/platform-dash/BRIEF.md): global search, the notification centre, each administrator's
 * dashboard layout and CSV exports. Platform administrators only; company accounts and anonymous callers get 401/403.
 * Logic lives in ./insights-extras.ts.
 */
import { Router, type Request } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { tx } from '../../db/pool.js';
import { mount, route } from '../../lib/http.js';
import { ceiling } from '../../lib/rate-limits.js';
import { streamCsv } from '../../lib/csv.js';
import { platformAudit } from '../../lib/platform-auth.js';
import { billingToday } from '../billing/money.js';
import {
  EXPORT_KINDS,
  dashboardPrefsBody,
  dashboardView,
  deriveNotifications,
  exportRows,
  loadPrefs,
  normaliseDashboard,
  rangeQuery,
  resolveRange,
  saveDashboard,
  saveReads,
  search,
} from './insights-extras.js';

/** Per signed-in platform administrator (after sign-in, so the key is theirs, not the network's). */
const perAdmin = (name: string, perMinute: number) =>
  rateLimit({
    windowMs: 60_000,
    limit: ceiling(perMinute),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req: Request) => `${name}|${(req as any).platformAdmin?.id ?? ''}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again in a minute.' } },
  });
const searchLimiter = perAdmin('platform-search', 60);
const exportLimiter = perAdmin('platform-export', 20);

const generatedAt = () => new Date().toISOString();

export const platformExtrasRouter = Router();
mount(platformExtrasRouter, '/api/v1/platform', 'platform', [
  route({
    method: 'get',
    path: '/search',
    summary: 'Search companies, company administrators, invoices (by number) and current subscriptions; at most 20 results',
    access: 'platform',
    afterAuth: [searchLimiter],
    query: z.object({ q: z.string().trim().min(2).max(100) }),
    handler: async ({ query }) => {
      const r = await search(query.q);
      return { q: query.q, ...r, total: r.companies.length + r.admins.length + r.invoices.length + r.subscriptions.length, generatedAt: generatedAt() };
    },
  }),
  route({
    method: 'get',
    path: '/notifications',
    summary: 'Notifications derived from billing, payments, jobs and e-mail, with this administrator’s read marks',
    access: 'platform',
    handler: async ({ platform }) => {
      const [items, prefs] = await Promise.all([deriveNotifications(), loadPrefs(platform.id)]);
      const reads = prefs?.notification_reads ?? {};
      const out = items.slice(0, 100).map((n) => ({ ...n, readAt: reads[n.id] ?? null }));
      return { items: out, unread: items.filter((n) => !reads[n.id]).length, total: items.length, generatedAt: generatedAt() };
    },
  }),
  route({
    method: 'post',
    path: '/notifications/read',
    summary: 'Mark notifications read: { ids } or { all: true }',
    access: 'platform',
    body: z.union([z.object({ ids: z.array(z.string().min(1).max(200)).min(1).max(200) }).strict(), z.object({ all: z.literal(true) }).strict()]),
    handler: async ({ platform, body }) =>
      tx(async (db) => {
        const items = await deriveNotifications(db);
        const existing = new Set(items.map((n) => n.id));
        const old = (await loadPrefs(platform.id, db))?.notification_reads ?? {};
        const now = new Date().toISOString();
        const wanted = 'all' in body ? existing : new Set(body.ids.filter((id) => existing.has(id)));
        const reads: Record<string, string> = {};
        for (const id of existing) if (old[id] || wanted.has(id)) reads[id] = old[id] ?? now;
        await saveReads(platform.id, reads, db);
        return { marked: [...wanted].length, unread: items.filter((n) => !reads[n.id]).length, generatedAt: generatedAt() };
      }),
  }),
  route({
    method: 'get',
    path: '/preferences/dashboard',
    summary: 'This administrator’s dashboard layout (widget order and hidden widgets)',
    access: 'platform',
    handler: async ({ platform }) => ({ ...dashboardView(await loadPrefs(platform.id)), generatedAt: generatedAt() }),
  }),
  route({
    method: 'put',
    path: '/preferences/dashboard',
    summary: 'Save this administrator’s dashboard layout, or { reset: true } for the default',
    access: 'platform',
    body: dashboardPrefsBody,
    handler: async ({ platform, body }) => {
      // Stored whole (widgets not mentioned appended in the default order), so later reads need no repair.
      const row = await saveDashboard(platform.id, 'reset' in body ? null : normaliseDashboard(body));
      return { ...dashboardView(row), generatedAt: generatedAt() };
    },
  }),
  ...EXPORT_KINDS.map((kind) =>
    route({
      method: 'get',
      path: `/exports/${kind}.csv`,
      summary: `CSV export: ${kind} (IST dates, rupees with two decimals)`,
      access: 'platform',
      raw: true,
      afterAuth: [exportLimiter],
      query: rangeQuery,
      handler: async ({ query, res, req, platform }) => {
        const range = resolveRange(query);
        const { headers, rows } = await exportRows(kind, kind === 'overdue' ? null : range);
        const stamp = billingToday();
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="timesync-${kind}-${stamp}.csv"`);
        res.setHeader('Cache-Control', 'no-store');
        await streamCsv(res, headers, [async () => rows], (n) =>
          platformAudit({ adminId: platform.id, action: 'platform.export', targetType: 'export', targetId: kind, after: { kind, range: kind === 'overdue' ? null : range, rows: n }, req }),
        );
      },
    }),
  ),
]);
