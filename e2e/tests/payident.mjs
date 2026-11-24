/**
 * Pay identity (API-CONTRACT-CORE §2–3): the owner fills an employee's PF number, UAN, ESI, PAN, Aadhaar (a typed
 * 12-digit number keeps only its last 4) and bank details in the employee drawer; Reveal shows the full account
 * number and is audited; supervisors and managers never see any of it. Company payslip details are saved and
 * appear on payslips (JSON and PDF), with Aadhaar and the account number masked.
 *
 * Data for later flows: t.data.rel.identity = { employeeId, name, pan, uan, aadhaar, aadhaarLast4, account, accountLast4 }.
 */
import fs from 'node:fs';
import path from 'node:path';
import { apiGet, apiSend, assert, open, settle, skip, validateFile, visible } from '../lib/harness.mjs';
import { pdfText } from '../lib/files.mjs';

const dialog = (page, name) => (name ? page.getByRole('dialog', { name }) : page.getByRole('dialog')).last();
const toast = (page, text) => page.getByText(text).first().waitFor({ timeout: 20_000 });
const card = (scope, title) => scope.locator('section').filter({ has: scope.page().getByRole('heading', { name: title, exact: true }) }).first();
const monthsAgo = (n) => {
  const d = new Date(Date.now() + 5.5 * 3600_000);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 7);
};

/** The masking rules every payroll output must keep (API-CONTRACT-REP "Masking"). */
export function maskProblems(text, id, what) {
  const flat = text.replace(/\s+/g, '');
  const out = [];
  if (flat.includes(id.aadhaar)) out.push(`${what} contains the full Aadhaar ${id.aadhaar}`);
  if (flat.includes(id.account)) out.push(`${what} contains the full bank account ${id.account}`);
  return out;
}

async function openDrawer(page, name) {
  await open(page, '/employees', { heading: 'Employees' });
  await page.getByLabel('Search employees').fill(name);
  await settle(page, 5000);
  const row = page.locator(`[aria-label="${name}, open employee"]`).first();
  await row.waitFor({ timeout: 20_000 });
  await row.click();
  const drawer = dialog(page);
  await drawer.getByText('Profile').first().waitFor({ timeout: 20_000 });
  await settle(page, 5000);
  return drawer;
}

