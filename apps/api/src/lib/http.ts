/**
 * Route definitions. Each route declares its auth requirement and zod schemas
 * once; the same definition drives request validation, the role guard and the
 * generated OpenAPI document (GET /api/v1/openapi.json).
 */
import type { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { asSystem, withOrg } from '../db/pool.js';
import { HttpError } from './errors.js';
import { requireAuth, type AdminAccess, type AuthUser } from './auth.js';
import { requirePlatform, type PlatformAdmin } from './platform-auth.js';
import { FEATURE_BY_BASE } from './company.js';
import { assertInOrg, type Scope } from './tenancy.js';

/** `platform`: platform super administrators only (lib/platform-auth.ts); never a company account. */
export type Access = 'public' | 'authenticated' | 'admin' | 'employee' | 'platform';

export interface RouteDef<B extends z.ZodType = z.ZodType, Q extends z.ZodType = z.ZodType, P extends z.ZodType = z.ZodType> {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  summary: string;
  access: Access;
  body?: B;
  query?: Q;
  params?: P;
  /** Response is produced by the handler itself (CSV, SSE, files). */
  raw?: boolean;
  /** Extra middleware run before validation (e.g. rate limiters, raw body parsers). */
  pre?: Array<(req: Request, res: Response, next: NextFunction) => void>;
  /** Extra middleware run after sign-in is checked, so `req.user` is set (e.g. per-user rate limiters). */
  afterAuth?: Array<(req: Request, res: Response, next: NextFunction) => void>;
  /** Admin routes with `:id`: what the id refers to. Ids from another company (or a supervisor's other sites) are refused (404). */
  scope?: Scope;
  /** No supervisors or managers: they get 403 OWNER_ONLY (settings, payroll, audit log, setup changes, exports). */
  ownerOnly?: boolean;
  /**
   * The administrator roles that may call this route (signed-in `admin` and `authenticated` routes). Without it:
   * owners only when `ownerOnly`, otherwise owners, supervisors and managers. ACCOUNTANTS ARE REFUSED BY DEFAULT
   * (403 ACCESS_DENIED): a route serves an accountant only when its list names ACCOUNTANT (docs/ROLES.md).
   * Employees are not affected (`access` decides for them).
   */
  allow?: readonly AdminAccess[];
  handler: (ctx: {
    req: Request;
    res: Response;
    user: AuthUser;
    /** Platform routes only: the signed-in platform administrator. */
    platform: PlatformAdmin;
    body: z.infer<B>;
    query: z.infer<Q>;
    params: z.infer<P>;
  }) => Promise<unknown> | unknown;
}

interface Registered {
  tag: string;
  fullPath: string;
  def: RouteDef<any, any, any>;
}
export const registry: Registered[] = [];

export function route<B extends z.ZodType = z.ZodType, Q extends z.ZodType = z.ZodType, P extends z.ZodType = z.ZodType>(def: RouteDef<B, Q, P>) {
  return def;
}

function parse<T extends z.ZodType>(schema: T | undefined, value: unknown, where: string) {
  if (!schema) return value;
  const result = schema.safeParse(value ?? {});
  if (!result.success) {
    throw new HttpError(400, 'VALIDATION_FAILED', `Invalid ${where}`, z.flattenError(result.error));
  }
  return result.data;
}

/** The administrator roles a route serves (see RouteDef.allow). */
export function allowedRoles(def: Pick<RouteDef, 'allow' | 'ownerOnly'>): readonly AdminAccess[] {
  return def.allow ?? (def.ownerOnly ? ['OWNER'] : ['OWNER', 'SUPERVISOR', 'MANAGER']);
}
/** Every administrator role, accountants included: a person's own account, sessions and similar. */
export const ALL_ADMINS: readonly AdminAccess[] = ['OWNER', 'SUPERVISOR', 'MANAGER', 'ACCOUNTANT'];
/** Pay matters: owners and accountants. */
export const PAY_ADMINS: readonly AdminAccess[] = ['OWNER', 'ACCOUNTANT'];

function assertRoleAllowed(def: RouteDef<any, any, any>, user: AuthUser) {
  if (!user.access) return; // employees: decided by `access`
  if (allowedRoles(def).includes(user.access)) return;
  if (user.access === 'ACCOUNTANT') throw new HttpError(403, 'ACCESS_DENIED', 'Your accountant access does not include this.');
  if (def.ownerOnly || !allowedRoles(def).some((r) => r === 'SUPERVISOR' || r === 'MANAGER')) throw new HttpError(403, 'OWNER_ONLY', 'Only the company owner can do this.');
  throw new HttpError(403, 'ACCESS_DENIED', 'Your access does not include this.');
}

export function mount(router: Router, basePath: string, tag: string, defs: RouteDef<any, any, any>[]) {
  // An optional module (announcements, tasks, overtime, payroll): its administrator routes need it in the company's plan.
  const feature = FEATURE_BY_BASE[basePath];
  for (const def of defs) {
    if (def.ownerOnly && def.allow?.some((r) => r === 'SUPERVISOR' || r === 'MANAGER')) throw new Error(`${def.method} ${basePath}${def.path}: ownerOnly routes cannot allow supervisors or managers`);
    registry.push({ tag, fullPath: basePath + def.path, def });
    const guards =
      def.access === 'public' ? [] : def.access === 'platform' ? [requirePlatform()] : [requireAuth(def.access === 'authenticated' ? undefined : def.access === 'admin' ? 'ADMIN' : 'EMPLOYEE')];
    router[def.method](def.path, ...(def.pre ?? []), ...guards, ...(def.afterAuth ?? []), async (req: Request, res: Response, next: NextFunction) => {
      const user = (req as any).user as AuthUser | undefined;
      const platform = (req as any).platformAdmin as PlatformAdmin | undefined;
      const run = async () => {
        if (feature && def.access === 'admin' && user?.company && !user.company.features[feature]) {
          throw new HttpError(403, 'FEATURE_NOT_IN_PLAN', 'This module is not part of your GeoAttend plan.', { feature });
        }
        if (user && def.access !== 'public' && def.access !== 'platform') assertRoleAllowed(def, user);
        const params = parse(def.params, req.params, 'path parameters');
        // Before body validation, so another company's ids always answer 404 and nothing else.
        if (def.scope) await assertInOrg(def.scope, (params as { id: string }).id, user!.orgId, user!.sites);
        const body = parse(def.body, req.body, 'request body');
        const query = parse(def.query, req.query, 'query parameters');
        const result = await def.handler({ req, res, user: (req as any).user, platform: platform!, body, query, params });
        if (def.raw || res.headersSent) return;
        if (result === undefined) res.status(204).end();
        else res.json(result);
      };
      try {
        // A signed-in user's request reaches only their company's rows, enforced by the database; a supervisor's
        // also only their own team's employees (lib/tenancy.ts teamFilter). Managers have no team rule (their sites only). Public routes (sign-in, sign-up,
        // refresh) work before anyone is known. Platform routes span companies by design (lib/platform-auth.ts).
        await (user && def.access !== 'platform' ? withOrg(user.orgId, run, user.access === 'SUPERVISOR' ? user.id : null) : asSystem(run));
      } catch (err) {
        next(err);
      }
    });
  }
}

// ── shared schema helpers ──
export const uuid = z.guid();
export const idParams = z.object({ id: z.guid() });
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
export const paging = {
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
};
export const boolish = z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean());
