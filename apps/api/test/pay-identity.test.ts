/**
 * Employees' statutory numbers and bank details (migration 036, modules/employees/pay-identity.ts):
 * formats, the Aadhaar last-4 rule, encryption at rest, masked reads, the audited reveal, who may see them,
 * the missing-details list, the CSV import columns and the database's company isolation of the new table.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { one, q, withOrg } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/lib/password.js';
import { adminAgent, createEmployee, createTestDatabase, mobileLogin, PASSWORD, seedBase } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
type Agent = Awaited<ReturnType<typeof adminAgent>>;
let owner: Agent;
let supervisor: Agent;
let manager: Agent;
let accountant: Agent;
let emp: { id: string; email: string };

const ACCOUNT = '501004278391';
const AADHAAR = '876543219876';
const send = (a: Agent, method: string, url: string, body?: object) => {
  const r = (a.agent as any)[method](url).set('X-CSRF-Token', a.csrf);
  return method === 'get' ? r : r.send(body ?? {});
};
async function addAdmin(access: string, siteIds: string[] = []) {
  const email = `${access.toLowerCase()}-${crypto.randomUUID()}@pi.test`;
  const r = await send(owner, 'post', '/api/v1/team', { fullName: `A ${access}`, email, access, siteIds }).expect(201);
  await q('UPDATE users SET password_hash = $2 WHERE id = $1', [r.body.admin.id, await hashPassword(PASSWORD)]);
  return { id: r.body.admin.id as string, email };
}

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  base = await seedBase();
  owner = await adminAgent(app);
  const sup = await addAdmin('SUPERVISOR', [base.workplaceId]);
  const man = await addAdmin('MANAGER', [base.workplaceId]);
  const acc = await addAdmin('ACCOUNTANT');
  emp = await createEmployee({ workplaceId: base.workplaceId, supervisorId: sup.id });
  supervisor = await adminAgent(app, sup.email);
  manager = await adminAgent(app, man.email);
  accountant = await adminAgent(app, acc.email);
});
afterAll(async () => {
  await db.drop();
});

const url = (id = emp.id) => `/api/v1/employees/${id}/pay-identity`;

describe('saving and reading', () => {
  it('starts empty, paid by bank', async () => {
    expect((await owner.agent.get(url()).expect(200)).body).toMatchObject({ employeeId: emp.id, pan: null, uan: null, aadhaarLast4: null, paymentMode: 'BANK', hasBankAccount: false, bankAccountMasked: null, updatedAt: null });
  });

  it('checks formats, tidying case and spaces first', async () => {
    for (const bad of [{ pan: 'ABCDE1234' }, { uan: '12345678901' }, { esiNumber: '123456789012' }, { bankIfsc: 'HDFC1001234' }, { bankAccountNumber: '12345' }, { aadhaar: '12345' }, { paymentMode: 'UPI' }]) {
      const r = await send(owner, 'put', url(), bad).expect(400);
      expect(r.body.error.code, JSON.stringify(bad)).toBe('VALIDATION_FAILED');
    }
    const ok = (await send(owner, 'put', url(), { pan: ' abcde 1234f ', bankIfsc: 'hdfc0001234', uan: '1001 2345 6789', esiNumber: '3100123456' }).expect(200)).body;
    expect(ok).toMatchObject({ pan: 'ABCDE1234F', bankIfsc: 'HDFC0001234', uan: '100123456789', esiNumber: '3100123456', notices: [] });
  });

  it('keeps only the last 4 digits of a full Aadhaar number and says so', async () => {
    const r = (await send(owner, 'put', url(), { aadhaar: '8765 4321 9876' }).expect(200)).body;
    expect(r.aadhaarLast4).toBe('9876');
    expect(r.notices).toEqual([expect.objectContaining({ code: 'AADHAAR_TRUNCATED' })]);
    expect((await send(owner, 'put', url(), { aadhaarLast4: '9876' }).expect(200)).body.notices).toEqual([]);
    // Nowhere in the database: not the row, not the audit log.
    const row = await one(`SELECT row_to_json(pi)::text AS t FROM employee_pay_identity pi WHERE employee_id = $1`, [emp.id]);
    expect(row.t).not.toContain(AADHAAR);
    expect((await one(`SELECT count(*)::int AS n FROM audit_logs WHERE before_data::text LIKE $1 OR after_data::text LIKE $1`, [`%${AADHAAR}%`])).n).toBe(0);
  });

  it('stores the account number encrypted and shows only its last 4 digits', async () => {
    const r = (await send(owner, 'put', url(), { paymentMode: 'BANK', bankAccountHolder: 'Asha K', bankName: 'HDFC Bank', bankBranch: 'MG Road', bankAccountNumber: '5010-0427-8391' }).expect(200)).body;
    expect(r).toMatchObject({ bankAccountLast4: '8391', bankAccountMasked: 'XXXXXX8391', hasBankAccount: true, bankName: 'HDFC Bank', updatedBy: { id: base.adminId } });
    expect(JSON.stringify(r)).not.toContain(ACCOUNT);
    const stored = await one(`SELECT bank_account_enc, bank_account_last4 FROM employee_pay_identity WHERE employee_id = $1`, [emp.id]);
    expect(stored.bank_account_enc).toMatch(/^v1\./);
    expect(stored.bank_account_enc).not.toContain(ACCOUNT);
    expect((await owner.agent.get(url()).expect(200)).text).not.toContain(ACCOUNT);
    expect((await one(`SELECT count(*)::int AS n FROM audit_logs WHERE before_data::text LIKE $1 OR after_data::text LIKE $1`, [`%${ACCOUNT}%`])).n).toBe(0);
    const change = await one(`SELECT after_data FROM audit_logs WHERE action = 'pay_identity.update' AND resource_id = $1 ORDER BY created_at DESC LIMIT 1`, [emp.id]);
    expect(change.after_data).toMatchObject({ bankAccountChanged: true, bankAccountLast4: '8391' });
  });

  it('keeps what is not sent and clears what is sent as null', async () => {
    const r = (await send(owner, 'put', url(), { bankBranch: null }).expect(200)).body;
    expect(r).toMatchObject({ bankBranch: null, bankName: 'HDFC Bank', pan: 'ABCDE1234F', hasBankAccount: true });
  });

  it('reveals the full account number to owners and accountants, auditing every reveal', async () => {
    const before = (await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'pay_identity.reveal'`)).n;
    const o = await send(owner, 'post', `${url()}/reveal`, { reason: 'Salary transfer check' }).expect(200);
    expect(o.body).toEqual({ bankAccountNumber: ACCOUNT });
    expect(o.headers['cache-control']).toBe('no-store');
    expect((await send(accountant, 'post', `${url()}/reveal`).expect(200)).body.bankAccountNumber).toBe(ACCOUNT);
    const audits = await q(`SELECT actor_id, after_data, reason FROM audit_logs WHERE action = 'pay_identity.reveal' AND resource_id = $1 ORDER BY created_at`, [emp.id]);
    expect(audits).toHaveLength(before + 2);
    expect(audits[0]).toMatchObject({ actor_id: base.adminId, reason: 'Salary transfer check', after_data: { last4: '8391', found: true } });
    expect(JSON.stringify(audits)).not.toContain(ACCOUNT);
  });

  it('lets an accountant read and change them', async () => {
    await accountant.agent.get(url()).expect(200);
    expect((await send(accountant, 'put', url(), { pfNumber: 'mh/ban/0012345/000/0001234' }).expect(200)).body.pfNumber).toBe('MH/BAN/0012345/000/0001234');
  });

  it('shows an employee their own, masked, and nobody else’s', async () => {
    const token = await mobileLogin(app, emp.email);
    const mine = (await request(app).get('/api/v1/me/pay-identity').set({ Authorization: `Bearer ${token}` }).expect(200)).body;
    expect(mine).toMatchObject({ employeeId: emp.id, pan: 'ABCDE1234F', bankAccountMasked: 'XXXXXX8391', aadhaarLast4: '9876' });
    expect(mine.updatedBy).toBeUndefined();
    expect(JSON.stringify(mine)).not.toContain(ACCOUNT);
    await request(app).get(url()).set({ Authorization: `Bearer ${token}` }).expect(403);
  });
});

describe('supervisors and managers', () => {
  it('never see or change them, not even in employee details', async () => {
    for (const who of [supervisor, manager]) {
      expect((await who.agent.get(url()).expect(403)).body.error.code).toBe('OWNER_ONLY');
      expect((await send(who, 'put', url(), { pan: 'ZZZZZ9999Z' }).expect(403)).body.error.code).toBe('OWNER_ONLY');
      expect((await send(who, 'post', `${url()}/reveal`).expect(403)).body.error.code).toBe('OWNER_ONLY');
      expect((await who.agent.get('/api/v1/employees/pay-identity/status').expect(403)).body.error.code).toBe('OWNER_ONLY');
      const detail = (await who.agent.get(`/api/v1/employees/${emp.id}`).expect(200)).text;
      const list = (await who.agent.get('/api/v1/employees').expect(200)).text;
      for (const secret of ['ABCDE1234F', '8391', '9876', '100123456789', 'HDFC0001234']) {
        expect(detail).not.toContain(secret);
        expect(list).not.toContain(secret);
      }
    }
  });
});

describe('missing details', () => {
  it('lists, per employee, what is still missing, masked and paged', async () => {
    const other = await createEmployee({ workplaceId: base.workplaceId });
    const cash = await createEmployee({ workplaceId: base.workplaceId });
    await send(owner, 'put', url(cash.id), { paymentMode: 'CASH', pan: 'PQRST6789U' }).expect(200);
    const all = (await accountant.agent.get('/api/v1/employees/pay-identity/status?limit=500').expect(200)).body;
    expect(all.total).toBe(3);
    const row = (id: string) => all.items.find((r: any) => r.employeeId === id);
    expect(row(emp.id).missing).toEqual([]);
    expect(row(other.id)).toMatchObject({ hasRecord: false, paymentMode: 'BANK', missing: ['pfNumber', 'uan', 'esiNumber', 'pan', 'aadhaarLast4', 'bankAccount', 'bankIfsc', 'bankName', 'bankAccountHolder'] });
    expect(row(cash.id)).toMatchObject({ paymentMode: 'CASH', missing: ['pfNumber', 'uan', 'esiNumber', 'aadhaarLast4'] }); // no bank details needed for cash
    expect(JSON.stringify(all)).not.toContain(ACCOUNT);
    expect(JSON.stringify(all)).not.toContain('ABCDE1234F'); // no values at all, only what is missing

    const incomplete = (await owner.agent.get('/api/v1/employees/pay-identity/status?onlyMissing=true').expect(200)).body;
    expect(incomplete.items.map((r: any) => r.employeeId).sort()).toEqual([other.id, cash.id].sort());
    expect(incomplete).toMatchObject({ total: 2, incomplete: 2 });
    const panOnly = (await owner.agent.get('/api/v1/employees/pay-identity/status?onlyMissing=true&fields=pan,bankAccount').expect(200)).body;
    expect(panOnly.items).toEqual([expect.objectContaining({ employeeId: other.id, missing: ['pan', 'bankAccount'] })]);
    const page = (await owner.agent.get('/api/v1/employees/pay-identity/status?limit=1&offset=1').expect(200)).body;
    expect(page).toMatchObject({ total: 3, limit: 1, offset: 1 });
    expect(page.items).toHaveLength(1);
    await owner.agent.get('/api/v1/employees/pay-identity/status?fields=salary').expect(400);
  });
});

describe('CSV import', () => {
  it('accepts the identity columns, keeps only Aadhaar’s last 4, and fails a row with a bad format on its own', async () => {
    const r = await send(owner, 'post', '/api/v1/employees/import', {
      workplaceId: base.workplaceId,
      rows: [
        { fullName: 'Imported One', email: `imp1-${crypto.randomUUID()}@pi.test`, employeeCode: `IMP-${crypto.randomBytes(3).toString('hex')}`, pan: 'lmnop4321q', uan: '100200300400', aadhaar: '1234 5678 9012', paymentMode: 'bank', bankIfsc: 'SBIN0001234', bankAccountNumber: '00112233445566' },
        { fullName: 'Imported Two', email: `imp2-${crypto.randomUUID()}@pi.test`, employeeCode: `IMP-${crypto.randomBytes(3).toString('hex')}`, pan: 'BAD' },
        { fullName: 'Imported Three', email: `imp3-${crypto.randomUUID()}@pi.test`, employeeCode: `IMP-${crypto.randomBytes(3).toString('hex')}` },
      ],
    }).expect(200);
    expect(r.body).toMatchObject({ created: 2, failed: 1 });
    const [one1, two, three] = r.body.results;
    expect(one1.notices).toEqual([expect.objectContaining({ code: 'AADHAAR_TRUNCATED' })]);
    expect(two).toMatchObject({ ok: false, error: 'Check pan' });
    expect(three.ok).toBe(true);
    const saved = (await owner.agent.get(url(one1.id)).expect(200)).body;
    expect(saved).toMatchObject({ pan: 'LMNOP4321Q', uan: '100200300400', aadhaarLast4: '9012', bankIfsc: 'SBIN0001234', bankAccountMasked: 'XXXXXX5566' });
    expect(await one(`SELECT 1 AS x FROM employee_pay_identity WHERE employee_id = $1`, [three.id])).toBeNull(); // nothing given, nothing stored
    expect((await one(`SELECT count(*)::int AS n FROM users WHERE full_name = 'Imported Two'`)).n).toBe(0);
  });
});

describe('company isolation of the new table', () => {
  it('another company cannot read, add or change these rows, even with a careless query', async () => {
    const orgB = (await one(`INSERT INTO organizations (name) VALUES ('Bravo') RETURNING id`)).id as string;
    const b = await seedBase(orgB, `b-${crypto.randomUUID()}@pi.test`);
    const bEmp = await createEmployee({ workplaceId: b.workplaceId, orgId: orgB });
    // Careless reads see only their own company.
    expect(await withOrg(orgB, () => q(`SELECT employee_id FROM employee_pay_identity`))).toEqual([]);
    expect((await withOrg(base.orgId, () => q(`SELECT employee_id FROM employee_pay_identity`))).length).toBeGreaterThan(0);
    // Hostile writes: A's employee under B's company, B's row pointing at A's employee, changing A's rows.
    await expect(withOrg(orgB, () => q(`INSERT INTO employee_pay_identity (employee_id, org_id) VALUES ($1, $2)`, [emp.id, orgB]))).rejects.toThrow();
    await expect(withOrg(orgB, () => q(`INSERT INTO employee_pay_identity (employee_id, org_id) VALUES ($1, $2)`, [bEmp.id, base.orgId]))).rejects.toThrow();
    expect(await withOrg(orgB, () => q(`UPDATE employee_pay_identity SET pan = 'HACKD0000X' RETURNING employee_id`))).toEqual([]);
    expect(await withOrg(orgB, () => q(`DELETE FROM employee_pay_identity RETURNING employee_id`))).toEqual([]);
    // B's own row works; an administrator is not an employee and cannot have one.
    await withOrg(orgB, () => q(`INSERT INTO employee_pay_identity (employee_id, org_id, pan) VALUES ($1, $2, 'BRAVO1234B')`, [bEmp.id, orgB]));
    await expect(withOrg(orgB, () => q(`INSERT INTO employee_pay_identity (employee_id, org_id) VALUES ($1, $2)`, [b.adminId, orgB]))).rejects.toThrow();
    expect((await one(`SELECT pan FROM employee_pay_identity WHERE employee_id = $1`, [emp.id])).pan).toBe('ABCDE1234F');
    // Through the API: another company's employee id is not found.
    const bOwner = await adminAgent(app, b.adminEmail);
    await bOwner.agent.get(url()).expect(404);
    await send(bOwner, 'post', `${url()}/reveal`).expect(404);
    const bList = (await bOwner.agent.get('/api/v1/employees/pay-identity/status?status=all').expect(200)).body;
    expect(bList.items.map((r: any) => r.employeeId)).toEqual([bEmp.id]);
  });
});

describe('owners are told when someone else changes where pay goes', () => {
  const notes = (employeeId: string) => q(`SELECT recipient_id, severity, body, data FROM notifications WHERE type = 'PAY_BANK_CHANGED' AND data->>'employeeId' = $1 ORDER BY created_at`, [employeeId]);
  it("an accountant's change of account, IFSC or payment mode notifies every owner, masked; an owner's own change and other fields do not", async () => {
    const e = await createEmployee({ workplaceId: base.workplaceId });
    await send(owner, 'put', url(e.id), { bankAccountNumber: '111122223333', bankIfsc: 'HDFC0001234' }).expect(200);
    expect(await notes(e.id)).toEqual([]); // the owner's own change
    await send(accountant, 'put', url(e.id), { pan: 'ABCDE1234F', bankName: 'HDFC Bank' }).expect(200);
    expect(await notes(e.id)).toEqual([]); // not where pay goes
    await send(accountant, 'put', url(e.id), { bankAccountNumber: '999988887777', bankIfsc: 'ICIC0004321' }).expect(200);
    const [n, ...rest] = await notes(e.id);
    expect(rest).toEqual([]);
    expect(n).toMatchObject({ recipient_id: base.adminId, severity: 'WARNING', data: { employeeId: e.id, before: { bankAccountLast4: '3333', bankIfsc: 'HDFC0001234', paymentMode: 'BANK' }, after: { bankAccountLast4: '7777', bankIfsc: 'ICIC0004321', paymentMode: 'BANK' } } });
    expect(n.body).toContain('account XXXXXX3333 → XXXXXX7777');
    expect(n.body).toContain('IFSC HDFC0001234 → ICIC0004321');
    expect(JSON.stringify(n)).not.toMatch(/111122223333|999988887777/);
    // Addressed to the owner: in their inbox, not the accountant's.
    expect((await owner.agent.get('/api/v1/notifications?type=PAY_BANK_CHANGED').expect(200)).body.items.some((x: any) => x.data.employeeId === e.id)).toBe(true);
    expect((await accountant.agent.get('/api/v1/notifications?type=PAY_BANK_CHANGED').expect(200)).body.items).toEqual([]);
    await send(accountant, 'put', url(e.id), { paymentMode: 'CASH' }).expect(200);
    expect((await notes(e.id)).at(-1).body).toContain('payment mode BANK → CASH');
  });
});

describe('revealing an account number that does not decrypt', () => {
  it('is refused (DECRYPT_FAILED) and the attempt is audited', async () => {
    const e = await createEmployee({ workplaceId: base.workplaceId });
    await send(owner, 'put', url(e.id), { bankAccountNumber: '123456789012' }).expect(200);
    // Another row's value copied over: bound to the other employee, so it does not decrypt here.
    await q(`UPDATE employee_pay_identity SET bank_account_enc = (SELECT bank_account_enc FROM employee_pay_identity WHERE employee_id = $2) WHERE employee_id = $1`, [e.id, emp.id]);
    const r = await send(accountant, 'post', `${url(e.id)}/reveal`, { reason: 'Bank asked' }).expect(500);
    expect(r.body.error.code).toBe('DECRYPT_FAILED');
    expect(JSON.stringify(r.body)).not.toContain('123456789012');
    const logged = await q(`SELECT after_data, reason FROM audit_logs WHERE action = 'pay_identity.reveal' AND resource_id = $1`, [e.id]);
    expect(logged).toEqual([expect.objectContaining({ reason: 'Bank asked', after_data: expect.objectContaining({ field: 'bankAccountNumber', found: true, failed: true }) })]);
  });
});
