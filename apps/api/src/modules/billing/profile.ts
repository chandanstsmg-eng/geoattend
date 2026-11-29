/**
 * The company's billing contact (company_billing_profiles): the buyer details on its future invoices.
 * Changing it never alters an invoice already issued (they keep their copy). The company owner edits it (audited); a
 * changed billing e-mail is also announced to the previous address (account_security_notice), so a hijacked owner
 * session cannot silently redirect invoices.
 */
import { z } from 'zod';
import { one, q, type Queryable } from '../../db/pool.js';
import { badRequest } from '../../lib/errors.js';
import { gstinProblem, stateName } from './money.js';

export const profileBody = z
  .object({
    billingName: z.string().trim().min(1).max(200),
    billingEmail: z.email().max(200),
    phone: z.string().trim().max(40).nullable().optional(),
    address: z.string().trim().max(500).nullable().optional(),
    stateCode: z.string().regex(/^[0-9]{2}$/).nullable().optional(),
    postalCode: z.string().trim().max(20).nullable().optional(),
    gstin: z.string().trim().toUpperCase().nullable().optional(),
  })
  .strict();

export async function presentProfile(db: Queryable, orgId: string) {
  const p = await one(`SELECT * FROM company_billing_profiles WHERE org_id = $1`, [orgId], db);
  return {
    billingName: p?.billing_name ?? null,
    billingEmail: p?.billing_email ?? null,
    phone: p?.phone ?? null,
    address: p?.address ?? null,
    stateCode: p?.state_code ?? null,
    stateName: stateName(p?.state_code),
    postalCode: p?.postal_code ?? null,
    gstin: p?.gstin ?? null,
    updatedAt: p?.updated_at ?? null,
  };
}

/** Validates and saves; `db` may be the company login (owner) or the owner login (platform). */
export async function saveProfile(db: Queryable, orgId: string, body: z.infer<typeof profileBody>, by: { userId?: string; platformId?: string }) {
  if (body.stateCode && !stateName(body.stateCode)) throw badRequest('UNKNOWN_STATE', 'Unknown GST state code.');
  if (body.gstin) {
    const p = gstinProblem(body.gstin, body.stateCode);
    if (p) throw badRequest('INVALID_GSTIN', p);
  }
  const stateCode = body.stateCode ?? (body.gstin ? body.gstin.slice(0, 2) : null);
  const before = await presentProfile(db, orgId);
  await q(
    `INSERT INTO company_billing_profiles (org_id, billing_name, billing_email, phone, address, state_code, postal_code, gstin, updated_by_user, updated_by_platform, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())
     ON CONFLICT (org_id) DO UPDATE SET billing_name = EXCLUDED.billing_name, billing_email = EXCLUDED.billing_email, phone = EXCLUDED.phone, address = EXCLUDED.address,
       state_code = EXCLUDED.state_code, postal_code = EXCLUDED.postal_code, gstin = EXCLUDED.gstin, updated_by_user = EXCLUDED.updated_by_user,
       updated_by_platform = EXCLUDED.updated_by_platform, updated_at = now()`,
    [orgId, body.billingName, body.billingEmail, body.phone ?? null, body.address ?? null, stateCode, body.postalCode ?? null, body.gstin ?? null, by.userId ?? null, by.platformId ?? null],
    db,
  );
  return { before, after: await presentProfile(db, orgId) };
}
