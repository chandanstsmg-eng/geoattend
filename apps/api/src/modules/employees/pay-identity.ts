/**
 * Each employee's statutory numbers and bank details (employee_pay_identity, migration 036).
 *
 *  - Owners and accountants read and change them (PAY_ADMINS). Supervisors and managers never see them: the routes
 *    refuse them and nothing else (employee detail, lists) contains these fields.
 *  - Reads are masked: the bank account shows only its last 4 digits. The full number is stored encrypted
 *    (lib/field-crypto.ts) and returned only by the reveal route, which is audited every time.
 *  - Aadhaar: only the last 4 digits are ever stored. A full 12-digit number sent to us is cut to its last 4, and the
 *    response says so (notice AADHAAR_TRUNCATED).
 *  - Every change is audited, with masked values only.
 *  - A change of bank account, IFSC or payment mode by anyone but an owner is notified to every owner
 *    (PAY_BANK_CHANGED, addressed to each; masked values only), so pay cannot be redirected unseen.
 */
import type { Request } from 'express';
import { z } from 'zod';
import { one, q, tx, type Queryable } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import type { AuthUser } from '../../lib/auth.js';
import { HttpError, notFound } from '../../lib/errors.js';
import { decryptField, encryptField } from '../../lib/field-crypto.js';
import { idParams, PAY_ADMINS, route } from '../../lib/http.js';
import { Outbox } from '../notifications/live-hub.js';
import { notify } from '../notifications/notify.js';

export const PAYMENT_MODES = ['BANK', 'CASH', 'CHEQUE'] as const;
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;

/** Blank → null; otherwise the value with `strip` removed (and upper-cased when asked). */
const tidy = (strip: RegExp, upper = false) => (v: unknown) => {
  if (v === null || v === undefined) return v;
  if (typeof v !== 'string') return v;
  const s = v.replace(strip, '');
  return s === '' ? null : upper ? s.toUpperCase() : s;
};
const text = (max: number) => z.preprocess((v) => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v), z.string().max(max).nullable()).optional();
const coded = (strip: RegExp, re: RegExp, message: string, upper = false) => z.preprocess(tidy(strip, upper), z.string().regex(re, message).nullable()).optional();

/** What may be sent; every field optional (omitted = unchanged), null clears it. */
export const payIdentityBody = z.object({
  pfNumber: z.preprocess(tidy(/\s+/g, true), z.string().regex(/^[A-Z0-9/-]{1,30}$/, 'Letters, digits, / and - only (at most 30)').nullable()).optional(),
  uan: coded(/[\s-]+/g, /^[0-9]{12}$/, 'A UAN has 12 digits'),
  esiNumber: coded(/[\s-]+/g, /^([0-9]{10}|[0-9]{17})$/, 'An ESI number has 10 or 17 digits'),
  pan: coded(/\s+/g, PAN, 'A PAN looks like ABCDE1234F', true),
  /** A full 12-digit Aadhaar number or its last 4 digits; only the last 4 are ever kept. */
  aadhaar: coded(/[\s-]+/g, /^([0-9]{4}|[0-9]{12})$/, 'Give the 12-digit Aadhaar number or its last 4 digits'),
  aadhaarLast4: coded(/[\s-]+/g, /^([0-9]{4}|[0-9]{12})$/, 'Give the last 4 digits of the Aadhaar number'),
  paymentMode: z.enum(PAYMENT_MODES).optional(),
  bankAccountHolder: text(200),
  bankName: text(200),
  bankBranch: text(200),
  bankIfsc: coded(/\s+/g, IFSC, 'An IFSC looks like HDFC0001234 (fifth character 0)', true),
  /** The full account number (6–18 digits). Stored encrypted; reads show its last 4 digits. */
  bankAccountNumber: coded(/[\s-]+/g, /^[0-9]{6,18}$/, 'An account number has 6 to 18 digits'),
});
export type PayIdentityInput = z.infer<typeof payIdentityBody>;

export interface Notice { code: string; message: string }

