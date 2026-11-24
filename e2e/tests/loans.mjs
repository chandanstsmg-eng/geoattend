/**
 * Advances & loans (API-CONTRACT-LOANS): an employee asks for a loan in the app (/me/loans); their supervisor
 * approves it lowering the amount, the workplace's manager approves, the accountant gives the final approval with
 * 12% interest, a disbursement date and the first deduction month, and the EMI schedule shows; the instalment is
 * a deduction in that month's payroll. A second request (an advance at a workplace with no manager) skips the
 * manager level and is rejected; the employee sees the reason.
 */
import { apiGet, apiSend, assert, featureMissing, open, settle, skip, visible } from '../lib/harness.mjs';
import { mobileSession } from '../lib/mobile.mjs';

const listItems = (body) => body?.items ?? body?.employees ?? body?.data ?? (Array.isArray(body) ? body : []);
const dialog = (page, name) => (name ? page.getByRole('dialog', { name }) : page.getByRole('dialog')).last();
const toast = (page, text) => page.getByText(text).first().waitFor({ timeout: 20_000 });
const ist = () => new Date(Date.now() + 5.5 * 3600_000).toISOString();
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.011;
/** EMI on a reducing balance, rounded to the paisa (the contract's formula). */
export const emiOf = (p, rate, n) => {
  const r = rate / 12 / 100;
  return Math.round((r ? (p * r * (1 + r) ** n) / ((1 + r) ** n - 1) : p / n) * 100) / 100;
};

/** Opens /loans, the "Waiting for me" list, and the row of `name`; returns the drawer. */
async function openRequest(page, name, { tab = 'Waiting for me' } = {}) {
  await open(page, '/loans', { heading: 'Advances & loans' });
  if (tab !== 'Waiting for me') await page.getByRole('tab', { name: tab }).click();
  await settle(page, 5000);
  const row = page.locator(`tr[aria-label^="${name}, "]`).first();
  await row.waitFor({ timeout: 20_000 });
  await row.click();
  const drawer = dialog(page, 'Advance / loan request');
  await drawer.waitFor({ timeout: 15_000 });
  await drawer.getByRole('heading', { name: 'Approval chain' }).waitFor({ timeout: 20_000 });
  return drawer;
}

