/**
 * Platform console analytics (/api/v1/platform/insights): revenue, growth, subscription health, payments, activity and
 * platform health. Platform administrators only; read-only. Contract: docs/platform-dash/BRIEF.md. Computations in
 * ./insights.ts.
 */
import { Router } from 'express';
import { z } from 'zod';
import { isoDate, mount, route } from '../../lib/http.js';
import { RANGES, activity, decodeCursor, growth, health, payments, resolvePeriod, revenue, subscriptions } from './insights.js';

const rangeQuery = z.object({ range: z.enum(RANGES).optional(), from: isoDate.optional(), to: isoDate.optional() }).strict();

export const platformInsightsRouter = Router();
mount(platformInsightsRouter, '/api/v1/platform/insights', 'platform-insights', [
  route({
    method: 'get',
    path: '/revenue',
    summary: 'Revenue per period (IST buckets): collected, invoiced, MRR and outstanding at each period end; null where no record exists',
    access: 'platform',
    query: rangeQuery,
    handler: ({ query }) => revenue(resolvePeriod(query)),
  }),
  route({
    method: 'get',
    path: '/growth',
    summary: 'Growth per period: new and active companies, employees, supervisors, active users (null where history is not stored)',
    access: 'platform',
    query: rangeQuery,
    handler: ({ query }) => growth(resolvePeriod(query)),
  }),
  route({
    method: 'get',
    path: '/subscriptions',
    summary: 'Companies by console status (the Companies page rule) and by edition',
    access: 'platform',
    handler: () => subscriptions(),
  }),
  route({
    method: 'get',
    path: '/payments',
    summary: 'Payment status distribution in the period, recent payments, invoice monitoring, renewals and the scheduled-instalment forecast',
    access: 'platform',
    query: rangeQuery,
    handler: ({ query }) => payments(resolvePeriod(query)),
  }),
  route({
    method: 'get',
    path: '/activity',
    summary: 'Platform activity timeline, newest first (keyset pagination with `cursor`)',
    access: 'platform',
    query: z.object({ cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }).strict(),
    handler: ({ query }) => activity(query.cursor ? decodeCursor(query.cursor) : null, query.limit),
  }),
  route({
    method: 'get',
    path: '/health',
    summary: 'Platform health from real checks: database ping, job freshness, e-mail, payment gateway mode, last proven backup',
    access: 'platform',
    handler: () => health(),
  }),
]);