const COLUMNS = `pi.employee_id, pi.pf_number, pi.uan, pi.esi_number, pi.pan, pi.aadhaar_last4, pi.payment_mode, pi.bank_account_holder, pi.bank_name,
  pi.bank_branch, pi.bank_ifsc, pi.bank_account_last4, pi.updated_at, pi.updated_by, ub.full_name AS updated_by_name`;

export const maskAccount = (last4: string | null) => (last4 ? `XXXXXX${last4}` : null);

/** The masked view every read returns (never the full account number). */
export function maskedIdentity(employeeId: string, r: any | null) {
  return {
    employeeId,
    pfNumber: r?.pf_number ?? null,
    uan: r?.uan ?? null,
    esiNumber: r?.esi_number ?? null,
    pan: r?.pan ?? null,
    aadhaarLast4: r?.aadhaar_last4 ?? null,
    paymentMode: (r?.payment_mode ?? 'BANK') as (typeof PAYMENT_MODES)[number],
    bankAccountHolder: r?.bank_account_holder ?? null,
    bankName: r?.bank_name ?? null,
    bankBranch: r?.bank_branch ?? null,
    bankIfsc: r?.bank_ifsc ?? null,
    bankAccountLast4: r?.bank_account_last4 ?? null,
    bankAccountMasked: maskAccount(r?.bank_account_last4 ?? null),
    hasBankAccount: !!r?.bank_account_last4,
    updatedAt: r?.updated_at ?? null,
    updatedBy: r?.updated_by ? { id: r.updated_by as string, fullName: r.updated_by_name as string } : null,
  };
}
export type MaskedIdentity = ReturnType<typeof maskedIdentity>;

export async function readIdentity(employeeId: string, db?: Queryable) {
  const r = await one(`SELECT ${COLUMNS} FROM employee_pay_identity pi LEFT JOIN users ub ON ub.id = pi.updated_by WHERE pi.employee_id = $1`, [employeeId], db);
  return maskedIdentity(employeeId, r);
}

const accountContext = (employeeId: string) => `employee_pay_identity.bank_account:${employeeId}`;

/** A masked copy for the audit log: what changed, never a full number. */
const forAudit = ({ updatedAt: _a, updatedBy: _b, ...m }: MaskedIdentity) => m;

/** Where pay goes: the fields whose change by a non-owner every owner is told about. */
const bankChanges = (before: MaskedIdentity, after: MaskedIdentity, accountSent: boolean) => {
  const out: string[] = [];
  if (accountSent && before.bankAccountLast4 !== after.bankAccountLast4) out.push(`account ${before.bankAccountMasked ?? 'none'} → ${after.bankAccountMasked ?? 'none'}`);
  else if (accountSent && before.hasBankAccount) out.push(`account re-entered (still ending ${after.bankAccountLast4 ?? '—'})`);
  if (before.bankIfsc !== after.bankIfsc) out.push(`IFSC ${before.bankIfsc ?? 'none'} → ${after.bankIfsc ?? 'none'}`);
  if (before.paymentMode !== after.paymentMode) out.push(`payment mode ${before.paymentMode} → ${after.paymentMode}`);
  return out;
};

async function notifyOwnersOfBankChange(db: Queryable, outbox: Outbox, actor: Pick<AuthUser, 'id' | 'orgId'> & { fullName?: string }, employeeId: string, changes: string[], before: MaskedIdentity, after: MaskedIdentity) {
  const emp = await one(`SELECT full_name FROM users WHERE id = $1`, [employeeId], db);
  const by = actor.fullName ?? (await one(`SELECT full_name FROM users WHERE id = $1`, [actor.id], db))?.full_name ?? 'An administrator';
  const owners = await q(
    `SELECT u.id FROM users u LEFT JOIN administrator_profiles ap ON ap.user_id = u.id WHERE u.org_id = $1 AND u.role = 'ADMIN' AND u.is_active AND COALESCE(ap.access, 'OWNER') = 'OWNER' AND u.id <> $2`,
    [actor.orgId, actor.id],
    db,
  );
  const stamp = Date.now();
  for (const o of owners) {
    await notify(db, outbox, {
      type: 'PAY_BANK_CHANGED',
      severity: 'WARNING',
      orgId: actor.orgId,
      recipientId: o.id,
      body: `${by} changed where ${emp?.full_name ?? 'an employee'} is paid: ${changes.join('; ')}.`,
      data: {
        employeeId,
        changedBy: actor.id,
        before: { bankAccountLast4: before.bankAccountLast4, bankIfsc: before.bankIfsc, paymentMode: before.paymentMode },
        after: { bankAccountLast4: after.bankAccountLast4, bankIfsc: after.bankIfsc, paymentMode: after.paymentMode },
      },
      dedupeKey: `pay-bank:${employeeId}:${stamp}:${o.id}`,
    });
  }
}