export default function loanFlows(suite, run) {
  const L = () => (suite.data.loans ??= { ok: true });
  const need = (what) => {
    const l = L();
    if (l.missing) featureMissing('advances & loans');
    if (!l.a) skip(`no loan request (${what})`);
    return l;
  };

  suite.flow('loans: employees ask in the app (/me/loans): a loan and an advance, with an EMI preview', 'employee', async (t) => {
    const r0 = suite.data.rel;
    if (!r0?.manager || !r0?.accountant) skip('no manager / accountant (roles flow did not run)');
    const l = L();
    // Loan A: in the supervisor's team at the manager's workplace. Advance B: at a workplace with no manager.
    const candA = r0.siteEmployees.filter((e) => e.supervisorId === r0.supervisorId && e.id !== r0.identity?.employeeId);
    const owner = await suite.page('owner');
    const all = listItems((await apiGet(owner, '/employees?limit=500&status=active')).body);
    await owner.close();
    const candB = all.filter((e) => e.workplace_id && e.workplace_id !== r0.site.id && e.supervisor_id && /@sample\.test$/.test(e.email));
    assert(candA.length && candB.length, `no candidates: A ${candA.length}, B ${candB.length}`);
    const a = await mobileSession(suite, candA[0].email);
    const probe = await a.get('/me/loans');
    if (probe.status === 404) {
      l.missing = true;
      featureMissing('advances & loans (GET /me/loans → 404)');
    }
    assert(probe.status === 200, `GET /me/loans → ${probe.status} ${JSON.stringify(probe.body?.error ?? '')}`);
    const pv = await a.send('POST', '/me/loans/emi-preview', { amount: 100000, annualRate: 12, instalments: 12 });
    assert(pv.status === 200 && near(pv.body?.emi, 8884.88) && pv.body?.schedule?.length === 12, `EMI preview 1,00,000 at 12% × 12 → ${pv.status} emi ${pv.body?.emi} (contract: 8,884.88), ${pv.body?.schedule?.length} rows`);
    const reqA = await a.send('POST', '/me/loans', { type: 'LOAN', amount: 60000, instalments: 12, reason: `E2E ${run.tag}: two-wheeler for site visits` });
    assert(reqA.status === 201, `POST /me/loans → ${reqA.status} ${JSON.stringify(reqA.body?.error ?? reqA.body)}`);
    assert(reqA.body.status === 'PENDING' && reqA.body.stage === 'SUPERVISOR', `new loan: ${reqA.body.status} at ${reqA.body.stage}`);
    l.a = { id: reqA.body.id, name: candA[0].name, email: candA[0].email, employeeId: candA[0].id };
    const bEmp = candB[0];
    const b = await mobileSession(suite, bEmp.email);
    const reqB = await b.send('POST', '/me/loans', { type: 'ADVANCE', amount: 8000, instalments: 2, reason: `E2E ${run.tag}: school fees` });
    assert(reqB.status === 201, `POST /me/loans (advance) → ${reqB.status} ${JSON.stringify(reqB.body?.error ?? reqB.body)}`);
    l.b = { id: reqB.body.id, name: bEmp.full_name, email: bEmp.email, employeeId: bEmp.id, workplace: bEmp.workplace_name, stage: reqB.body.stage };
    const bad = await a.send('POST', '/me/loans', { type: 'ADVANCE', amount: 5000, instalments: 6, reason: 'too many instalments' });
    assert(bad.status === 400, `an advance in 6 instalments → ${bad.status} (expected 400)`);
    const mine = await a.get('/me/loans');
    assert(listItems(mine.body).some((x) => x.id === l.a.id) && !listItems(mine.body).some((x) => x.id === l.b.id), 'GET /me/loans does not list exactly the employee’s own requests');
    t.note(`loan ${l.a.id.slice(0, 8)} by ${l.a.name} (60,000 × 12, at ${reqA.body.stage}); advance ${l.b.id.slice(0, 8)} by ${l.b.name} at ${l.b.workplace} (8,000 × 2, at ${l.b.stage}); preview EMI ${pv.body.emi}`);
  });

  suite.flow('loans: supervisor approves at their step, lowering the amount', 'supervisor', async (t) => {
    const l = need('employee flow');
    const page = await t.page();
    const drawer = await openRequest(page, l.a.name);
    const decide = drawer.locator('section').filter({ has: page.getByRole('heading', { name: /^Your decision \(supervisor step\)$/ }) });
    await decide.waitFor({ timeout: 15_000 });
    await decide.getByLabel('Amount (₹)').fill('50000');
    await t.shot(page, 'decide');
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/loans/${l.a.id}/approve`), { timeout: 20_000 }),
      decide.getByRole('button', { name: 'Approve', exact: true }).click(),
    ]);
    const body = await resp.json().catch(() => null);
    assert(resp.status() === 200, `approve (supervisor) → ${resp.status()} ${JSON.stringify(body?.error ?? body)}`);
    await toast(page, 'Approved and sent to the next step');
    assert(body.stage === 'MANAGER' && body.amount === 50000 && body.requestedAmount === 60000, `after the supervisor: stage ${body.stage}, amount ${body.amount} (asked ${body.requestedAmount})`);
    await drawer.getByText(/Supervisor — approved/).first().waitFor({ timeout: 10_000 });
    // Not their step any more; the other workplace's request is out of their scope
    const again = await apiSend(page, 'POST', `/loans/${l.a.id}/approve`, {});
    assert(again.status === 403 && again.body?.error?.code === 'NOT_YOUR_STEP', `supervisor approving at the manager step → ${again.status} ${again.body?.error?.code}`);
    const other = await apiGet(page, `/loans/${l.b.id}`);
    assert(other.status === 404, `supervisor GET another workplace's request → ${other.status} (expected 404)`);
    t.note(`approved at 50,000 (asked 60,000); now at ${body.stage}; again → 403 NOT_YOUR_STEP; other workplace → 404`);
    await t.shot(page, 'approved');
  });

  suite.flow('loans: manager approves at the manager step', 'manager', async (t) => {
    const l = need('employee flow');
    const page = await t.page();
    const drawer = await openRequest(page, l.a.name);
    const decide = drawer.locator('section').filter({ has: page.getByRole('heading', { name: /^Your decision \(manager step\)$/ }) });
    await decide.waitFor({ timeout: 15_000 });
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/loans/${l.a.id}/approve`), { timeout: 20_000 }),
      decide.getByRole('button', { name: 'Approve', exact: true }).click(),
    ]);
    const body = await resp.json().catch(() => null);
    assert(resp.status() === 200 && body.stage === 'ACCOUNTANT', `approve (manager) → ${resp.status()} stage ${body?.stage} ${JSON.stringify(body?.error ?? '')}`);
    await toast(page, 'Approved and sent to the next step');
    const other = await apiGet(page, `/loans/${l.b.id}`);
    assert(other.status === 404, `manager GET a request of another workplace → ${other.status} (expected 404)`);
    const terms = await apiSend(page, 'POST', `/loans/${l.a.id}/approve`, { annualRate: 5 });
    assert(terms.status === 403 || terms.status === 400, `manager sending terms → ${terms.status}`);
    await t.shot(page, 'approved');
  });

  suite.flow('loans: accountant sets 12% interest, disbursement and first deduction month; EMI schedule shown', 'accountant', async (t) => {
    const l = need('employee flow');
    const page = await t.page();
    const drawer = await openRequest(page, l.a.name);
    const decide = drawer.locator('section').filter({ has: page.getByRole('heading', { name: 'Final approval', exact: true }) });
    await decide.waitFor({ timeout: 15_000 });
    const today = ist().slice(0, 10);
    const month = today.slice(0, 7);
    await decide.getByLabel(/^Interest/).fill('12');
    await decide.getByLabel('Disbursement date').fill(today);
    await decide.getByLabel('First deduction month').fill(month);
    const preview = decide.getByRole('region', { name: 'Repayment schedule preview' });
    await preview.waitFor({ timeout: 15_000 });
    await page.waitForFunction((el) => el.querySelectorAll('tbody tr').length === 12, await preview.elementHandle(), { timeout: 15_000 });
    const emi = emiOf(50000, 12, 12);
    const emiText = emi.toLocaleString('en-IN', { minimumFractionDigits: 2 });
    // The preview first shows the default rate's schedule; wait for the one at 12 %.
    const shown = await page.waitForFunction(([el, s]) => (el.textContent ?? '').includes(s), [await decide.elementHandle(), emiText], { timeout: 15_000 }).then(() => true).catch(() => false);
    const pvText = ((await decide.textContent()) ?? '').replace(/\s+/g, ' ');
    assert(shown, `the preview does not show the EMI ₹${emiText}: ${pvText.slice(0, 400)}`);
    await t.shot(page, 'final');
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/loans/${l.a.id}/approve`), { timeout: 20_000 }),
      decide.getByRole('button', { name: 'Approve and set terms' }).click(),
    ]);
    const body = await resp.json().catch(() => null);
    assert(resp.status() === 200, `final approval → ${resp.status()} ${JSON.stringify(body?.error ?? body)}`);
    await toast(page, 'Approved — the employee is told');
    const bad = [];
    if (body.status !== 'ACTIVE') bad.push(`status ${body.status}`);
    if (body.annualRate !== 12) bad.push(`rate ${body.annualRate}`);
    if (!near(body.emi, emi)) bad.push(`emi ${body.emi} ≠ ${emi}`);
    if (body.firstDeductionMonth !== month) bad.push(`first month ${body.firstDeductionMonth}`);
    if (body.disbursedOn !== today) bad.push(`disbursed ${body.disbursedOn}`);
    if (body.schedule?.length !== 12) bad.push(`${body.schedule?.length} schedule rows`);
    const principal = (body.schedule ?? []).reduce((s, r) => s + Number(r.principal), 0);
    if (!near(principal, 50000)) bad.push(`schedule principal sums to ${principal}`);
    assert(!bad.length, `the approved loan: ${bad.join(', ')}`);
    const sched = drawer.getByRole('region', { name: `Repayment schedule for ${l.a.name}` });
    await sched.waitFor({ timeout: 15_000 });
    const rows = await sched.locator('tbody tr').count();
    assert(rows === 12, `the drawer's repayment schedule has ${rows} rows`);
    for (const s of ['Supervisor — approved', 'Manager — approved', 'Accountant — approved']) await drawer.getByText(s).first().waitFor({ timeout: 5000 });
    l.a.emi = body.emi;
    l.a.month = month;
    l.a.first = body.schedule[0];
    // The employee sees it in the app
    const me = await mobileSession(suite, l.a.email);
    const mine = await me.get(`/me/loans/${l.a.id}`);
    assert(mine.status === 200 && mine.body.status === 'ACTIVE' && near(mine.body.emi, emi) && mine.body.steps?.some((s) => s.action === 'APPROVED'), `employee GET /me/loans/:id → ${mine.status} ${mine.body?.status} emi ${mine.body?.emi}`);
    t.note(`ACTIVE: 50,000 at 12% × 12, EMI ${body.emi}, first deduction ${month}, ${rows} schedule rows; first instalment ${JSON.stringify(body.schedule[0])}`);
    await t.shot(page, 'schedule');
  });

  suite.flow('loans: the first instalment is a deduction in that month’s payroll (draft)', 'accountant', async (t) => {
    const l = need('employee flow');
    if (!l.a.emi) skip('the loan was not approved');
    const page = await t.page();
    const reg = await apiGet(page, `/payroll/${l.a.month}/register`);
    assert(reg.status === 200, `GET register → ${reg.status}`);
    const row = (reg.body.rows ?? []).find((r) => r.employeeId === l.a.employeeId);
    assert(row, `${l.a.name} is not in the ${l.a.month} register`);
    assert(near(row.loans ?? 0, l.a.first.emi), `${l.a.name}'s register row: loans ${row.loans} (expected the first EMI ${l.a.first.emi}); deductions ${JSON.stringify(row.deductions)}`);
    assert(Number(row.deductions.total) + 0.01 >= Number(row.loans), `deductions.total ${row.deductions.total} does not include the loan EMI ${row.loans}`);
    assert(Number(reg.body.totals.loans) + 0.01 >= Number(row.loans), `totals.loans ${reg.body.totals.loans}`);
    const live = await apiGet(page, `/payroll/${l.a.month}`);
    const lr = (live.body?.rows ?? []).find((r) => r.employee?.id === l.a.employeeId);
    const lines = lr?.result?.loans ?? lr?.lines?.loans ?? lr?.result?.lines?.loans;
    if (lines) assert(lines.some((x) => x.loanId === l.a.id && near(x.amount, l.a.first.emi)), `live row loans ${JSON.stringify(lines)}`);
    t.note(`${l.a.month} draft: ${l.a.name} loans ${row.loans}, deductions total ${row.deductions.total}, net ${row.netPay}${lines ? `; live lines ${JSON.stringify(lines).slice(0, 160)}` : ''}`);
  });

  suite.flow('loans: the instalment on the approved payslip', 'accountant', async (t) => {
    const l = need('employee flow');
    if (!l.a.emi) skip('the loan was not approved');
    const page = await t.page();
    const m = await apiGet(page, `/payroll/${l.a.month}`);
    if (!m.body?.approval?.ended) skip(`the first deduction month ${l.a.month} has not ended, so it cannot be approved yet (from ${m.body?.approval?.approvableFrom ?? 'the 1st of next month'}); the deduction was checked on the draft`);
    const slip = (m.body.rows ?? []).find((r) => r.employee?.id === l.a.employeeId)?.payslipId;
    if (!slip) skip(`${l.a.month} is not approved`);
    const p = await apiGet(page, `/payroll/payslips/${slip}`);
    const loans = p.body?.lines?.loans ?? p.body?.data?.lines?.loans;
    assert(loans?.some((x) => x.loanId === l.a.id), `payslip lines.loans ${JSON.stringify(loans)}`);
  });

  suite.flow('loans: a level with nobody is skipped; the accountant rejects; the employee sees the reason', 'accountant', async (t) => {
    const l = need('employee flow');
    if (!l.b) skip('no second request');
    const page = await t.page();
    // The supervisor step of B is not ours: the owner acts there (owners may act at any step)
    const owner = await suite.page('owner');
    let det;
    try {
      const sup = await apiSend(owner, 'POST', `/loans/${l.b.id}/approve`, { comment: 'E2E: owner at the supervisor step' });
      assert(sup.status === 200, `owner approving at the supervisor step → ${sup.status} ${JSON.stringify(sup.body?.error ?? '')}`);
      det = sup.body;
    } finally {
      await owner.close();
    }
    assert(det.stage === 'ACCOUNTANT', `after the supervisor step the advance is at ${det.stage} (no manager at ${l.b.workplace}: expected ACCOUNTANT)`);
    const skipped = (det.steps ?? []).find((s) => s.action === 'SKIPPED' && s.stage === 'MANAGER');
    assert(skipped, `no SKIPPED manager step: ${JSON.stringify((det.steps ?? []).map((s) => `${s.stage}:${s.action}`))}`);
    const drawer = await openRequest(page, l.b.name);
    await drawer.getByText(/Manager — skipped/).first().waitFor({ timeout: 10_000 });
    const decide = drawer.locator('section').filter({ has: page.getByRole('heading', { name: 'Final approval', exact: true }) });
    await decide.getByRole('button', { name: 'Reject', exact: true }).click();
    const d = dialog(page, 'Reject this request');
    const reason = `E2E ${run.tag}: an advance was paid last month`;
    await d.getByLabel(/Reason/).fill(reason);
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/loans/${l.b.id}/reject`), { timeout: 20_000 }),
      d.getByRole('button', { name: 'Reject', exact: true }).click(),
    ]);
    assert(resp.status() === 200, `reject → ${resp.status()} ${await resp.text()}`);
    await toast(page, 'Rejected — the employee is told');
    await drawer.getByText(reason).first().waitFor({ timeout: 10_000 });
    await t.shot(page, 'rejected');
    const me = await mobileSession(suite, l.b.email);
    const mine = await me.get(`/me/loans/${l.b.id}`);
    assert(mine.status === 200 && mine.body.status === 'REJECTED' && mine.body.rejection?.reason === reason, `employee GET /me/loans/:id → ${mine.status} ${mine.body?.status} ${JSON.stringify(mine.body?.rejection)}`);
    const again = await apiSend(page, 'POST', `/loans/${l.b.id}/approve`, {});
    assert(again.status === 409, `approving a rejected request → ${again.status} (expected 409 LOAN_NOT_PENDING)`);
    t.note(`advance of ${l.b.name}: SUPERVISOR (owner) → MANAGER skipped → ACCOUNTANT rejected "${reason}"; the employee sees REJECTED with the reason`);
  });

  suite.flow('loans: supervisor and manager can open the page; owner-only controls refused', 'manager', async (t) => {
    const l = need('employee flow');
    const page = await t.page();
    await open(page, '/loans', { heading: 'Advances & loans' });
    const res = [];
    for (const [m, p, body] of [
      ['GET', '/loans/settings'],
      ['PUT', '/loans/settings', { defaultAnnualRate: 1 }],
      ['POST', `/loans/${l.a.id}/repayment`, { amount: 10 }],
      ['POST', `/loans/${l.a.id}/cancel`, { reason: 'not allowed' }],
    ]) {
      const x = m === 'GET' ? await apiGet(page, p) : await apiSend(page, m, p, body);
      res.push(`${m} ${p} → ${x.status} ${x.body?.error?.code ?? ''}`);
      assert(x.status === 403, `manager ${m} ${p} → ${x.status} (expected 403)`);
    }
    assert(!(await visible(page.getByRole('heading', { name: 'Accountant actions' }), 500)), 'the manager sees accountant actions');
    t.note(res.join('; '));
  });
}