export default function payIdentityFlows(suite, run) {
  const rel = () => (suite.data.rel ??= {});

  suite.flow('pay identity: owner fills PF, UAN, ESI, PAN, Aadhaar (last 4 kept) and bank; Reveal is audited', 'owner', async (t) => {
    const r0 = rel();
    const who = r0.siteEmployees?.find((e) => e.supervisorId === r0.supervisorId);
    if (!who) skip('no employee of the supervisor at the manager’s workplace (roles flow did not run)');
    const tag = run.tag; // 10 digits, MMDDHHMMSS
    const id = {
      employeeId: who.id,
      name: who.name,
      pfNumber: `KN/BLR/0012345/000/${tag.slice(-5)}`,
      uan: `10${tag}`,
      esi: tag,
      pan: `ABCDE${tag.slice(-4)}F`,
      aadhaar: `9${tag}7`,
      account: `33${tag}55`,
      ifsc: 'HDFC0001234',
    };
    id.aadhaarLast4 = id.aadhaar.slice(-4);
    id.accountLast4 = id.account.slice(-4);
    r0.identity = id;
    const page = await t.page();
    const drawer = await openDrawer(page, who.name);
    const c = card(drawer, 'Pay & statutory details');
    await c.waitFor({ timeout: 20_000 });
    await c.getByRole('button', { name: 'Save pay details' }).waitFor({ timeout: 20_000 });
    await c.getByLabel('PF number').fill(id.pfNumber);
    await c.getByLabel('UAN').fill(id.uan);
    await c.getByLabel('ESI number').fill(id.esi);
    await c.getByLabel('PAN').fill(id.pan.toLowerCase());
    // Typed digit by digit: the moment the 12th digit lands, only the last 4 stay.
    const aad = c.getByLabel('Aadhaar (last 4 digits)');
    await aad.fill('');
    await aad.pressSequentially(id.aadhaar, { delay: 15 });
    const kept = await aad.inputValue();
    assert(kept === id.aadhaarLast4, `after typing a 12-digit Aadhaar the field holds "${kept}", expected "${id.aadhaarLast4}"`);
    await c.getByText(/Only the last 4 digits were kept/).waitFor({ timeout: 5000 });
    await c.getByLabel('Payment mode').selectOption('BANK');
    await c.getByLabel('Account holder name').fill(who.name);
    await c.getByLabel('Bank name').fill('HDFC Bank');
    await c.getByLabel('Branch').fill('Whitefield');
    await c.getByLabel('IFSC').fill(id.ifsc.toLowerCase());
    await c.getByRole('button', { name: /^(Add|Replace)$/ }).click();
    await c.getByLabel('New account number').fill(id.account);
    await t.shot(page, 'filled');
    const [req, resp] = await Promise.all([
      page.waitForRequest((r) => r.method() === 'PUT' && /\/pay-identity$/.test(r.url()), { timeout: 20_000 }),
      page.waitForResponse((r) => r.request().method() === 'PUT' && /\/pay-identity$/.test(r.url()), { timeout: 20_000 }),
      c.getByRole('button', { name: 'Save pay details' }).click(),
    ]);
    const sent = req.postData() ?? '';
    const saved = await resp.json().catch(() => null);
    assert(resp.status() === 200, `PUT pay-identity → ${resp.status()} ${JSON.stringify(saved?.error ?? saved)}`);
    assert(!sent.includes(id.aadhaar), 'the browser sent the full Aadhaar number to the API');
    await toast(page, 'Pay details saved');
    const bad = [];
    const want = { uan: id.uan, esiNumber: id.esi, pan: id.pan, aadhaarLast4: id.aadhaarLast4, bankIfsc: id.ifsc, bankAccountLast4: id.accountLast4, bankAccountMasked: `XXXXXX${id.accountLast4}`, paymentMode: 'BANK', hasBankAccount: true };
    for (const [k, v] of Object.entries(want)) if (saved?.[k] !== v) bad.push(`${k}: ${JSON.stringify(saved?.[k])} ≠ ${JSON.stringify(v)}`);
    assert(String(saved?.pfNumber ?? '').replace(/\W/g, '') === id.pfNumber.replace(/\W/g, ''), `pfNumber saved as ${saved?.pfNumber}`);
    assert(!bad.length, `saved pay identity differs:\n${bad.join('\n')}`);
    assert(!JSON.stringify(saved).includes(id.account) && !JSON.stringify(saved).includes(id.aadhaar), 'the PUT response carries a full Aadhaar or account number');
    // The card shows the masked account; Reveal shows the full one
    const c2 = card(drawer, 'Pay & statutory details');
    await c2.getByText(`XXXXXX${id.accountLast4}`).first().waitFor({ timeout: 15_000 });
    assert((await c2.getByLabel('Aadhaar (last 4 digits)').inputValue()) === id.aadhaarLast4, 'the Aadhaar field does not show the last 4 after saving');
    await c2.getByRole('button', { name: 'Reveal' }).click();
    const conf = dialog(page, /full account number\?/);
    await conf.waitFor({ timeout: 10_000 });
    const [rv] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST' && /\/pay-identity\/reveal$/.test(r.url()), { timeout: 20_000 }),
      conf.getByRole('button', { name: 'Reveal', exact: true }).click(),
    ]);
    const rb = await rv.json().catch(() => null);
    assert(rv.status() === 200 && rb?.bankAccountNumber === id.account, `reveal → ${rv.status()} ${JSON.stringify(rb)}`);
    assert(/no-store/.test(rv.headers()['cache-control'] ?? ''), `reveal Cache-Control: ${rv.headers()['cache-control']}`);
    await c2.getByText(id.account).first().waitFor({ timeout: 10_000 });
    await t.shot(page, 'revealed');
    await c2.getByRole('button', { name: 'Hide' }).click();
    // Audited
    const audit = await apiGet(page, `/audit-logs?action=pay_identity.reveal&limit=20`);
    assert(audit.status === 200, `GET audit-logs → ${audit.status}`);
    const entry = (audit.body?.items ?? []).find((a) => JSON.stringify(a).includes(who.id));
    assert(entry, `no pay_identity.reveal audit entry for ${who.name}: ${JSON.stringify((audit.body?.items ?? []).slice(0, 2)).slice(0, 300)}`);
    assert(!JSON.stringify(entry).includes(id.account), 'the reveal audit entry contains the full account number');
    // A read never returns the full numbers
    const got = await apiGet(page, `/employees/${who.id}/pay-identity`);
    assert(got.status === 200 && !JSON.stringify(got.body).includes(id.account), `GET pay-identity → ${got.status}, full account in it: ${JSON.stringify(got.body).includes(id.account)}`);
    t.note(`${who.name}: UAN ${saved.uan}, PAN ${saved.pan}, Aadhaar typed ${id.aadhaar.length} digits → kept ${saved.aadhaarLast4}, account ${saved.bankAccountMasked}; reveal audited at ${entry.created_at} by ${entry.actor_name}`);
    await page.keyboard.press('Escape');
  });

  const hiddenFrom = (role) => async (t) => {
    const id = rel().identity;
    if (!id) skip('pay identity was not saved');
    const page = await t.page();
    const drawer = await openDrawer(page, id.name);
    assert(!(await visible(drawer.getByRole('heading', { name: 'Pay & statutory details' }), 1500)), `the ${role} sees "Pay & statutory details"`);
    const text = ((await drawer.textContent()) ?? '').replace(/\s+/g, '');
    for (const [k, v] of [['PAN', id.pan], ['UAN', id.uan], ['account', id.accountLast4 && `XXXXXX${id.accountLast4}`], ['IFSC', id.ifsc]]) assert(!text.includes(v), `the ${role}'s drawer shows the ${k} ${v}`);
    await t.shot(page, 'drawer');
    await page.keyboard.press('Escape');
    const res = [];
    const one = await apiGet(page, `/employees/${id.employeeId}`);
    assert(one.status === 200, `${role} GET /employees/:id → ${one.status}`);
    const s = JSON.stringify(one.body);
    for (const v of [id.pan, id.uan, id.esi, id.ifsc, id.aadhaarLast4 && `"${id.aadhaarLast4}"`]) assert(!s.includes(v), `${role} GET /employees/:id contains ${v}`);
    for (const [m, p, body] of [
      ['GET', `/employees/${id.employeeId}/pay-identity`],
      ['PUT', `/employees/${id.employeeId}/pay-identity`, { pan: 'ZZZZZ9999Z' }],
      ['POST', `/employees/${id.employeeId}/pay-identity/reveal`, { reason: 'e2e' }],
      ['GET', '/employees/pay-identity/status'],
    ]) {
      const x = m === 'GET' ? await apiGet(page, p) : await apiSend(page, m, p, body);
      res.push(`${m} ${p.replace(id.employeeId, ':id')} → ${x.status} ${x.body?.error?.code ?? ''}`);
      assert(x.status === 403, `${role} ${m} ${p} → ${x.status} (expected 403)`);
      assert(!JSON.stringify(x.body ?? '').includes(id.account), `${role} ${m} ${p} returned the account number`);
    }
    t.note(res.join('; '));
  };
  suite.flow('pay identity: the supervisor never sees it (drawer, employee API, pay-identity API 403)', 'supervisor', hiddenFrom('supervisor'));
  suite.flow('pay identity: the manager never sees it (drawer, employee API, pay-identity API 403)', 'manager', hiddenFrom('manager'));

  suite.flow('company payslip details saved; payslip JSON and PDF show them with Aadhaar and account masked', 'owner', async (t) => {
    const id = rel().identity;
    const page = await t.page();
    await open(page, '/payroll', { heading: 'Payroll' });
    if (await visible(page.getByText('Payroll is not part of this release'), 1000)) skip('payroll is switched off on this server');
    await page.getByRole('button', { name: 'Payslip details' }).click();
    const d = dialog(page, 'Payslip details');
    await d.getByRole('button', { name: 'Save payslip details' }).waitFor({ timeout: 20_000 });
    const legal = `E2E Sample Industries Pvt Ltd ${run.tag}`;
    await d.getByLabel('Legal name').fill(legal);
    await d.getByLabel('Registered address').fill('12 Test Layout, Whitefield, Bengaluru 560066');
    await d.getByLabel('PF establishment code').fill('KN/BLR/0012345/000');
    await d.getByLabel('ESI employer code').fill('12345678901234567');
    await d.getByLabel('TAN').fill('blra12345b');
    await d.getByLabel('Company PAN').fill('AABCS1234F');
    const show = d.getByRole('checkbox', { name: /Show bank details on payslips/ });
    if (!(await show.isChecked())) await show.check();
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'PUT' && /\/payroll\/payslip-details$/.test(r.url()), { timeout: 20_000 }),
      d.getByRole('button', { name: 'Save payslip details' }).click(),
    ]);
    assert(resp.status() === 200, `PUT payslip-details → ${resp.status()} ${await resp.text()}`);
    await toast(page, 'Payslip details saved');
    const got = (await apiGet(page, '/payroll/payslip-details')).body;
    const want = { legalName: legal, pfEstablishmentCode: 'KNBLR0012345000', esiEmployerCode: '12345678901234567', tan: 'BLRA12345B', companyPan: 'AABCS1234F', showBankOnPayslip: true };
    const bad = Object.entries(want).filter(([k, v]) => got?.[k] !== v).map(([k, v]) => `${k}: ${JSON.stringify(got?.[k])} ≠ ${JSON.stringify(v)}`);
    assert(!bad.length, `saved payslip details differ:\n${bad.join('\n')}`);
    t.note(`saved: ${JSON.stringify(got).slice(0, 240)}`);
    if (!id) return t.note('no pay identity saved; payslip check skipped');
    // A paid month's payslip of that employee shows the company block and the masked identity
    let slipId = null;
    let month = null;
    for (const m of [monthsAgo(2), monthsAgo(1)]) {
      const reg = await apiGet(page, `/payroll/${m}/register`);
      const row = (reg.body?.rows ?? []).find((r) => r.employeeId === id.employeeId);
      if (row?.payslipId) {
        slipId = row.payslipId;
        month = m;
        break;
      }
    }
    if (!slipId) return t.note(`${id.name} has no payslip in the last two months`);
    const js = await apiGet(page, `/payroll/payslips/${slipId}`);
    const det = js.body?.payslipDetails ?? js.body?.payslip?.payslipDetails;
    assert(js.status === 200 && det, `GET /payroll/payslips/${slipId} → ${js.status}; payslipDetails ${JSON.stringify(det)}`);
    assert(det.company?.legalName === legal && det.company?.tan === 'BLRA12345B', `payslip company block ${JSON.stringify(det.company)}`);
    assert(det.employee?.pan === id.pan && det.employee?.uan === id.uan && det.employee?.bankAccountMasked === `XXXXXX${id.accountLast4}`, `payslip employee block ${JSON.stringify(det.employee)}`);
    assert(!JSON.stringify(js.body).includes(id.account), 'the payslip JSON contains the full account number');
    const pdf = await page.request.get(`/api/v1/payroll/payslips/${slipId}?format=pdf`);
    assert(pdf.status() === 200, `payslip PDF → ${pdf.status()}`);
    const file = path.join(suite.outDir, 'downloads', `payslip-identity-${month}.pdf`);
    fs.writeFileSync(file, await pdf.body());
    const info = await validateFile(suite, file, 'pdf');
    const { text } = await pdfText(file);
    const flat = text.replace(/\s+/g, ' ');
    const problems = maskProblems(text, id, `payslip PDF ${month}`);
    for (const [what, s] of [['legal name', legal], ['PAN', id.pan], ['UAN', id.uan], ['masked Aadhaar', `XXXX XXXX ${id.aadhaarLast4}`], ['masked account', `XXXXXX${id.accountLast4}`]]) if (!flat.includes(s)) problems.push(`payslip PDF lacks the ${what} "${s}"`);
    t.note(`payslip ${month} of ${id.name}: PDF ${info}; text sample: ${flat.slice(0, 260)}`);
    assert(!problems.length, problems.join('\n'));
  });
}