/**
 * Saves the fields given (omitted ones are kept, null clears), inside `db`. Returns the masked result and any notices.
 * The employee must already be known to belong to the caller's company (route scope or the import that created them).
 * `outbox`: where the owners' PAY_BANK_CHANGED notifications go live (flushed by the caller after commit).
 */
export async function savePayIdentity(db: Queryable, actor: Pick<AuthUser, 'id' | 'role' | 'orgId'> & Partial<Pick<AuthUser, 'access' | 'fullName'>>, employeeId: string, body: PayIdentityInput, req?: Request, action = 'pay_identity.update', outbox = new Outbox()) {
  const notices: Notice[] = [];
  const aadhaarIn = body.aadhaar !== undefined ? body.aadhaar : body.aadhaarLast4;
  let aadhaarLast4: string | null | undefined = aadhaarIn;
  if (aadhaarIn && aadhaarIn.length === 12) {
    aadhaarLast4 = aadhaarIn.slice(-4);
    notices.push({ code: 'AADHAAR_TRUNCATED', message: 'Only the last 4 digits of the Aadhaar number were kept; the full number is never stored.' });
  }
  const account = body.bankAccountNumber;
  const enc = account === undefined ? undefined : account === null ? null : encryptField(account, accountContext(employeeId));
  const last4 = account === undefined ? undefined : account === null ? null : account.slice(-4);

  await q(`SELECT 1 FROM employee_pay_identity WHERE employee_id = $1 FOR UPDATE`, [employeeId], db);
  const before = await readIdentity(employeeId, db);
  const set = (v: unknown) => v !== undefined;
  // $n: whether field n is sent, then its value (unsent keeps the stored one).
  const fields: Array<[string, unknown]> = [
    ['pf_number', body.pfNumber], ['uan', body.uan], ['esi_number', body.esiNumber], ['pan', body.pan], ['aadhaar_last4', aadhaarLast4],
    ['payment_mode', body.paymentMode], ['bank_account_holder', body.bankAccountHolder], ['bank_name', body.bankName], ['bank_branch', body.bankBranch],
    ['bank_ifsc', body.bankIfsc], ['bank_account_enc', enc], ['bank_account_last4', last4],
  ];
  const params: unknown[] = [employeeId, actor.orgId, actor.id];
  const values = fields.map(([, v]) => {
    params.push(v ?? null);
    return `$${params.length}`;
  });
  const updates = fields.filter(([, v]) => set(v)).map(([c]) => `${c} = EXCLUDED.${c}`);
  // A new row takes the defaults for what was not sent (payment mode BANK).
  const insertValues = fields.map(([c], i) => (c === 'payment_mode' ? `COALESCE(${values[i]}::text, 'BANK')` : values[i]));
  await q(
    `INSERT INTO employee_pay_identity (employee_id, org_id, updated_by, ${fields.map(([c]) => c).join(', ')})
     VALUES ($1, $2, $3, ${insertValues.join(', ')})
     ON CONFLICT (employee_id) DO UPDATE SET ${[...updates, 'updated_by = EXCLUDED.updated_by', 'updated_at = now()'].join(', ')}`,
    params,
    db,
  );
  const after = await readIdentity(employeeId, db);
  await audit({ actor, action, resourceType: 'user', resourceId: employeeId, before: forAudit(before), after: { ...forAudit(after), bankAccountChanged: account !== undefined }, req }, db);
  const changes = bankChanges(before, after, account !== undefined);
  // An employee created by the import gets their first details (no change of where pay goes); any other change counts.
  if (changes.length && action !== 'pay_identity.import' && (actor.access ?? 'OWNER') !== 'OWNER') await notifyOwnersOfBankChange(db, outbox, actor, employeeId, changes, before, after);
  return { ...after, notices };
}

