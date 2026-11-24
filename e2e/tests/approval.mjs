/**
 * Payroll approval workflow (API-CONTRACT-APPR): with an active accountant, last month goes
 * reopen (owner) → send (accountant) → reject with a reason (owner) → send again (accountant) → approve (owner)
 * → process (accountant) → paid (accountant). Salary sheet and register files are refused (409 NOT_APPROVED)
 * until approval and download after; the employee sees the payslip through /me only once processed.
 */
import { apiGet, apiSend, assert, describeFailures, downloadEveryMenu, open, settle, skip, validateFile, visible } from '../lib/harness.mjs';
import { mobileSession } from '../lib/mobile.mjs';
import { pdfText } from '../lib/files.mjs';
import { maskProblems } from './payident.mjs';
import fs from 'node:fs';
import path from 'node:path';

const dialog = (page, name) => (name ? page.getByRole('dialog', { name }) : page.getByRole('dialog')).last();
const toast = (page, text) => page.getByText(text).first().waitFor({ timeout: 30_000 });
const prevMonth = () => {
  const d = new Date(Date.now() + 5.5 * 3600_000);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};
const statusBar = (page) => page.locator('section[aria-label^="Payroll status for"]').first();
const FILES = (m) => [`/payroll/${m}/salary.csv`, `/payroll/${m}/salary.csv?format=xlsx`, `/payroll/${m}/salary.csv?format=pdf`, `/payroll/${m}/register?format=xlsx`, `/payroll/${m}/register?format=pdf`];

async function openMonth(page, m) {
  await open(page, `/payroll?month=${m}`, { heading: 'Payroll' });
  if (await visible(page.getByText('Payroll is not part of this release'), 800)) skip('payroll is switched off on this server');
  await page.waitForFunction((mm) => document.querySelector('input[aria-label="Month"]')?.value === mm, m, { timeout: 15_000 });
  await statusBar(page).waitFor({ timeout: 20_000 });
  await settle(page, 6000);
}
async function workflow(page, m) {
  const r = await apiGet(page, `/payroll/${m}`);
  assert(r.status === 200, `GET /payroll/${m} → ${r.status}`);
  return r.body.workflow;
}
async function waitState(page, m, state, ms = 20_000) {
  const end = Date.now() + ms;
  let w;
  while (Date.now() < end) {
    w = await workflow(page, m);
    if (w?.state === state) return w;
    await page.waitForTimeout(500);
  }
  throw new Error(`${m} is ${w?.state}, expected ${state}`);
}
/** Every salary sheet / register file: their HTTP statuses (and codes). */
async function fileStatuses(page, m) {
  const out = [];
  for (const p of FILES(m)) {
    const r = await page.request.get(`/api/v1${p}`, { failOnStatusCode: false });
    let code = '';
    if (r.status() >= 400) code = (await r.json().catch(() => null))?.error?.code ?? '';
    out.push({ p, status: r.status(), code, type: r.headers()['content-type'] ?? '', body: r.status() === 200 ? await r.body() : null });
  }
  return out;
}

