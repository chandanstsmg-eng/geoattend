/** Flows as the company OWNER (owner@sample.test in the sample company). */
import { apiGet, apiSend, assert, expectDownload, featureMissing, open, selectNth, settle, signIn, skip, visible } from '../lib/harness.mjs';

const toast = (page, text) => page.getByText(text).first().waitFor({ timeout: 20_000 });
const dialog = (page, name) => (name ? page.getByRole('dialog', { name }) : page.getByRole('dialog')).last();
const prevMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

export default function ownerFlows(suite, run) {
  const role = 'owner';

  suite.flow('sign in', role, async (t) => {
    const page = await t.page();
    const r = await signIn(page, t.state.owner);
    assert(r.ok, `owner sign-in failed: ${r.error}`);
    await page.getByRole('heading', { level: 1, name: 'Workforce Overview' }).waitFor({ timeout: 30_000 });
    await t.shot(page, 'overview');
  });

  suite.flow('overview shows live numbers and its exports download', role, async (t) => {
    const page = await t.page();
    await open(page, '/', { heading: 'Workforce Overview' });
    for (const tile of ['Total employees', 'Working now', 'Attendance rate', 'Pending approvals']) {
      const link = page.getByRole('link', { name: new RegExp(tile) }).first();
      const text = (await link.textContent({ timeout: 20_000 })) ?? '';
      assert(/\d/.test(text), `"${tile}" tile shows no number: ${text}`);
      t.note(`${tile}: ${text.replace(/\s+/g, ' ').slice(0, 60)}`);
    }
    const total = Number(((await page.getByRole('link', { name: /Total employees/ }).first().textContent()) ?? '').match(/(\d+)/)?.[1]);
    assert(total > 0, 'Total employees is 0 in the sample company');
    t.data.ownerEmployeeTotal = total;
    await page.getByRole('heading', { name: 'Right now' }).waitFor();
    await t.shot(page, 'overview');
    // The Export menu
    for (const item of ['Hours summary (CSV)', 'Overtime (CSV)']) {
      await page.getByRole('button', { name: 'Export report' }).click();
      const entry = page.getByRole('menuitem', { name: item }).or(page.getByRole('link', { name: item })).first();
      const d = await expectDownload(suite, page, entry, 'csv', `overview-${item}`);
      t.note(`${item}: ${d.name}, ${d.bytes} bytes`);
    }
    // Every date-range choice renders
    const range = page.getByLabel('Date range').first();
    for (const v of ['today', '7d', '14d', '30d', 'month', 'lastMonth']) {
      await range.selectOption(v);
      await settle(page, 5000);
      assert(await visible(page.getByRole('heading', { level: 1, name: 'Workforce Overview' })), `overview broke on range ${v}`);
    }
  });

  suite.flow('live map page and its list work (Google Maps may not load)', role, async (t) => {
    const page = await t.page();
    await open(page, '/map', { heading: 'Live map' });
    const people = page.locator('main').getByRole('button').filter({ hasText: /\S/ });
    const list = await page.locator('main li, main [role="listitem"], main [aria-label$="open details"], main button[aria-label*=","]').count();
    t.note(`list entries on the map page: ${list}`);
    const status = page.getByLabel('Status').first();
    if (await visible(status)) {
      for (const v of ['inside', 'outside', 'silent', 'not-in', '']) {
        await status.selectOption(v);
        await settle(page, 4000);
      }
    }
    const mapError = await visible(page.getByText(/Map unavailable|could not load|Google Maps|map is not available|Oops/i), 1500);
    t.note(mapError ? 'map tiles unavailable (expected without a Maps key) — page and list still render' : 'no map error text shown');
    assert(list > 0 || (await people.count()) > 3, 'the live map page shows no people list');
    await t.shot(page, 'map');
  }, { allowPageErrors: false });

  suite.flow('employees list, search and filters', role, async (t) => {
    const page = await t.page();
    await open(page, '/employees', { heading: 'Employees' });
    const rows = page.locator('[aria-label$=", open employee"]');
    await rows.first().waitFor({ timeout: 20_000 });
    const n = await rows.count();
    assert(n > 0, 'no employee rows');
    const first = (await rows.first().getAttribute('aria-label')).replace(', open employee', '');
    await page.getByLabel('Search employees').fill(first.split(' ')[0]);
    await settle(page);
    await page.locator(`[aria-label="${first}, open employee"]`).first().waitFor();
    await page.getByLabel('Search employees').fill('');
    for (const v of ['inactive', 'all', 'active']) {
      await page.getByLabel('Status').first().selectOption(v);
      await settle(page, 4000);
    }
    t.note(`${n} rows on the first page; search for "${first}" found it`);
    await t.shot(page, 'employees');
  });

  suite.flow('employee create, edit and deactivate', role, async (t) => {
    const page = await t.page();
    await open(page, '/employees', { heading: 'Employees' });
    await page.getByRole('button', { name: 'New employee' }).click();
    const d = dialog(page, 'New employee');
    await d.waitFor();
    const tag = run.tag;
    const name = `E2E Person ${tag}`;
    await d.getByLabel('Full name').fill(name);
    await d.getByLabel('Email').fill(`e2e.${tag}@e2e.test`);
    await d.getByLabel('Employee ID').fill(`E2E-${tag}`);
    await d.getByLabel('Phone').fill('9800000099');
    await d.getByLabel('Department').fill('QA');
    await d.getByLabel('Designation').fill('Tester');
    // Client release: employment type In-house / Contract (+ agency). Optional until merged.
    const empType = d.getByLabel(/Employment type/i);
    if (await visible(empType, 1000)) {
      const opts = await empType.locator('option').allTextContents();
      const contract = opts.find((o) => /contract/i.test(o));
      if (contract) await empType.selectOption({ label: contract });
      const agency = d.getByLabel(/Agency/i);
      if (await visible(agency, 1500)) {
        if ((await agency.evaluate((e) => e.tagName)) === 'SELECT') await selectNth(agency, 1);
        else await agency.fill('E2E Staffing Agency');
      }
      t.note(`employment type set to ${contract ?? opts.join('/')}`);
      t.data.employmentTypePresent = true;
    } else t.note('no Employment type field in the create dialog (pre-client-release)');
    const wp = d.getByLabel('Workplace');
    if (await visible(wp, 500)) await selectNth(wp, 1);
    await d.getByRole('button', { name: 'Create employee' }).click();
    await d.getByText(/temporary password|invitation/i).first().waitFor({ timeout: 20_000 });
    await t.shot(page, 'created');
    await d.getByRole('button', { name: 'Continue to assignment' }).click();
    // The drawer opens on the new employee
    const drawer = dialog(page);
    await drawer.getByRole('button', { name: 'Save profile' }).waitFor({ timeout: 20_000 });
    await drawer.getByLabel('Designation').fill('Senior Tester');
    await drawer.getByRole('button', { name: 'Save profile' }).click();
    await toast(page, 'Employee saved');
    await drawer.getByRole('button', { name: 'Deactivate' }).click();
    const conf = dialog(page, new RegExp(`Deactivate ${name}`));
    await conf.getByLabel('Reason').fill('E2E test clean-up');
    await conf.getByRole('button', { name: 'Deactivate' }).click();
    await toast(page, 'Employee deactivated');
    await t.shot(page, 'deactivated');
    // It is now in the Deactivated filter
    await page.keyboard.press('Escape');
    await open(page, '/employees', { heading: 'Employees' });
    await page.getByLabel('Status').first().selectOption('inactive');
    await page.getByLabel('Search employees').fill(name);
    await page.locator(`[aria-label="${name}, open employee"]`).first().waitFor({ timeout: 15_000 });
    t.data.createdEmployee = name;
  });

  suite.flow('import employees from CSV', role, async (t) => {
    const page = await t.page();
    await open(page, '/employees', { heading: 'Employees' });
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const d = dialog(page, 'Import employees');
    await d.waitFor();
    const tag = run.tag;
    const csv = `Full name,Email,Employee ID,Phone,Department,Designation\nE2E Import One ${tag},e2e.imp1.${tag}@e2e.test,IMP1-${tag},9800000101,Stores,Helper\n"E2E Import, Two ${tag}",e2e.imp2.${tag}@e2e.test,IMP2-${tag},9800000102,Stores,Helper\n`;
    await d.getByLabel('Rows').fill(csv);
    await d.getByText(/Ready to import 2 employee/).waitFor();
    await d.getByRole('button', { name: 'Import', exact: true }).click();
    await d.getByText(/2 created/).waitFor({ timeout: 30_000 });
    const dl = await expectDownload(suite, page, d.getByRole('button', { name: 'Download sign-in details' }), 'csv', 'import-sign-in-details');
    t.note(`sign-in details ${dl.name}, ${dl.bytes} bytes`);
    await t.shot(page, 'imported');
    await d.getByRole('button', { name: 'Done' }).click();
  });

  suite.flow('workplaces list, detail and create', role, async (t) => {
    const page = await t.page();
    await open(page, '/workplaces', { heading: 'Workplaces' });
    const rows = page.locator('[aria-label$=", open workplace"]');
    await rows.first().waitFor();
    const n = await rows.count();
    await rows.first().click();
    await page.getByRole('button', { name: 'Save changes' }).waitFor({ timeout: 20_000 });
    await t.shot(page, 'detail');
    await open(page, '/workplaces');
    await page.getByRole('link', { name: 'New workplace' }).click();
    await page.getByRole('button', { name: 'Create workplace' }).waitFor({ timeout: 20_000 });
    const name = `E2E Site ${run.tag}`;
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('Address').fill('1 Test Road, Bengaluru');
    await page.getByLabel('Latitude').fill('12.9716');
    await page.getByLabel('Longitude').fill('77.5946');
    const reason = page.getByLabel(/Reason for change/);
    if (await visible(reason, 500)) await reason.fill('E2E test workplace');
    await page.getByRole('button', { name: 'Create workplace' }).click();
    await page.waitForURL((u) => !u.pathname.endsWith('/new'), { timeout: 20_000 });
    await open(page, '/workplaces', { heading: 'Workplaces' });
    await page.locator(`[aria-label="${name}, open workplace"]`).waitFor({ timeout: 15_000 });
    t.data.workplace = name;
    t.note(`${n} workplaces before; created ${name}`);
  });

  suite.flow('shifts create', role, async (t) => {
    const page = await t.page();
    await open(page, '/shifts', { heading: 'Shifts' });
    await page.getByRole('button', { name: 'New shift' }).click();
    const d = dialog(page, 'New shift');
    await d.waitFor();
    const wp = d.getByLabel('Workplace');
    if (t.data.workplace) await wp.selectOption({ label: t.data.workplace }).catch(() => selectNth(wp, 1));
    else await selectNth(wp, 1);
    const name = `E2E Shift ${run.tag}`;
    await d.getByLabel('Name').fill(name);
    await d.getByLabel('Start').fill('09:00');
    await d.getByLabel('End').fill('17:00');
    for (const day of ['Mon', 'Tue', 'Wed']) {
      const b = d.getByRole('button', { name: day, exact: true });
      if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
    }
    await d.getByRole('button', { name: 'Save shift' }).click();
    await d.waitFor({ state: 'detached', timeout: 20_000 });
    await page.getByText(name).first().waitFor({ timeout: 15_000 });
    await t.shot(page, 'shifts');
  });

  suite.flow('rosters: week navigation and add an entry', role, async (t) => {
    const page = await t.page();
    await open(page, '/roster', { heading: 'Rosters' });
    await page.getByRole('button', { name: 'Next week' }).click();
    await settle(page);
    const add = page.locator('[aria-label^="Add roster entry for"]').filter({ visible: true });
    await add.first().waitFor({ timeout: 20_000 });
    const label = await add.first().getAttribute('aria-label');
    await add.first().click();
    const d = dialog(page, /Roster /);
    await d.waitFor();
    const shift = d.getByLabel('Shift', { exact: true });
    const opts = await shift.locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: o.textContent })));
    const real = opts.find((o) => o.v && !/custom/i.test(o.t) && !/select/i.test(o.t));
    if (real) await shift.selectOption(real.v);
    const forSel = d.getByLabel('For');
    if (await visible(forSel, 500)) await forSel.selectOption('day');
    await d.getByRole('button', { name: 'Add to roster' }).click();
    const outcome = await Promise.race([
      d.waitFor({ state: 'detached', timeout: 20_000 }).then(() => 'saved'),
      d.locator('[role="alert"]').filter({ hasText: /\S/ }).first().waitFor({ timeout: 20_000 }).then(() => 'error'),
    ]);
    if (outcome === 'error') {
      const msg = await d.locator('[role="alert"]').filter({ hasText: /\S/ }).first().textContent();
      // A conflict with an existing entry is a valid refusal, not a broken page.
      assert(/already|overlap|conflict|rostered/i.test(msg), `roster entry refused: ${msg}`);
      t.note(`refused as expected: ${msg}`);
      await page.keyboard.press('Escape');
    } else t.note(`added: ${label}`);
    await page.getByRole('button', { name: 'This week' }).click();
    await t.shot(page, 'roster');
  });

  suite.flow('attendance correction', role, async (t) => {
    const page = await t.page();
    await open(page, '/attendance', { heading: 'Attendance' });
    const rows = page.locator('[aria-label$=", open record"]');
    await rows.first().waitFor({ timeout: 20_000 });
    await rows.nth(Math.min(3, (await rows.count()) - 1)).click();
    const drawer = dialog(page);
    await drawer.getByText('Correct this record').waitFor({ timeout: 20_000 });
    const status = drawer.getByLabel('Verification status');
    const opts = await status.locator('option').evaluateAll((os) => os.map((o) => o.value));
    const target = opts.find((v) => v === 'MANUAL_APPROVED') ?? opts.find((v) => v && v !== '');
    await status.selectOption(target);
    await drawer.getByLabel(/Reason \(required, audited\)/).fill('E2E correction check');
    await drawer.getByRole('button', { name: 'Apply correction' }).click();
    await toast(page, 'Record corrected');
    await t.shot(page, 'corrected');
    await page.keyboard.press('Escape');
    // Filters render
    await page.getByLabel('Late').first().selectOption('true');
    await settle(page);
    await page.getByRole('tab', { name: /Reviews/ }).click();
    await settle(page);
    const dl = page.getByRole('link', { name: 'CSV, all statuses' });
    if (await visible(dl, 2000)) {
      const f = await expectDownload(suite, page, dl, 'csv', 'attendance-csv');
      t.note(`attendance CSV ${f.bytes} bytes`);
    } else {
      await page.getByRole('tab', { name: 'Records' }).click();
      const f = await expectDownload(suite, page, page.getByRole('link', { name: 'CSV, all statuses' }), 'csv', 'attendance-csv');
      t.note(`attendance CSV ${f.bytes} bytes`);
    }
  });

  suite.flow('leave approve and reject', role, async (t) => {
    const page = await t.page();
    await open(page, '/leave', { heading: 'Leave & holidays' });
    const approve = page.getByRole('button', { name: 'Approve', exact: true });
    if (!(await visible(approve, 5000))) {
      // Record one so there is something to decide
      skip('no leave request waiting in the sample data');
    }
    const before = await approve.count();
    await approve.first().click();
    await toast(page, 'Leave decision saved');
    await settle(page);
    const reject = page.getByRole('button', { name: 'Reject', exact: true });
    if (await visible(reject, 3000)) {
      await reject.first().click();
      const d = dialog(page, 'Reject leave');
      await d.getByLabel('Reason').fill('E2E: dates clash');
      await d.getByRole('button', { name: 'Reject' }).click();
      await toast(page, 'Leave decision saved');
      t.note(`${before} waiting; approved 1, rejected 1`);
    } else t.note(`${before} waiting; approved 1 (none left to reject)`);
    await page.getByRole('tab', { name: /Approved/ }).click();
    await t.shot(page, 'leave');
  });

  suite.flow('approvals inbox: "Mark present" works on every GPS-problem request', role, async (t) => {
    const page = await t.page();
    await open(page, '/approvals', { heading: 'Approvals' });
    const buttons = page.getByRole('button', { name: 'Mark present' });
    if (!(await visible(buttons, 3000))) skip('no "Mark present" request waiting');
    const failures = [];
    let ok = 0;
    for (let i = 0, guard = 0; guard < 8 && i < (await buttons.count()); guard++) {
      const row = buttons.nth(i).locator('xpath=ancestor::li[1] | ancestor::div[contains(@class,"flex")][2]').first();
      const who = ((await row.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').slice(0, 140);
      const [resp] = await Promise.all([
        page.waitForResponse((r) => r.request().method() !== 'GET' && /\/api\/v1\//.test(r.url()), { timeout: 15_000 }).catch(() => null),
        buttons.nth(i).click(),
      ]);
      if (resp && resp.status() < 300) {
        ok++;
        await settle(page, 4000);
        continue; // the row is gone; the same index is now the next request
      }
      const body = resp ? await resp.json().catch(() => null) : null;
      const msg = resp ? `${resp.request().method()} ${new URL(resp.url()).pathname} → ${resp.status()} ${body?.error?.code ?? ''} "${body?.error?.message ?? ''}"` : 'no request within 15 s';
      failures.push(`${who.slice(0, 90)}… → ${msg}`);
      await t.shot(page, `mark-present-failed-${i}`);
      i++;
    }
    t.note(`${ok} marked present`);
    assert(!failures.length, `"Mark present" failed for ${failures.length} request(s):\n${failures.join('\n')}`);
  });

  suite.flow('approvals inbox: approve a phone, reject an item', role, async (t) => {
    const page = await t.page();
    await open(page, '/approvals', { heading: 'Approvals' });
    if (await visible(page.getByText('All caught up'), 2000)) return t.note('nothing waiting');
    const sections = await page.locator('main h2').allTextContents();
    t.note(`sections: ${sections.join(', ')}`);
    const phone = page.getByRole('button', { name: 'Approve phone' });
    if (await visible(phone, 1000)) {
      await phone.first().click();
      await toast(page, 'Decision saved');
      t.note('approved a new phone');
    } else t.note('no phone waiting');
    const reject = page.getByRole('button', { name: 'Reject', exact: true });
    if (await visible(reject, 2000)) {
      await reject.first().click();
      const d = dialog(page);
      await d.getByLabel(/Reason/).fill('E2E rejection reason');
      await d.getByRole('button', { name: 'Reject' }).click();
      await toast(page, /Decision saved|saved/);
      t.note('rejected one item');
    }
    await t.shot(page, 'approvals');
  });

  suite.flow('overtime approve', role, async (t) => {
    const page = await t.page();
    await open(page, '/overtime?tab=pending', { heading: 'Overtime' });
    const rows = page.locator('[aria-label$=", review overtime"]');
    if (!(await visible(rows, 8000))) skip('no overtime waiting for approval in the sample data');
    const n = await rows.count();
    await rows.first().click();
    const drawer = dialog(page);
    const approveBtn = drawer.getByRole('button', { name: /^Approve/ });
    await approveBtn.first().waitFor({ timeout: 15_000 });
    await approveBtn.first().click();
    await page.getByText(/approved|saved/i).first().waitFor({ timeout: 20_000 });
    await t.shot(page, 'approved');
    await page.keyboard.press('Escape');
    for (const tab of ['approved', 'rejected', 'all', 'running']) {
      await open(page, `/overtime?tab=${tab}`, { heading: 'Overtime' });
    }
    t.note(`${n} waiting; approved one`);
  });

  suite.flow('reports page with every filter', role, async (t) => {
    const page = await t.page();
    await open(page, '/reports', { heading: 'Reports' });
    const h = page.getByRole('heading', { level: 1, name: 'Reports' });
    const range = page.getByLabel('Date range').first();
    const values = await range.locator('option').evaluateAll((os) => os.map((o) => o.value));
    for (const v of values) {
      await range.selectOption(v);
      if (v === 'custom') {
        await page.getByLabel('From').first().fill(`${prevMonth()}-01`);
        await page.getByLabel('To').first().fill(`${prevMonth()}-28`);
      }
      await settle(page, 6000);
      assert(await visible(h), `reports broke on date range ${v}`);
    }
    t.note(`date ranges: ${values.join(', ')}`);
    for (const label of ['Workplace', 'Supervisor', 'Employee']) {
      const sel = page.getByLabel(label, { exact: true }).first();
      if (!(await visible(sel, 1000))) continue;
      const chosen = await selectNth(sel, 1);
      await settle(page, 6000);
      assert(await visible(h), `reports broke on ${label} = ${chosen}`);
      t.note(`${label} → ${chosen}`);
      await sel.selectOption('');
      await settle(page, 4000);
    }
    // Client release: employment-type / agency filters.
    const et = page.getByLabel(/Employment type/i).first();
    if (await visible(et, 1000)) {
      const opts = await et.locator('option').allTextContents();
      for (let i = 1; i < opts.length; i++) {
        await selectNth(et, i);
        await settle(page, 6000);
        assert(await visible(h), `reports broke on employment type ${opts[i]}`);
      }
      await selectNth(et, 0);
      t.note(`employment type filter: ${opts.join(' / ')}`);
    } else t.note('no Employment type filter (pre-client-release)');
    const agency = page.getByLabel(/Agency/i).first();
    if (await visible(agency, 500)) {
      const chosen = await selectNth(agency, 1);
      await settle(page, 6000);
      t.note(`agency → ${chosen}`);
      await selectNth(agency, 0);
    }
    const sim = page.getByLabel(/Include demo & simulated/);
    if (await visible(sim, 500)) {
      await sim.check();
      await settle(page);
      await sim.uncheck();
    }
    const reset = page.getByRole('button', { name: 'Reset filters' });
    if (await visible(reset, 500)) await reset.click();
    await page.getByRole('heading', { name: 'Employee attendance summary' }).waitFor();
    await t.shot(page, 'reports');
  });

  suite.flow('reports: every export downloads a non-empty file of the right type', role, async (t) => {
    const page = await t.page();
    await open(page, '/reports', { heading: 'Reports' });
    await page.getByLabel('Date range').first().selectOption('30d');
    await settle(page, 8000);
    const links = page.locator('main a[href^="/api/"]');
    const count = await links.count();
    assert(count > 0, 'no export links on the reports page');
    const done = [];
    for (let i = 0; i < count; i++) {
      const a = links.nth(i);
      const href = await a.getAttribute('href');
      const text = ((await a.textContent()) ?? '').trim();
      if ((await a.getAttribute('aria-disabled')) === 'true') {
        t.note(`disabled (no rows): ${text}`);
        continue;
      }
      const expect = /\.pdf|format=pdf/i.test(href) ? 'pdf' : /\.xlsx|format=xlsx|excel/i.test(href) ? 'xlsx' : 'csv';
      const f = await expectDownload(suite, page, a, expect, `reports-${i}-${text}`);
      done.push(`${text} → ${f.name} (${f.bytes} B, ${expect})`);
    }
    // Client release: PDF / Excel on every report, possibly as buttons rather than links.
    const extra = page.locator('main button, main [role="menuitem"]').filter({ hasText: /\b(PDF|Excel|XLSX)\b/i });
    const nExtra = await extra.count();
    for (let i = 0; i < nExtra; i++) {
      const b = extra.nth(i);
      const text = ((await b.textContent()) ?? '').trim();
      if (await b.isDisabled()) continue;
      const f = await expectDownload(suite, page, b, /pdf/i.test(text) ? 'pdf' : 'xlsx', `reports-btn-${i}-${text}`);
      done.push(`${text} → ${f.name} (${f.bytes} B)`);
    }
    for (const d of done) t.note(d);
    const kinds = new Set(done.map((d) => d.match(/\.(\w+) \(/)?.[1]));
    t.data.reportExportKinds = [...kinds];
    if (!kinds.has('pdf') && !kinds.has('xlsx')) t.note('no PDF / Excel exports on the reports page (pre-client-release)');
    await t.shot(page, 'exports');
  });

  suite.flow('reports: PDF and Excel exports (client release)', role, async (t) => {
    const page = await t.page();
    await open(page, '/reports', { heading: 'Reports' });
    const pdf = page.locator('main').getByRole('link', { name: /PDF/i }).or(page.locator('main').getByRole('button', { name: /PDF/i }));
    const xlsx = page.locator('main').getByRole('link', { name: /Excel|XLSX/i }).or(page.locator('main').getByRole('button', { name: /Excel|XLSX/i }));
    const np = await pdf.count();
    const nx = await xlsx.count();
    if (!np && !nx) featureMissing('no PDF or Excel export on /reports');
    assert(np > 0, 'Excel exports exist but no PDF export');
    assert(nx > 0, 'PDF exports exist but no Excel export');
    const p = await expectDownload(suite, page, pdf.first(), 'pdf', 'reports-pdf');
    const x = await expectDownload(suite, page, xlsx.first(), 'xlsx', 'reports-xlsx');
    t.note(`${np} PDF and ${nx} Excel controls; first: ${p.name} (${p.bytes} B), ${x.name} (${x.bytes} B)`);
  });

  suite.flow('reports: In-house vs Contract section (client release)', role, async (t) => {
    const page = await t.page();
    await open(page, '/reports', { heading: 'Reports' });
    const section = page.getByRole('heading', { name: /In-house.*Contract|Contract.*In-house|Employment type/i });
    if (!(await visible(section, 3000))) featureMissing('no In-house vs Contract section on /reports');
    await section.first().scrollIntoViewIfNeeded();
    const box = section.first().locator('xpath=ancestor::section[1] | ancestor::div[contains(@class,"rounded")][1]').first();
    const text = ((await box.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ');
    assert(/in-house/i.test(text) && /contract/i.test(text), `section does not show both In-house and Contract: ${text.slice(0, 200)}`);
    t.note(text.slice(0, 200));
    await t.shot(page, 'inhouse-contract');
  });

  suite.flow('employee monthly report (client release)', role, async (t) => {
    const page = await t.page();
    await open(page, '/reports', { heading: 'Reports' });
    let link = page.getByRole('link', { name: /monthly report|employee month/i }).first();
    let found = await visible(link, 1500);
    if (!found) {
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      link = page.locator('aside').getByRole('link', { name: /monthly report|employee month/i }).first();
      found = await visible(link, 3000);
    }
    if (found) await link.click();
    else {
      for (const p of ['/reports/employee-monthly', '/reports/monthly', '/reports/employee', '/employee-monthly', '/reports/monthly-employee']) {
        const r = await page.goto(p, { waitUntil: 'domcontentloaded' });
        if (r && r.status() < 400 && !(await visible(page.getByText(/404|could not be found/i), 1500))) {
          found = true;
          break;
        }
      }
    }
    if (!found) featureMissing('no Employee monthly report page (no link on /reports or in the menu, no known route)');
    await page.locator('h1').first().waitFor({ timeout: 20_000 });
    await settle(page);
    const emp = page.getByLabel(/Employee/).first();
    if (await visible(emp, 2000)) {
      if ((await emp.evaluate((e) => e.tagName)) === 'SELECT') await selectNth(emp, 1);
    }
    const month = page.getByLabel(/Month/).first();
    if (await visible(month, 1000)) await month.fill(prevMonth()).catch(() => undefined);
    await settle(page, 8000);
    t.note(`page: ${page.url()} — ${await page.locator('h1').first().textContent()}`);
    await t.shot(page, 'employee-monthly');
    const exports = page.locator('main a[href^="/api/"], main button').filter({ hasText: /PDF|Excel|XLSX|CSV/i });
    const n = await exports.count();
    for (let i = 0; i < n; i++) {
      const e = exports.nth(i);
      const text = ((await e.textContent()) ?? '').trim();
      if ((await e.getAttribute('aria-disabled')) === 'true' || (await e.isDisabled().catch(() => false))) continue;
      const kind = /pdf/i.test(text) ? 'pdf' : /excel|xlsx/i.test(text) ? 'xlsx' : 'csv';
      const f = await expectDownload(suite, page, e, kind, `employee-monthly-${i}`);
      t.note(`${text}: ${f.name} ${f.bytes} B`);
    }
  });

  suite.flow('other exports: absences, payroll salary sheet', role, async (t) => {
    const page = await t.page();
    await open(page, '/absences', { heading: 'Absence events' });
    const a = await expectDownload(suite, page, page.getByRole('link', { name: 'CSV, all statuses' }), 'csv', 'absences-csv');
    t.note(`absences ${a.name} ${a.bytes} B`);
    await open(page, '/payroll', { heading: 'Payroll' });
    const s = await expectDownload(suite, page, page.getByRole('link', { name: /Salary sheet/ }), 'csv', 'salary-sheet');
    t.note(`salary sheet ${s.name} ${s.bytes} B`);
  });

  suite.flow('payroll month view, set pay and an adjustment', role, async (t) => {
    const page = await t.page();
    await open(page, '/payroll', { heading: 'Payroll' });
    if (await visible(page.getByText('Payroll is not part of this release'), 1000)) skip('payroll is switched off on this server');
    const setPay = page.getByRole('button', { name: 'Set pay' });
    await setPay.first().waitFor({ timeout: 20_000 });
    const rows = await setPay.count();
    await setPay.first().click();
    const d = dialog(page, /Pay for /);
    await d.waitFor();
    await d.getByLabel('Paid').selectOption('MONTHLY');
    await d.getByLabel(/Amount/).fill('25000');
    await d.getByRole('button', { name: 'Save pay' }).click();
    await d.waitFor({ state: 'detached', timeout: 20_000 });
    await page.getByRole('button', { name: 'Adjust' }).first().click();
    const a = dialog(page);
    await a.getByLabel('Type').selectOption({ label: 'Bonus' });
    await a.getByLabel(/Amount/).fill('500');
    await a.getByLabel(/Note/).fill('E2E bonus');
    await a.getByRole('button', { name: 'Add' }).click();
    await page.getByText(/E2E bonus|\+₹500/).first().waitFor({ timeout: 15_000 });
    if (await visible(a, 500)) await page.keyboard.press('Escape');
    t.note(`${rows} people on the current month`);
    await t.shot(page, 'payroll');
  });

  suite.flow('payroll settings PF / ESI / PT / TDS (client release)', role, async (t) => {
    const page = await t.page();
    await open(page, '/payroll', { heading: 'Payroll' });
    let entry = page.getByRole('link', { name: /settings|statutory/i }).or(page.getByRole('button', { name: /settings|statutory/i })).or(page.getByRole('tab', { name: /settings|statutory/i }));
    entry = entry.filter({ hasNotText: /^Settings$/ }).first();
    const inMain = page.locator('main').getByRole('link', { name: /settings|statutory/i }).or(page.locator('main').getByRole('button', { name: /settings|statutory/i })).or(page.locator('main').getByRole('tab', { name: /settings|statutory/i }));
    if (await visible(inMain, 1500)) await inMain.first().click();
    else {
      const r = await page.goto('/payroll/settings', { waitUntil: 'domcontentloaded' });
      if (!r || r.status() >= 400) featureMissing('no payroll settings (no control on /payroll, /payroll/settings missing)');
    }
    await settle(page);
    const body = (await page.locator('main').textContent()) ?? '';
    const found = ['PF|Provident', 'ESI', 'PT|Professional tax', 'TDS'].filter((k) => new RegExp(`\\b(${k})\\b`, 'i').test(body));
    if (!found.length) featureMissing('payroll settings page has no PF / ESI / PT / TDS');
    assert(found.length === 4, `payroll settings show only ${found.join(', ')} of PF / ESI / PT / TDS`);
    const save = page.locator('main').getByRole('button', { name: /^Save/ }).first();
    if (await visible(save, 1000)) {
      await save.click();
      await page.getByText(/saved/i).first().waitFor({ timeout: 15_000 });
    }
    t.note(`found ${found.join(', ')}`);
    await t.shot(page, 'payroll-settings');
  });

  suite.flow('payroll approve a month and open a payslip', role, async (t) => {
    const page = await t.page();
    await open(page, '/payroll', { heading: 'Payroll' });
    if (await visible(page.getByText('Payroll is not part of this release'), 1000)) skip('payroll is switched off on this server');
    const month = page.getByLabel('Month').first();
    const payslip = page.getByRole('link', { name: 'Payslip' }).or(page.getByRole('button', { name: 'Payslip' }));
    const approve = page.getByRole('button', { name: 'Approve month' });
    // Only an ended month can be approved, and the sample history has already approved (and paid) past months.
    // So: reopen last month in the UI, confirm any open days (the Overview's daily close, via its API),
    // approve it again, mark it paid, and open a payslip.
    const m = prevMonth();
    await month.fill(m);
    await settle(page, 8000);
    const reopen = page.getByRole('button', { name: 'Reopen', exact: true });
    if (await visible(reopen, 3000)) {
      await reopen.click();
      const d = dialog(page, /Reopen /);
      await d.getByLabel(/Reason/).fill('E2E: reopen to test approval');
      await d.getByRole('button', { name: 'Reopen month' }).click();
      await d.waitFor({ state: 'detached', timeout: 20_000 });
      await approve.waitFor({ timeout: 20_000 });
      t.note(`reopened ${m}`);
    }
    if (await visible(payslip, 2000)) t.note(`${m} is approved and has no Reopen control`);
    else {
      const un = await apiGet(page, `/insights/unconfirmed?month=${m}`);
      const days = un.body?.days ?? [];
      for (const day of days) {
        const r = await apiSend(page, 'POST', '/insights/day/close', { date: day, note: 'E2E daily close' });
        assert(r.status < 300, `closing ${day} → ${r.status} ${JSON.stringify(r.body?.error)}`);
      }
      t.note(`confirmed ${days.length} open day(s): ${days.join(', ')}`);
      await page.reload();
      await month.fill(m);
      await settle(page, 8000);
      await approve.waitFor({ timeout: 20_000 });
      assert(await approve.isEnabled(), `"Approve month" is still disabled for ${m} after confirming its days`);
      await approve.click();
      await page.getByRole('button', { name: 'Approve and lock month' }).click();
      const outcome = await Promise.race([
        page.getByText('Payroll approved and locked').first().waitFor({ timeout: 30_000 }).then(() => 'ok'),
        page.locator('[role="alert"]').filter({ hasText: /\S{4,}/ }).first().waitFor({ timeout: 30_000 }).then(() => 'error'),
      ]);
      if (outcome === 'error') throw new Error(`approving ${m} failed: ${await page.locator('[role="alert"]').filter({ hasText: /\S{4,}/ }).first().textContent()}`);
      t.note(`approved ${m} in the UI`);
      const paid = page.getByRole('button', { name: 'Mark as paid' });
      if (await visible(paid, 5000)) {
        await paid.click();
        await page.getByRole('dialog').getByRole('button', { name: 'Mark as paid' }).click();
        await page.getByText('Marked as paid').first().waitFor({ timeout: 20_000 });
        t.note('marked as paid');
      }
    }
    await t.shot(page, 'approved');
    // Client release: payroll register
    const register = page.locator('main').getByRole('link', { name: /register/i }).or(page.locator('main').getByRole('button', { name: /register/i }));
    if (await visible(register, 1000)) t.note('payroll register control present');
    else t.note('no payroll register control (pre-client-release)');
    await payslip.first().click();
    await page.waitForURL(/\/payroll\/payslip\//, { timeout: 20_000 });
    await page.getByRole('button', { name: /Print|PDF/ }).first().waitFor({ timeout: 20_000 });
    await page.getByText('Net pay').first().waitFor({ timeout: 20_000 });
    const body = (await page.locator('body').textContent()) ?? '';
    assert(/₹\s?[\d,]+/.test(body), 'payslip shows no amounts');
    const pdf = page.locator('main a[href^="/api/"]').filter({ hasText: /PDF/i });
    if (await visible(pdf, 1000)) {
      const f = await expectDownload(suite, page, pdf.first(), 'pdf', 'payslip-pdf');
      t.note(`payslip PDF ${f.bytes} B`);
    }
    t.data.payslipUrl = new URL(page.url()).pathname;
    await t.shot(page, 'payslip');
  });

  suite.flow('announcements create', role, async (t) => {
    const page = await t.page();
    await open(page, '/announcements', { heading: 'Announcements' });
    await page.getByRole('button', { name: 'New announcement' }).click();
    const d = dialog(page, 'New announcement');
    const title = `E2E notice ${run.tag}`;
    await d.getByLabel('Title').fill(title);
    await d.getByLabel('Announcement').fill('This announcement was published by the end-to-end suite.');
    await d.getByRole('button', { name: 'Publish' }).click();
    await d.waitFor({ state: 'detached', timeout: 20_000 });
    await page.getByText(title).first().waitFor({ timeout: 15_000 });
    await t.shot(page, 'announcements');
  });

  suite.flow('settings: every tab renders and a change saves', role, async (t) => {
    const page = await t.page();
    await open(page, '/settings', { heading: 'Settings' });
    const tabs = page.getByRole('tablist', { name: 'Settings sections' }).getByRole('tab');
    const n = await tabs.count();
    const names = [];
    for (let i = 0; i < n; i++) {
      names.push(((await tabs.nth(i).textContent()) ?? '').trim());
      await tabs.nth(i).click();
      await settle(page, 3000);
    }
    await tabs.first().click();
    const phone = page.getByLabel('Contact phone');
    await phone.fill('+91 80 1111 2222');
    const reason = page.getByLabel(/Reason for change/).first();
    if (await visible(reason, 500)) await reason.fill('E2E settings save');
    await page.locator('main').getByRole('button', { name: 'Save' }).first().click();
    await page.getByText('Saved').first().waitFor({ timeout: 15_000 });
    t.note(`tabs: ${names.join(', ')}`);
    await t.shot(page, 'settings');
  });

  suite.flow('audit log and team pages load', role, async (t) => {
    const page = await t.page();
    await open(page, '/audit', { heading: 'Audit log' });
    assert(!(await visible(page.getByText('No audit entries match'), 2000)), 'audit log is empty');
    await open(page, '/team', { heading: 'Supervisors' });
    await open(page, '/notifications');
    await open(page, '/absences', { heading: 'Absence events' });
    await open(page, '/tasks');
    await t.shot(page, 'tasks');
  });

  suite.flow('API: owner-only report endpoints answer for the owner', role, async (t) => {
    const page = await t.page();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const m = new Date().toISOString().slice(0, 7);
    for (const p of [`/reports/monthly?month=${m}`, `/payroll/${m}`, `/reports/daily-summary?from=${m}-01&to=${new Date().toISOString().slice(0, 10)}`]) {
      const r = await apiGet(page, p);
      assert(r.status === 200, `${p} → ${r.status} ${JSON.stringify(r.body?.error ?? '')}`);
    }
  });
}