/** The full account number, for the audited reveal. Null when none is stored. */
export async function revealAccount(employeeId: string, db?: Queryable): Promise<string | null> {
  const r = await one(`SELECT bank_account_enc FROM employee_pay_identity WHERE employee_id = $1`, [employeeId], db);
  return r?.bank_account_enc ? decryptField(r.bank_account_enc, accountContext(employeeId)) : null;
}

/** Fields a status row can report missing. Bank fields count only for employees paid by bank transfer. */
export const IDENTITY_FIELDS = ['pfNumber', 'uan', 'esiNumber', 'pan', 'aadhaarLast4', 'bankAccount', 'bankIfsc', 'bankName', 'bankAccountHolder'] as const;
const MISSING_SQL = `array_remove(ARRAY[
  CASE WHEN pi.pf_number IS NULL THEN 'pfNumber' END,
  CASE WHEN pi.uan IS NULL THEN 'uan' END,
  CASE WHEN pi.esi_number IS NULL THEN 'esiNumber' END,
  CASE WHEN pi.pan IS NULL THEN 'pan' END,
  CASE WHEN pi.aadhaar_last4 IS NULL THEN 'aadhaarLast4' END,
  CASE WHEN COALESCE(pi.payment_mode, 'BANK') = 'BANK' AND pi.bank_account_last4 IS NULL THEN 'bankAccount' END,
  CASE WHEN COALESCE(pi.payment_mode, 'BANK') = 'BANK' AND pi.bank_ifsc IS NULL THEN 'bankIfsc' END,
  CASE WHEN COALESCE(pi.payment_mode, 'BANK') = 'BANK' AND pi.bank_name IS NULL THEN 'bankName' END,
  CASE WHEN COALESCE(pi.payment_mode, 'BANK') = 'BANK' AND pi.bank_account_holder IS NULL THEN 'bankAccountHolder' END
], NULL)`;