export default function approvalFlows(suite, run) {
  const A = () => (suite.data.appr ??= { m: prevMonth(), ok: true });
  const need = (step) => {
    const a = A();
    if (!suite.data.rel?.accountant) skip('no accountant (roles flow did not run)');
    if (!a.ok) skip(`an earlier approval step failed (${a.failed})`);
    return a;
  };
  const step = (name, role, fn, opts) =>
    suite.flow(name, role, async (t) => {
      const a = need(name);
      try {
        await fn(t, a);
      } catch (e) {
        if (e?.name !== 'Skip') Object.assign(a, { ok: false, failed: name });
        throw e;
      }
    }, opts);

  step('approval: owner reopens last month; with an accountant there is no direct approval', 'owner', async (t, a) => {
    const page = await t.page();
    await openMonth(page, a.m);
    let w = await workflow(page, a.m);
    t.note(`${a.m} starts as ${w.state}`);
    if (['APPROVED', 'PROCESSED', 'PAID'].includes(w.state)) {
      await statusBar(page).getByRole('button', { name: 'Reopen', exact: true }).click();
      const d = dialog(page, /^Reopen /);
      await d.getByLabel(/Reason/).fill(`E2E ${run.tag}: reopen to test the approval workflow`);
      await d.getByRole('button', { name: 'Reopen month' }).click();
      await toast(page, 'Month reopened');
      w = await waitState(page, a.m, 'DRAFT');
    }
    assert(w.state === 'DRAFT' || w.state === 'REJECTED', `${a.m} is ${w.state} after reopening`);
    assert(w.accountantRequired === true, `workflow.accountantRequired is ${w.accountantRequired} with an active accountant`);
    // Open days block sending; the owner confirms them (Daily close API, as the Overview does).
    const un = await apiGet(page, `/insights/unconfirmed?month=${a.m}`);
    for (const day of un.body?.days ?? []) {
      const r = await apiSend(page, 'POST', '/insights/day/close', { date: day, note: 'E2E daily close' });
      assert(r.status < 300, `closing ${day} → ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
    await openMonth(page, a.m);
    const bar = statusBar(page);
    assert(!(await visible(bar.getByRole('button', { name: 'Approve month' }), 1500)), 'the owner is offered "Approve month" (direct) although the company has an accountant');
    assert(await visible(bar.getByRole('button', { name: 'Send for approval' }), 3000), 'the owner has no "Send for approval" on a draft month');
    const direct = await apiSend(page, 'POST', `/payroll/${a.m}/approve`, {});
    assert(direct.status === 409 && direct.body?.error?.code === 'NO_PENDING_REQUEST', `direct approval with an accountant → ${direct.status} ${direct.body?.error?.code}`);
    t.note(`reopened; ${(un.body?.days ?? []).length} day(s) confirmed; direct approve → 409 NO_PENDING_REQUEST`);
    await t.shot(page, 'draft');
  });

  step('approval: accountant sends last month; salary files refused (409 NOT_APPROVED) before approval', 'accountant', async (t, a) => {
    const page = await t.page();
    await openMonth(page, a.m);
    const bar = statusBar(page);
    await bar.getByText('Draft – not approved').first().waitFor({ timeout: 15_000 });
    // Export is locked in the UI and refused by the API in every format
    const exportBtn = page.locator('main').getByRole('button', { name: 'Export', exact: true }).first();
    assert(await exportBtn.isDisabled(), 'the payroll Export menu is enabled for a draft month');
    const before = await fileStatuses(page, a.m);
    const wrong = before.filter((f) => f.status !== 409 || f.code !== 'NOT_APPROVED');
    assert(!wrong.length, `draft month files not refused:\n${wrong.map((f) => `${f.p} → ${f.status} ${f.code}`).join('\n')}`);
    t.note(`before approval: ${before.map((f) => `${f.p.replace(`/payroll/${a.m}/`, '')} → ${f.status} ${f.code}`).join(', ')}`);
    // A reimbursement on the month, so the reimbursement report has a line once the month is official
    const id = suite.data.rel?.identity;
    if (id) {
      const adj = await apiSend(page, 'POST', '/payroll/adjustments', { employeeId: id.employeeId, month: a.m, kind: 'REIMBURSEMENT', amount: 1250, note: `E2E fuel ${run.tag}` });
      assert(adj.status < 300, `accountant adds a reimbursement → ${adj.status} ${JSON.stringify(adj.body?.error ?? '')}`);
      a.reimbursement = { note: `E2E fuel ${run.tag}`, amount: 1250 };
      await openMonth(page, a.m);
    }
    await bar.getByRole('button', { name: 'Send for approval' }).click();
    const d = dialog(page, /^Send .* for approval\?$/);
    await d.waitFor({ timeout: 10_000 });
    const dtext = ((await d.textContent()) ?? '').replace(/\s+/g, ' ');
    assert(/Employees paid/.test(dtext) && /Net pay/.test(dtext), `the send dialog shows no totals: ${dtext.slice(0, 200)}`);
    await d.getByLabel(/Note for the owner/).fill(`E2E ${run.tag}: first request`);
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/payroll/${a.m}/request-approval`), { timeout: 30_000 }),
      d.getByRole('button', { name: 'Send for approval' }).click(),
    ]);
    const body = await resp.json().catch(() => null);
    assert(resp.status() === 201 || resp.status() === 200, `request-approval → ${resp.status()} ${JSON.stringify(body?.error ?? body)}`);
    await toast(page, 'Sent to the owner for approval');
    await bar.getByText('Waiting for the owner').first().waitFor({ timeout: 15_000 });
    assert(!(await visible(bar.getByRole('button', { name: 'Approve', exact: true }), 500)), 'the accountant is offered Approve');
    const w = await waitState(page, a.m, 'PENDING_APPROVAL');
    a.firstRequest = w.request?.id;
    t.note(`sent: request ${w.request?.id} by ${w.request?.by?.fullName}, snapshot ${JSON.stringify(w.request?.snapshot)}`);
    await t.shot(page, 'sent');
  });

  step('approval: owner rejects with a reason', 'owner', async (t, a) => {
    const page = await t.page();
    await openMonth(page, a.m);
    const bar = statusBar(page);
    await bar.getByText('Waiting for the owner').first().waitFor({ timeout: 15_000 });
    await bar.getByRole('button', { name: 'Reject', exact: true }).click();
    const d = dialog(page, /^Send .* back\?$/);
    a.reason = `E2E ${run.tag}: check the overtime of the night shift`;
    await d.getByLabel(/Reason/).fill(a.reason);
    await d.getByRole('button', { name: 'Reject and send back' }).click();
    await toast(page, 'Sent back with your reason');
    const w = await waitState(page, a.m, 'REJECTED');
    assert(w.decision?.reason === a.reason, `decision reason ${JSON.stringify(w.decision)}`);
    await t.shot(page, 'rejected');
  });

  step('approval: accountant sees the reason and sends the month again', 'accountant', async (t, a) => {
    const page = await t.page();
    await openMonth(page, a.m);
    const bar = statusBar(page);
    if (!a.reason) skip('the owner did not send the month back in this run');
    await bar.getByText(a.reason).first().waitFor({ timeout: 15_000 });
    await bar.getByText('Sent back – draft').first().waitFor({ timeout: 5000 });
    await bar.getByRole('button', { name: 'Send again for approval' }).click();
    const d = dialog(page, /^Send .* for approval\?$/);
    await d.getByLabel(/Note for the owner/).fill(`E2E ${run.tag}: night shift overtime checked`);
    await d.getByRole('button', { name: 'Send for approval' }).click();
    await toast(page, 'Sent to the owner for approval');
    const w = await waitState(page, a.m, 'PENDING_APPROVAL');
    assert(w.request?.id && w.request.id !== a.firstRequest, `the second request has the same id as the first (${w.request?.id})`);
    await t.shot(page, 'resent');
  });

  step('approval: owner approves; salary sheet and register download in every format after approval', 'owner', async (t, a) => {
    const page = await t.page();
    await openMonth(page, a.m);
    const bar = statusBar(page);
    await bar.getByRole('button', { name: 'Approve', exact: true }).click();
    const d = dialog(page, /^Approve payroll for /);
    await d.waitFor({ timeout: 10_000 });
    const dtext = ((await d.textContent()) ?? '').replace(/\s+/g, ' ');
    assert(dtext.includes(`Sent by ${suite.data.rel.accountant.name}`), `the approval dialog does not name the accountant: ${dtext.slice(0, 200)}`);
    assert(dtext.includes('night shift overtime checked'), 'the approval dialog does not show the request note');
    await t.shot(page, 'approve-dialog');
    await d.getByRole('button', { name: 'Approve and lock month' }).click();
    const outcome = await Promise.race([
      page.getByText('Payroll approved and locked').first().waitFor({ timeout: 30_000 }).then(() => 'ok'),
      d.locator('[role="alert"]').filter({ hasText: /\S{4,}/ }).first().waitFor({ timeout: 30_000 }).then(() => 'error'),
    ]);
    if (outcome === 'error') throw new Error(`approving ${a.m}: ${await d.locator('[role="alert"]').first().textContent()}`);
    await waitState(page, a.m, 'APPROVED');
    const after = await fileStatuses(page, a.m);
    const notes = [];
    const wrong = [];
    for (const f of after) {
      if (f.status !== 200) {
        wrong.push(`${f.p} → ${f.status} ${f.code}`);
        continue;
      }
      const kind = /format=xlsx/.test(f.p) ? 'xlsx' : /format=pdf/.test(f.p) ? 'pdf' : 'csv';
      const file = path.join(suite.outDir, 'downloads', `approved-${a.m}-${path.basename(f.p).replace(/\W+/g, '-')}.${kind}`);
      fs.writeFileSync(file, f.body);
      try {
        notes.push(`${f.p.replace(`/payroll/${a.m}/`, '')}: ${await validateFile(suite, file, kind)} [${f.type}]`);
      } catch (e) {
        wrong.push(`${f.p}: ${e.message}`);
      }
    }
    for (const n of notes) t.note(n);
    assert(!wrong.length, `approved month files:\n${wrong.join('\n')}`);
    // And through the page's Export menu
    await openMonth(page, a.m);
    const ex = await downloadEveryMenu(suite, page, page.locator('main'), `approved-${a.m}`);
    for (const x of ex.done) t.note(`menu: ${x}`);
    assert(ex.done.some((x) => /Salary sheet/.test(x)) && ex.done.some((x) => /Payroll register/.test(x)), `Export menu after approval: ${ex.done.join('; ')}`);
    assert(!ex.failures.length, `Export menu downloads failed:\n${describeFailures(ex.failures)}`);
    // The employee's payslip id of this month, for the /me checks
    const reg = await apiGet(page, `/payroll/${a.m}/register`);
    const id = suite.data.rel?.identity;
    const row = (reg.body?.rows ?? []).find((r) => r.employeeId === id?.employeeId) ?? (reg.body?.rows ?? []).find((r) => r.payslipId);
    a.slip = row ? { id: row.payslipId, employeeId: row.employeeId, name: row.fullName } : null;
    await t.shot(page, 'approved');
  }, { timeout: 300_000 });

  step('approval: employee does not see the payslip until the accountant processes; then sees it via /me', 'accountant', async (t, a) => {
    if (!a.slip) skip('no payslip in the approved month');
    // The employee's sign-in email
    const page = await t.page();
    const emp = await apiGet(page, `/employees/${a.slip.employeeId}`);
    const email = emp.body?.email ?? emp.body?.employee?.email;
    assert(email, `no email for ${a.slip.name}`);
    const me = await mobileSession(suite, email);
    const listed = async () => ((await me.get('/me/earnings')).body?.payslips ?? []).some((p) => p.month === a.m || p.id === a.slip.id);
    const e1 = await me.get('/me/earnings');
    assert(e1.status === 200, `GET /me/earnings → ${e1.status}`);
    assert(!(await listed()), `${a.m} is in ${email}'s /me/earnings before processing`);
    const p1 = await me.get(`/me/payslips/${a.slip.id}`);
    assert(p1.status === 404, `GET /me/payslips/:id before processing → ${p1.status} (expected 404)`);
    // Process (accountant)
    await openMonth(page, a.m);
    const bar = statusBar(page);
    await bar.getByText('Approved', { exact: true }).first().waitFor({ timeout: 10_000 });
    await bar.getByRole('button', { name: 'Process payroll' }).click();
    const d = dialog(page, /^Process payroll for /);
    await d.getByRole('button', { name: 'Process payroll' }).click();
    await toast(page, 'Payroll processed: payslips published to employees');
    await waitState(page, a.m, 'PROCESSED');
    assert(await listed(), `${a.m} is not in ${email}'s /me/earnings after processing`);
    const p2 = await me.get(`/me/payslips/${a.slip.id}`);
    assert(p2.status === 200, `GET /me/payslips/:id after processing → ${p2.status}`);
    const pdf = await me.raw(`/me/payslips/${a.slip.id}?format=pdf`);
    assert(pdf.status === 200, `GET /me/payslips/:id?format=pdf → ${pdf.status}`);
    const file = path.join(suite.outDir, 'downloads', `me-payslip-${a.m}.pdf`);
    fs.writeFileSync(file, Buffer.from(await pdf.arrayBuffer()));
    const info = await validateFile(suite, file, 'pdf');
    const id = suite.data.rel?.identity;
    if (id && id.employeeId === a.slip.employeeId) {
      const { text } = await pdfText(file);
      const problems = maskProblems(text, id, 'the employee’s own payslip PDF');
      if (!text.replace(/\s+/g, ' ').includes(`XXXX XXXX ${id.aadhaarLast4}`)) problems.push('the employee’s payslip PDF lacks the masked Aadhaar');
      assert(!problems.length, problems.join('\n'));
    }
    t.note(`${email}: before processing not listed and 404; after: listed, JSON 200, PDF ${info}`);
    await t.shot(page, 'processed');
  });

  step('approval: accountant marks the month paid; history shows every step', 'accountant', async (t, a) => {
    const page = await t.page();
    await openMonth(page, a.m);
    const bar = statusBar(page);
    await bar.getByRole('button', { name: 'Mark as paid' }).click();
    const d = dialog(page, /^Mark .* as paid\?$/);
    await d.getByRole('button', { name: 'Mark as paid' }).click();
    await toast(page, 'Marked as paid');
    const w = await waitState(page, a.m, 'PAID');
    assert(w.paid?.by?.fullName === suite.data.rel.accountant.name, `paid by ${JSON.stringify(w.paid?.by)}`);
    const h = await apiGet(page, `/payroll/${a.m}/history?view=steps`);
    const steps = h.body?.steps ?? [];
    const lastReopen = steps.map((s) => s.action).lastIndexOf('REOPENED');
    const seq = steps.slice(lastReopen + 1).map((s) => s.action).filter((x) => x !== 'REQUEST_REPLACED');
    assert(JSON.stringify(seq) === JSON.stringify(['REQUESTED', 'REJECTED', 'REQUESTED', 'APPROVED', 'PROCESSED', 'PAID']), `history after the reopen: ${seq.join(' → ')}`);
    await page.getByRole('heading', { name: /^History of / }).first().scrollIntoViewIfNeeded();
    await page.getByText('Sent back').first().waitFor({ timeout: 10_000 });
    a.paid = true;
    t.note(`history: ${seq.join(' → ')}`);
    await t.shot(page, 'paid');
  });
}