/** Routes, mounted first under /api/v1/employees (before `/:id`, so `/pay-identity/status` is not taken for an id). */
export const payIdentityRoutes = [
  route({
    method: 'get',
    path: '/pay-identity/status',
    summary: 'Which statutory and bank details each employee is missing (masked, paged); for owners and accountants',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    query: z.object({
      status: z.enum(['active', 'inactive', 'all']).default('active'),
      /** true: only employees missing at least one of `fields` (all fields when not given). */
      onlyMissing: z.enum(['true', 'false']).default('false'),
      /** Comma-separated subset of the fields to check, e.g. "pan,uan,bankAccount". */
      fields: z.string().max(300).optional().transform((v, ctx) => {
        if (!v) return null;
        const list = v.split(',').map((s) => s.trim()).filter(Boolean);
        const bad = list.filter((f) => !(IDENTITY_FIELDS as readonly string[]).includes(f));
        if (bad.length) ctx.addIssue({ code: 'custom', message: `Unknown fields: ${bad.join(', ')}` });
        return list;
      }),
      search: z.string().max(100).optional(),
      workplaceId: z.guid().optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100),
      offset: z.coerce.number().int().min(0).default(0),
    }),
    handler: async ({ query, user }) => {
      const where = `u.org_id = $1 AND u.role = 'EMPLOYEE' AND NOT u.is_demo AND ($2 = 'all' OR ($2 = 'active') = u.is_active)
        AND ($3::text IS NULL OR u.full_name ILIKE '%' || $3 || '%' OR ep.employee_code ILIKE '%' || $3 || '%')
        AND ($4::uuid IS NULL OR wa.workplace_id = $4)`;
      const base = `FROM users u JOIN employee_profiles ep ON ep.user_id = u.id
        LEFT JOIN workplace_assignments wa ON wa.employee_id = u.id AND wa.effective_to IS NULL LEFT JOIN workplaces w ON w.id = wa.workplace_id
        LEFT JOIN employee_pay_identity pi ON pi.employee_id = u.id`;
      // $5: fields to check (null = all); $6: only rows missing one of them.
      const missing = `(SELECT COALESCE(array_agg(m ORDER BY array_position($7::text[], m)), '{}') FROM unnest(${MISSING_SQL}) m WHERE $5::text[] IS NULL OR m = ANY($5::text[]))`;
      const params = [user.orgId, query.status, query.search?.trim() || null, query.workplaceId ?? null, query.fields, query.onlyMissing === 'true', [...IDENTITY_FIELDS]];
      const rows = await q(
        `SELECT * FROM (SELECT u.id, u.full_name, ep.employee_code, u.is_active, w.name AS workplace_name, COALESCE(pi.payment_mode, 'BANK') AS payment_mode,
                pi.employee_id IS NOT NULL AS has_record, pi.updated_at, ${missing} AS missing
         ${base} WHERE ${where}) x
         WHERE NOT $6::boolean OR cardinality(x.missing) > 0
         ORDER BY x.full_name, x.id LIMIT $8 OFFSET $9`,
        [...params, query.limit, query.offset],
      );
      const counts = await one(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE cardinality(x.missing) > 0)::int AS incomplete FROM (SELECT ${missing} AS missing ${base} WHERE ${where}) x
         WHERE NOT $6::boolean OR cardinality(x.missing) > 0`,
        params,
      );
      return {
        items: rows.map((r) => ({ employeeId: r.id, fullName: r.full_name, employeeCode: r.employee_code, isActive: r.is_active, workplaceName: r.workplace_name, paymentMode: r.payment_mode, hasRecord: r.has_record, updatedAt: r.updated_at, missing: r.missing })),
        total: counts.total,
        incomplete: counts.incomplete,
        limit: query.limit,
        offset: query.offset,
      };
    },
  }),
  route({
    method: 'get',
    path: '/:id/pay-identity',
    summary: "An employee's statutory numbers and bank details, masked (owners and accountants)",
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: idParams,
    scope: 'employee',
    handler: async ({ params }) => {
      if (!(await one(`SELECT 1 FROM users WHERE id = $1 AND role = 'EMPLOYEE'`, [params.id]))) throw notFound('Employee');
      return readIdentity(params.id);
    },
  }),
  route({
    method: 'put',
    path: '/:id/pay-identity',
    summary: "Change an employee's statutory numbers and bank details (fields left out are kept, null clears; audited)",
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: idParams,
    scope: 'employee',
    body: payIdentityBody,
    handler: async ({ params, body, user, req }) => {
      if (!(await one(`SELECT 1 FROM users WHERE id = $1 AND role = 'EMPLOYEE'`, [params.id]))) throw notFound('Employee');
      const outbox = new Outbox();
      const saved = await tx((db) => savePayIdentity(db, user, params.id, body, req, 'pay_identity.update', outbox));
      outbox.flush();
      return saved;
    },
  }),
  route({
    method: 'post',
    path: '/:id/pay-identity/reveal',
    summary: "Show an employee's full bank account number (audited every time)",
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: idParams,
    scope: 'employee',
    body: z.object({ reason: z.string().trim().max(300).optional() }),
    handler: async ({ params, body, user, req, res }) => {
      let number: string | null;
      try {
        number = await revealAccount(params.id);
      } catch (err) {
        // A stored value that does not decrypt (altered, another row's, another key): the attempt is audited too.
        await audit({ actor: user, action: 'pay_identity.reveal', resourceType: 'user', resourceId: params.id, after: { field: 'bankAccountNumber', found: true, failed: true, error: (err as Error).message.slice(0, 200) }, reason: body.reason ?? null, req });
        throw new HttpError(500, 'DECRYPT_FAILED', 'The stored account number could not be read. Enter it again.');
      }
      await audit({ actor: user, action: 'pay_identity.reveal', resourceType: 'user', resourceId: params.id, after: { field: 'bankAccountNumber', last4: number ? number.slice(-4) : null, found: !!number }, reason: body.reason ?? null, req });
      res.setHeader('Cache-Control', 'no-store');
      return { bankAccountNumber: number };
    },
  }),
];
