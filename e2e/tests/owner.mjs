/** Flows as the company OWNER (owner@sample.test in the sample company). */
import { apiGet, apiSend, assert, describeFailures, downloadEveryMenu, expectDownload, exportTriggers, open, selectNth, settle, signIn, skip, visible } from '../lib/harness.mjs';

const listItems = (body) => body?.items ?? body?.employees ?? body?.data ?? (Array.isArray(body) ? body : []);
const curMonth = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 7);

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
    // The Export menu: every report in every format (CSV, Excel, PDF)
    const ex = await downloadEveryMenu(suite, page, page.locator('main'), 'overview');
    assert(ex.menus.length > 0, 'no Export menu on the Overview');
    for (const d of ex.done) t.note(d);
    assert(!ex.failures.length, `Overview exports failed:\n${describeFailures(ex.failures)}`);
    assert(ex.done.some((d) => /\.pdf/.test(d)) && ex.done.some((d) => /\.xlsx/.test(d)) && ex.done.some((d) => /\.csv/.test(d)), 'the Overview menu does not offer CSV, Excel and PDF');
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
    // The default employment type is In-house (a Contract employee is created in the next flow).
    assert((await d.getByLabel('Employment type').inputValue()) === 'IN_HOUSE', 'the New employee dialog does not default to In-house');
    assert(!(await visible(d.getByLabel('Contractor / agency'), 300)), 'the agency box shows for an in-house employee');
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

  suite.flow('contract employee with an agency: create, list column, type and agency filters', role, async (t) => {
    const page = await t.page();
    await open(page, '/employees', { heading: 'Employees' });
    await page.getByRole('button', { name: 'New employee' }).click();
    const d = dialog(page, 'New employee');
    await d.waitFor();
    const tag = run.tag;
    const name = `E2E Contract ${tag}`;
    const agency = `E2E Staffing ${tag}`;
    await d.getByLabel('Full name').fill(name);
    await d.getByLabel('Email').fill(`e2e.contract.${tag}@e2e.test`);
    await d.getByLabel('Employee ID').fill(`E2EC-${tag}`);
    await d.getByLabel('Employment type').selectOption('CONTRACT');
    await d.getByLabel('Contractor / agency').fill(agency);
    await d.getByRole('button', { name: 'Create employee' }).click();
    await d.getByText(/temporary password|invitation/i).first().waitFor({ timeout: 20_000 });
    await d.getByRole('button', { name: 'Continue to assignment' }).click();
    const drawer = dialog(page);
    await drawer.getByRole('button', { name: 'Save profile' }).waitFor({ timeout: 20_000 });
    assert((await drawer.getByLabel('Employment type').inputValue()) === 'CONTRACT', 'the drawer does not show the new employee as Contract');
    assert((await drawer.getByLabel('Contractor / agency').inputValue()) === agency, 'the drawer does not show the agency');
    // "Monthly report" in the drawer opens the employee's statement
    const monthly = drawer.getByRole('link', { name: 'Monthly report' });
    const href = await monthly.getAttribute('href');
    assert(/\/reports\/employee-month\?employeeId=[0-9a-f-]{36}/.test(href ?? ''), `drawer "Monthly report" link: ${href}`);
    t.data.contractEmployeeId = href.match(/employeeId=([0-9a-f-]{36})/)[1];
    await t.shot(page, 'drawer');
    await page.keyboard.press('Escape');
    // The list: Contract only + this agency shows them, with the agency under the name
    await open(page, '/employees', { heading: 'Employees' });
    await page.getByLabel('Employment type', { exact: true }).first().selectOption('CONTRACT');
    const agencySel = page.getByLabel('Agency', { exact: true }).first();
    await page.waitForFunction((a) => [...document.querySelectorAll('select[aria-label="Agency"] option')].some((o) => o.value === a), agency, { timeout: 20_000 });
    await Promise.all([
      page.waitForResponse((r) => /\/api\/v1\/employees\?/.test(r.url()) && r.url().includes('agency='), { timeout: 15_000 }).catch(() => null),
      agencySel.selectOption(agency),
    ]);
    await page.waitForTimeout(500);
    await settle(page);
    const row = page.locator(`[aria-label="${name}, open employee"]`).first();
    await row.waitFor({ timeout: 15_000 });
    const rows = await page.locator('[aria-label$=", open employee"]').count();
    assert(rows === 1, `Contract + "${agency}" lists ${rows} employees, expected only ${name}`);
    const rowText = ((await row.textContent()) ?? '').replace(/\s+/g, ' ');
    assert(rowText.includes(agency), `the list row does not show the agency: ${rowText.slice(0, 160)}`);
    await t.shot(page, 'filtered');
    // In-house only hides them (and hides the agency filter)
    await page.getByLabel('Employment type', { exact: true }).first().selectOption('IN_HOUSE');
    await settle(page);
    assert(!(await visible(page.getByLabel('Agency', { exact: true }), 500)), 'Agency filter still shown for In-house only');
    assert(!(await visible(page.locator(`[aria-label="${name}, open employee"]`), 1500)), 'the contract employee is listed under In-house only');
    // The API agrees
    const api = await apiGet(page, `/employees?employmentType=CONTRACT&agency=${encodeURIComponent(agency.toLowerCase())}&status=all`);
    const items = listItems(api.body);
    assert(api.status === 200 && items.length === 1 && items[0].employment_type === 'CONTRACT' && items[0].contractor_agency === agency, `GET /employees?employmentType=CONTRACT&agency=… → ${api.status} ${JSON.stringify(items.map((e) => [e.full_name, e.employment_type, e.contractor_agency]))}`);
    const ag = await apiGet(page, '/employees/agencies');
    assert((ag.body ?? []).some((a) => a.agency === agency), `/employees/agencies lacks ${agency}`);
    t.data.contractAgency = agency;
    t.note(`created ${name} (Contract, ${agency}); Contract+agency filter lists exactly 1; In-house hides them`);
  });

  suite.flow('import employees from CSV', role, async (t) => {
    const page = await t.page();
    await open(page, '/employees', { heading: 'Employees' });
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const d = dialog(page, 'Import employees');
    await d.waitFor();
    const tag = run.tag;
    const impAgency = `E2E Import Agency ${tag}`;
    const csv = `Full name,Email,Employee ID,Phone,Department,Designation,Employment type,Agency\nE2E Import One ${tag},e2e.imp1.${tag}@e2e.test,IMP1-${tag},9800000101,Stores,Helper,In-house,\n"E2E Import, Two ${tag}",e2e.imp2.${tag}@e2e.test,IMP2-${tag},9800000102,Stores,Helper,Contract,${impAgency}\n`;
    await d.getByLabel('Rows').fill(csv);
    await d.getByText(/Ready to import 2 employee/).waitFor();
    await d.getByRole('button', { name: 'Import', exact: true }).click();
    await d.getByText(/2 created/).waitFor({ timeout: 30_000 });
    const dl = await expectDownload(suite, page, d.getByRole('button', { name: 'Download sign-in details' }), 'csv', 'import-sign-in-details');
    t.note(`sign-in details ${dl.name}, ${dl.bytes} bytes`);
    await t.shot(page, 'imported');
    await d.getByRole('button', { name: 'Done' }).click();
    // The "Employment type" / "Agency" columns were imported
    const one = listItems((await apiGet(page, `/employees?search=${encodeURIComponent(`IMP1-${tag}`)}&status=all`)).body)[0];
    const two = listItems((await apiGet(page, `/employees?search=${encodeURIComponent(`IMP2-${tag}`)}&status=all`)).body)[0];
    assert(one?.employment_type === 'IN_HOUSE' && !one?.contractor_agency, `imported row 1: ${JSON.stringify([one?.employment_type, one?.contractor_agency])} (expected In-house, no agency)`);
    assert(two?.employment_type === 'CONTRACT' && two?.contractor_agency === impAgency, `imported row 2: ${JSON.stringify([two?.employment_type, two?.contractor_agency])} (expected Contract, ${impAgency})`);
    t.note(`Employment type / Agency columns imported: ${one.employment_type}; ${two.employment_type} · ${two.contractor_agency}`);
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
    await page.getByLabel('Late').first().selectOption('').catch(() => undefined);
    // Employment type / agency filters (client release)
    for (const v of ['CONTRACT', 'IN_HOUSE', '']) {
      const [resp] = await Promise.all([
        page.waitForResponse((r) => /\/api\/v1\/attendance\?/.test(r.url()) && (v ? r.url().includes(`employmentType=${v}`) : !r.url().includes('employmentType=')), { timeout: 15_000 }).catch(() => null),
        page.getByLabel('Employment type', { exact: true }).first().selectOption(v),
      ]);
      assert(!resp || resp.status() === 200, `attendance with employment type ${v} → ${resp?.status()}`);
      if (v) assert(!resp || resp.url().includes(`employmentType=${v}`), `the attendance list request does not carry employmentType=${v}: ${resp?.url()}`);
      await settle(page, 4000);
    }
    if (t.data.contractAgency) {
      await page.getByLabel('Employment type', { exact: true }).first().selectOption('CONTRACT');
      const ag = page.getByLabel('Agency', { exact: true }).first();
      const opt = await selectNth(ag, 1);
      await settle(page, 4000);
      t.note(`attendance filtered to Contract · ${opt}`);
      await page.getByLabel('Employment type', { exact: true }).first().selectOption('');
    }
    await settle(page);
    let ex = await downloadEveryMenu(suite, page, page.locator('main'), 'attendance');
    if (!ex.menus.length) {
      await page.getByRole('tab', { name: 'Records' }).click().catch(() => undefined);
      ex = await downloadEveryMenu(suite, page, page.locator('main'), 'attendance');
    }
    assert(ex.menus.length > 0, 'no Export menu on Attendance');
    for (const d of ex.done) t.note(d);
    assert(!ex.failures.length, `Attendance exports failed:\n${describeFailures(ex.failures)}`);
    await page.getByRole('tab', { name: /Reviews/ }).click();
    await settle(page);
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
      await settle(page, 3000);
      if (!(await buttons.nth(i).isVisible().catch(() => false))) break; // the list re-rendered and emptied
      const row = buttons.nth(i).locator('xpath=ancestor::li[1] | ancestor::div[contains(@class,"flex")][2]').first();
      const who = ((await row.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').slice(0, 140);
      const respP = page.waitForResponse((r) => r.request().method() !== 'GET' && /\/api\/v1\//.test(r.url()), { timeout: 15_000 }).catch(() => null);
      // The inbox re-renders after each decision, so the button can be replaced under the click: retry then.
      const clicked = await buttons.nth(i).click({ timeout: 5000 }).then(() => true).catch(() => false);
      if (!clicked) continue;
      const resp = await respP;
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
    const et = page.getByLabel('Employment type', { exact: true }).first();
    assert(await visible(et, 3000), 'no Employment type filter on Reports');
    const opts = await et.locator('option').allTextContents();
    for (const v of ['CONTRACT', 'IN_HOUSE']) {
      const [resp] = await Promise.all([page.waitForResponse((r) => /\/reports\/workforce-split\?/.test(r.url()) && r.url().includes(`employmentType=${v}`), { timeout: 15_000 }).catch(() => null), et.selectOption(v)]);
      await settle(page, 6000);
      assert(await visible(h), `reports broke on employment type ${v}`);
      assert(resp && resp.status() === 200 && resp.url().includes(`employmentType=${v}`), `workforce split for ${v}: ${resp?.status()} ${resp?.url()}`);
      const split = await resp.json();
      const other = split.types.filter((x) => x.employmentType !== v && x.headcount > 0);
      assert(!other.length, `filter ${v} still counts ${other.map((x) => `${x.headcount} ${x.label}`).join(', ')}`);
    }
    await et.selectOption('');
    t.note(`employment type filter: ${opts.join(' / ')}; each choice narrows the In-house vs Contract figures`);
    await et.selectOption('CONTRACT');
    const agency = page.getByLabel('Agency', { exact: true }).first();
    assert(await visible(agency, 2000), 'no Agency filter on Reports for Contract staff');
    const chosen = await selectNth(agency, 1);
    await settle(page, 6000);
    assert(await visible(h), `reports broke on agency ${chosen}`);
    t.note(`agency → ${chosen}`);
    await agency.selectOption('');
    await et.selectOption('');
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

  suite.flow('reports: every Export menu downloads CSV, Excel and PDF', role, async (t) => {
    const page = await t.page();
    await open(page, '/reports', { heading: 'Reports' });
    await page.getByLabel('Date range').first().selectOption('30d');
    await settle(page, 8000);
    const ex = await downloadEveryMenu(suite, page, page.locator('main'), 'reports');
    t.note(`menus: ${ex.menus.join(', ')}`);
    for (const d of ex.done) t.note(d);
    assert(ex.menus.length >= 6, `only ${ex.menus.length} Export menus on Reports: ${ex.menus.join(', ')}`);
    for (const k of ['csv', 'xlsx', 'pdf']) assert(ex.done.some((d) => new RegExp(`\\.${k} —`).test(d)), `no ${k} file came from the Reports page`);
    await t.shot(page, 'exports');
    assert(!ex.failures.length, `${ex.failures.length} Reports export(s) failed:\n${describeFailures(ex.failures)}`);
  }, { timeout: 420_000 });

  suite.flow('reports: In-house vs Contract section shows the API numbers', role, async (t) => {
    const page = await t.page();
    const [resp] = await Promise.all([
      page.waitForResponse((r) => /\/reports\/workforce-split\?/.test(r.url()), { timeout: 30_000 }),
      open(page, '/reports', { heading: 'Reports' }),
    ]);
    assert(resp.status() === 200, `GET workforce-split → ${resp.status()}`);
    const split = await resp.json();
    const section = page.getByRole('heading', { name: 'In-house vs Contract' });
    await section.scrollIntoViewIfNeeded();
    const lines = [];
    for (const ty of split.types) {
      const strip = page.getByLabel(`${ty.label}: key figures`);
      await strip.waitFor({ timeout: 15_000 });
      const text = ((await strip.textContent()) ?? '').replace(/\s+/g, ' ');
      assert(text.includes(`Headcount${ty.headcount}${ty.scheduled} rostered`), `${ty.label} headcount: UI "${text.slice(0, 80)}" vs API ${ty.headcount}`);
      if (ty.attendanceRate != null) assert(text.includes(`${Math.round(ty.attendanceRate * 100)}`), `${ty.label} attendance rate ${Math.round(ty.attendanceRate * 100)}% not shown: ${text.slice(0, 160)}`);
      assert(text.includes(`${ty.present} present`) && text.includes(`${ty.absent} absent`), `${ty.label} present/absent ${ty.present}/${ty.absent} not shown: ${text.slice(0, 200)}`);
      lines.push(`${ty.label}: headcount ${ty.headcount}, ${ty.present} present, ${ty.absent} absent, rate ${ty.attendanceRate == null ? '—' : Math.round(ty.attendanceRate * 100) + '%'}`);
    }
    assert(split.types.some((x) => x.employmentType === 'IN_HOUSE' && x.headcount > 0) && split.types.some((x) => x.employmentType === 'CONTRACT' && x.headcount > 0), `the sample company should have both in-house and contract staff rostered: ${JSON.stringify(split.types.map((x) => [x.employmentType, x.headcount]))}`);
    assert(split.types.reduce((a, x) => a + x.headcount, 0) === split.total.headcount, `In-house + Contract headcount ≠ total ${split.total.headcount}`);
    if (split.agencies?.length) {
      await page.getByRole('heading', { name: 'By agency' }).first().waitFor({ timeout: 5000 });
      for (const a of split.agencies.filter((x) => x.agency).slice(0, 5)) await page.getByRole('cell', { name: a.agency, exact: true }).first().waitFor({ timeout: 5000 });
      lines.push(`agencies: ${split.agencies.map((a) => `${a.agency ?? 'No agency'} ${a.headcount}`).join(', ')}`);
    }
    for (const l of lines) t.note(l);
    await t.shot(page, 'inhouse-contract');
  });

  suite.flow('employee monthly report: day table, totals, exports and bulk', role, async (t) => {
    const page = await t.page();
    await open(page, '/reports', { heading: 'Reports' });
    await page.getByRole('link', { name: 'Employee monthly report' }).first().click();
    await page.waitForURL(/\/reports\/employee-month/, { timeout: 20_000 });
    await page.getByRole('heading', { level: 1, name: 'Employee monthly report' }).waitFor({ timeout: 20_000 });
    await page.getByText('Choose an employee', { exact: true }).first().waitFor({ timeout: 10_000 });
    const emp = page.getByLabel('Employee', { exact: true }).first();
    await page.waitForFunction(() => document.querySelectorAll('select[aria-label="Employee"] option').length > 1, null, { timeout: 20_000 });
    const options = await emp.locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: (o.textContent ?? '').trim() })).filter((o) => o.v));
    assert(options.length > 10, `the employee picker lists only ${options.length} employees for the owner`);
    t.data.ownerEmployeeMonthOptions = options.length;
    const m = prevMonth();
    await page.getByLabel('Month', { exact: true }).fill(m);
    const pick = options[0];
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes(`/reports/employee-month/${pick.v}`) && r.url().includes(`month=${m}`), { timeout: 30_000 }),
      emp.selectOption(pick.v),
    ]);
    assert(resp.status() === 200, `GET employee-month → ${resp.status()} ${await resp.text()}`);
    const s = await resp.json();
    await page.getByRole('heading', { name: 'Day by day' }).waitFor({ timeout: 20_000 });
    const days = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate();
    const rows = await page.locator('table').filter({ has: page.getByRole('columnheader', { name: 'Worked' }) }).locator('tbody tr').count();
    assert(rows >= days, `day table has ${rows} rows for a ${days}-day month`);
    const totals = ((await page.getByLabel('Month totals').textContent()) ?? '').replace(/\s+/g, ' ');
    const tt = s.totals ?? {};
    assert(totals.includes(`Present${tt.present}of ${tt.scheduled} rostered`), `"Present" total in the UI (${totals.slice(0, 120)}) vs API ${tt.present}`);
    assert(totals.includes(`of ${tt.scheduled} rostered`), `rostered days ${tt.scheduled} not shown: ${totals.slice(0, 160)}`);
    t.note(`${pick.t} ${m}: ${rows} day rows; totals ${totals.slice(0, 200)}`);
    assert(new URL(page.url()).search.includes(`employeeId=${pick.v}`), `the address does not follow the choice: ${page.url()}`);
    await t.shot(page, 'statement');
    // Exports for one employee and the bulk "All employees"
    const ex = await downloadEveryMenu(suite, page, page.locator('main'), 'employee-month');
    for (const d of ex.done) t.note(d);
    assert(ex.menus.includes('Export') && ex.menus.includes('All employees (PDF / Excel)'), `menus: ${ex.menus.join(', ')}`);
    assert(!ex.failures.length, `employee monthly exports failed:\n${describeFailures(ex.failures)}`);
    assert(ex.done.filter((d) => /^Export › /.test(d) && !/disabled$/.test(d)).length === 3, `single-employee Export did not give CSV, Excel and PDF: ${ex.done.join('; ')}`);
    assert(ex.done.filter((d) => /^All employees/.test(d) && !/disabled$/.test(d)).length === 2, 'All employees did not give PDF and Excel');
    // The drawer's Monthly report link opens the same page for that employee
    if (t.data.contractEmployeeId) {
      await open(page, `/reports/employee-month?employeeId=${t.data.contractEmployeeId}`, { heading: 'Employee monthly report' });
      await page.waitForFunction(() => document.querySelectorAll('select[aria-label="Employee"] option').length > 1, null, { timeout: 20_000 });
      assert((await emp.inputValue()) === t.data.contractEmployeeId, 'opening with ?employeeId= does not pick that employee');
    }
  }, { timeout: 300_000 });

  suite.flow('absences: type/agency filters and every export', role, async (t) => {
    const page = await t.page();
    await open(page, '/absences', { heading: 'Absence events' });
    for (const v of ['CONTRACT', 'IN_HOUSE', '']) {
      const [resp] = await Promise.all([
        page.waitForResponse((r) => /\/api\/v1\/absence-intervals\?/.test(r.url()) && (v ? r.url().includes(`employmentType=${v}`) : !r.url().includes('employmentType=')), { timeout: 15_000 }).catch(() => null),
        page.getByLabel('Employment type', { exact: true }).first().selectOption(v),
      ]);
      assert(!resp || resp.status() === 200, `absences with employment type ${v} → ${resp?.status()}`);
      if (v) assert(!resp || resp.url().includes(`employmentType=${v}`), `the absences request does not carry employmentType=${v}`);
      await settle(page, 4000);
    }
    const ex = await downloadEveryMenu(suite, page, page.locator('main'), 'absences');
    assert(ex.menus.length > 0, 'no Export menu on Absences');
    for (const d of ex.done) t.note(d);
    assert(!ex.failures.length, `Absences exports failed:\n${describeFailures(ex.failures)}`);
  });

  suite.flow('payroll: salary sheet and register exports in every format', role, async (t) => {
    const page = await t.page();
    await open(page, '/payroll', { heading: 'Payroll' });
    if (await visible(page.getByText('Payroll is not part of this release'), 1000)) skip('payroll is switched off on this server');
    const results = [];
    for (const m of [curMonth(), prevMonth()]) {
      await page.getByLabel('Month', { exact: true }).first().fill(m);
      await settle(page, 8000);
      // Approval workflow: a month not approved yet has its salary files locked (Export disabled, API 409).
      const wf = (await apiGet(page, `/payroll/${m}`)).body?.workflow;
      if (wf && wf.downloadsAllowed === false) {
        const btn = page.locator('main').getByRole('button', { name: 'Export', exact: true }).first();
        assert(await btn.isDisabled(), `${m} (${wf.state}): the payroll Export menu is enabled before approval`);
        for (const p of [`/payroll/${m}/salary.csv`, `/payroll/${m}/register?format=xlsx`]) {
          const r = await apiGet(page, p);
          assert(r.status === 409 && r.body?.error?.code === 'NOT_APPROVED', `${p} before approval → ${r.status} ${r.body?.error?.code}`);
        }
        t.note(`${m}: ${wf.state}, Export locked, files 409 NOT_APPROVED`);
        continue;
      }
      // The menu is locked ("Loading…") until the month's data has arrived.
      await exportTriggers(page.locator('main')).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
      const ex = await downloadEveryMenu(suite, page, page.locator('main'), `payroll-${m}`);
      for (const d of ex.done) t.note(`${m}: ${d}`);
      assert(ex.done.some((d) => /Salary sheet/.test(d)) && ex.done.some((d) => /Payroll register/.test(d)), `${m}: the payroll Export menu lacks the salary sheet or the register: ${ex.done.join('; ')}`);
      results.push(...ex.failures.map((f) => ({ ...f, what: `${m} ${f.what}` })));
    }
    assert(!results.length, `payroll exports failed:\n${describeFailures(results)}`);
  }, { timeout: 300_000 });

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
    // The bonus shows in the earnings columns, not as its note: check the month's data instead.
    let found = false;
    for (let i = 0; i < 15 && !found; i++) {
      found = JSON.stringify((await apiGet(page, `/payroll/${curMonth()}`)).body ?? '').includes('E2E bonus');
      if (!found) await page.waitForTimeout(1000);
    }
    assert(found, 'the E2E bonus adjustment is not in GET /payroll/<month>');
    if (await visible(a, 500)) await page.keyboard.press('Escape');
    t.note(`${rows} people on the current month`);
    await t.shot(page, 'payroll');
  });

  suite.flow('payroll deduction settings PF / ESI / PT save', role, async (t) => {
    const page = await t.page();
    await open(page, '/payroll', { heading: 'Payroll' });
    if (await visible(page.getByText('Payroll is not part of this release'), 1000)) skip('payroll is switched off on this server');
    await page.getByRole('button', { name: 'Deduction settings' }).click();
    const d = dialog(page, 'Deduction settings');
    await d.getByRole('button', { name: 'Review and save' }).waitFor({ timeout: 20_000 });
    for (const [box, fields] of [
      [/PF applies \(deduct the employee.s PF share\)/, []], // label since the per-employee PF option
      [/Deduct the employee.s ESI share/, []],
      [/Deduct professional tax/, []],
    ]) {
      const cb = d.getByRole('checkbox', { name: box });
      if (!(await cb.isChecked())) await cb.check();
      void fields;
    }
    // PF: 12 % of a 50 % basic share, capped at 15 000; ESI 0.75 % up to 21 000; PT 200 a month.
    const pf = d.getByRole('group', { name: 'Provident fund (PF)' });
    await pf.getByLabel('Employee rate (%)').fill('12');
    await pf.getByLabel('Basic share (%)').fill('50');
    const esi = d.getByRole('group', { name: 'ESI' });
    await esi.getByLabel('Employee rate (%)').fill('0.75');
    await esi.getByLabel(/Gross up to/).fill('21000');
    await d.getByRole('group', { name: 'Professional tax' }).getByLabel(/Amount/).fill('200');
    await d.getByRole('button', { name: 'Review and save' }).click();
    await d.getByText('Save these deduction settings?').waitFor({ timeout: 10_000 });
    const summary = ((await d.textContent()) ?? '').replace(/\s+/g, ' ');
    await t.shot(page, 'settings-review');
    await d.getByRole('button', { name: 'Save settings' }).click();
    await toast(page, 'Deduction settings saved');
    const s = await apiGet(page, '/payroll/settings');
    assert(s.status === 200, `GET /payroll/settings → ${s.status}`);
    const flat = JSON.stringify(s.body);
    t.note(`review: ${summary.slice(0, 220)}`);
    t.note(`saved: ${flat.slice(0, 300)}`);
    const b = s.body?.settings ?? s.body;
    const pfOn = b?.pf?.enabled ?? b?.pfEnabled;
    const esiOn = b?.esi?.enabled ?? b?.esiEnabled;
    const ptOn = b?.professionalTax?.enabled ?? b?.pt?.enabled ?? b?.ptEnabled;
    assert(pfOn === true && esiOn === true && ptOn === true, `settings after save: PF ${pfOn}, ESI ${esiOn}, PT ${ptOn}`);
    t.data.statutoryOn = true;
  });

  suite.flow('payroll pay form TDS, register deductions and totals, approval waits for month end', role, async (t) => {
    const page = await t.page();
    await open(page, '/payroll', { heading: 'Payroll' });
    if (await visible(page.getByText('Payroll is not part of this release'), 1000)) skip('payroll is switched off on this server');
    const m = curMonth();
    await page.getByLabel('Month', { exact: true }).first().fill(m);
    await settle(page, 8000);
    // Set pay with a monthly TDS on the first row
    const setPay = page.getByRole('button', { name: 'Set pay' }).first();
    await setPay.waitFor({ timeout: 20_000 });
    const rowEl = setPay.locator('xpath=ancestor::tr[1]');
    const who = ((await rowEl.locator('td').first().textContent()) ?? '').trim();
    await setPay.click();
    const d = dialog(page, /Pay for /);
    await d.waitFor();
    const name = ((await d.locator('h1,h2,h3').first().textContent()) ?? '').replace(/^Pay for /, '').trim();
    await d.getByLabel('Paid').selectOption('MONTHLY');
    await d.getByLabel(/^Amount/).fill('30000');
    // Per-employee switches ("PF applies …" since the per-employee statutory options).
    for (const box of [/^PF applies/, /^ESI applies/, /^PT applies/]) {
      const cb = d.getByRole('checkbox', { name: box });
      if (!(await cb.isChecked())) await cb.check();
    }
    // With automatic TDS for the company, a fixed monthly amount is chosen per employee first.
    const tdsMode = d.getByLabel('TDS (income tax)');
    if (await tdsMode.isVisible().catch(() => false)) await tdsMode.selectOption('MANUAL');
    await d.getByLabel('TDS per month (₹)').fill('1500');
    await t.shot(page, 'pay-form');
    const [saveResp] = await Promise.all([
      page.waitForResponse((r) => /\/payroll\/pay\//.test(r.url()) && r.request().method() === 'PUT', { timeout: 20_000 }),
      d.getByRole('button', { name: 'Save pay' }).click(),
    ]);
    assert(saveResp.status() < 300, `PUT pay → ${saveResp.status()} ${await saveResp.text()}`);
    await d.waitFor({ state: 'detached', timeout: 20_000 });
    const empId = saveResp.url().match(/\/pay\/([0-9a-f-]{36})/)?.[1];
    // The register (API and table) carries the TDS, and the footer totals equal the sum of rows
    await settle(page, 6000);
    const reg = await apiGet(page, `/payroll/${m}/register`);
    assert(reg.status === 200, `GET register → ${reg.status}`);
    const row = reg.body.rows.find((r) => r.employeeId === empId) ?? reg.body.rows.find((r) => r.fullName === name);
    assert(row, `register has no row for ${name} (${empId})`);
    assert(Number(row.deductions.tds) === 1500, `${name}: TDS in the register is ${row.deductions.tds}, expected 1500 (unless pay is too low: earned ${JSON.stringify(row.earnings)})`);
    t.note(`${name}: earnings ${JSON.stringify(row.earnings).slice(0, 120)}; deductions ${JSON.stringify(row.deductions)}`);
    const tot = reg.body.totals;
    const sum = (f) => reg.body.rows.reduce((a, r) => a + Number(f(r) ?? 0), 0);
    const near = (a, b) => Math.abs(a - b) < 1.01;
    assert(tot.employees === reg.body.rows.length, `totals.employees ${tot.employees} ≠ ${reg.body.rows.length} rows`);
    assert(near(sum((r) => r.netPay), tot.netPay), `sum of row net pay ${sum((r) => r.netPay)} ≠ totals.netPay ${tot.netPay}`);
    assert(near(sum((r) => r.deductions.tds), tot.deductions.tds), `sum of row TDS ${sum((r) => r.deductions.tds)} ≠ totals ${tot.deductions.tds}`);
    for (const k of ['pf', 'esi', 'professionalTax']) assert(near(sum((r) => r.deductions[k]), tot.deductions[k]), `sum of row ${k} ≠ totals ${tot.deductions[k]}`);
    assert(tot.deductions.pf > 0 && tot.deductions.esi >= 0 && tot.deductions.professionalTax > 0, `statutory deductions after turning them on: ${JSON.stringify(tot.deductions)}`);
    const foot = page.locator('main table tfoot tr').first();
    await foot.waitFor({ timeout: 10_000 });
    const footText = ((await foot.textContent()) ?? '').replace(/\s+/g, ' ');
    assert(footText.includes(`Total · ${tot.employees}`), `register footer: ${footText.slice(0, 120)}`);
    const inr = (n) => Math.round(n).toLocaleString('en-IN');
    assert(footText.includes(inr(tot.netPay)), `register footer does not show net ${inr(tot.netPay)}: ${footText}`);
    t.note(`register totals: ${tot.employees} employees, net ₹${inr(tot.netPay)}, TDS ₹${inr(tot.deductions.tds)}, PF ₹${inr(tot.deductions.pf)}, ESI ₹${inr(tot.deductions.esi)}, PT ₹${inr(tot.deductions.professionalTax)}`);
    // "Approve month" is disabled until the month has ended, and says when
    const approve = page.getByRole('button', { name: 'Approve month' });
    await approve.waitFor({ timeout: 10_000 });
    assert(await approve.isDisabled(), `"Approve month" is enabled for the current month ${m}`);
    // Before the approval workflow the note was #approve-not-yet; with it, #workflow-blocked under the buttons.
    const why = ((await page.locator('#approve-not-yet, #workflow-blocked').first().textContent().catch(() => '')) ?? '').trim();
    assert(/You can (send or )?approve \w+ after it ends on \d+ \w{3}\./.test(why), `no "You can approve … after it ends" note: "${why}"`);
    t.note(`current month: Approve disabled — "${why}"`);
    const direct = await apiSend(page, 'POST', `/payroll/${m}/approve`, {});
    assert(direct.status >= 400 && direct.status < 500, `POST /payroll/${m}/approve for the running month → ${direct.status} ${JSON.stringify(direct.body)}`);
    t.note(`API refuses approving ${m}: ${direct.status} ${direct.body?.error?.code ?? ''} "${direct.body?.error?.message ?? ''}"`);
    await t.shot(page, 'register');
    void who;
  });

  suite.flow('payroll approve a past (reopened) month with its totals, payslip page and PDF', role, async (t) => {
    const page = await t.page();
    await open(page, '/payroll', { heading: 'Payroll' });
    if (await visible(page.getByText('Payroll is not part of this release'), 1000)) skip('payroll is switched off on this server');
    const month = page.getByLabel('Month').first();
    const payslip = page.getByRole('link', { name: 'Payslip' });
    const approve = page.getByRole('button', { name: 'Approve month' });
    // The sample history has already approved (and paid) past months: reopen last month, confirm any open
    // days (the Overview's daily close, via its API), approve it again with the totals dialog, mark it paid.
    const m = prevMonth();
    await month.fill(m);
    await settle(page, 8000);
    const reopen = page.getByRole('button', { name: 'Reopen', exact: true });
    if (await visible(reopen, 5000)) {
      await reopen.click();
      const d = dialog(page, /Reopen /);
      await d.getByLabel(/Reason/).fill('E2E: reopen to test approval');
      await d.getByRole('button', { name: 'Reopen month' }).click();
      await d.waitFor({ state: 'detached', timeout: 20_000 });
      await approve.waitFor({ timeout: 20_000 });
      t.note(`reopened ${m}`);
    }
    const un = await apiGet(page, `/insights/unconfirmed?month=${m}`);
    const days = un.body?.days ?? [];
    for (const day of days) {
      const r = await apiSend(page, 'POST', '/insights/day/close', { date: day, note: 'E2E daily close' });
      assert(r.status < 300, `closing ${day} → ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
    t.note(`confirmed ${days.length} open day(s)${days.length ? `: ${days.join(', ')}` : ''}`);
    await page.reload();
    await month.fill(m);
    await settle(page, 8000);
    await approve.waitFor({ timeout: 20_000 });
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => /Approve month/.test(b.textContent ?? '') && !b.disabled), null, { timeout: 20_000 }).catch(() => undefined);
    assert(await approve.isEnabled(), `"Approve month" is still disabled for the ended month ${m} after confirming its days: ${(await page.locator('#approve-not-yet, #workflow-blocked').first().textContent().catch(() => '')) ?? ''}`);
    const reg = await apiGet(page, `/payroll/${m}/register`);
    const tot = reg.body?.totals;
    await approve.click();
    const dlg = dialog(page, /Approve payroll for /);
    await dlg.waitFor({ timeout: 10_000 });
    const dtext = ((await dlg.textContent()) ?? '').replace(/\s+/g, ' ');
    const inr = (n) => Math.round(n).toLocaleString('en-IN');
    for (const k of ['Employees paid', 'Gross earnings', 'Deductions', 'Net pay']) assert(dtext.includes(k), `the approval dialog lacks "${k}": ${dtext.slice(0, 300)}`);
    if (tot) {
      assert(dtext.includes(`Employees paid${tot.employees}`) || dtext.includes(`Employees paid ${tot.employees}`), `approval dialog employees vs register ${tot.employees}: ${dtext.slice(0, 200)}`);
      assert(dtext.includes(inr(tot.netPay)), `approval dialog does not show the register's net pay ₹${inr(tot.netPay)}: ${dtext.slice(0, 300)}`);
    }
    t.note(`approval dialog: ${dtext.slice(0, 260)}`);
    await t.shot(page, 'approve-dialog');
    await dlg.getByRole('button', { name: 'Approve and lock month' }).click();
    const outcome = await Promise.race([
      page.getByText('Payroll approved and locked').first().waitFor({ timeout: 30_000 }).then(() => 'ok'),
      dlg.locator('[role="alert"]').filter({ hasText: /\S{4,}/ }).first().waitFor({ timeout: 30_000 }).then(() => 'error'),
    ]);
    if (outcome === 'error') throw new Error(`approving ${m} failed: ${await dlg.locator('[role="alert"]').filter({ hasText: /\S{4,}/ }).first().textContent()}`);
    t.note(`approved ${m} in the UI`);
    const paid = page.getByRole('button', { name: 'Mark as paid' });
    if (await visible(paid, 5000)) {
      await paid.click();
      await page.getByRole('dialog').getByRole('button', { name: 'Mark as paid' }).click();
      await page.getByText('Marked as paid').first().waitFor({ timeout: 20_000 });
      t.note('marked as paid');
    }
    await t.shot(page, 'approved');
    await payslip.first().click();
    await page.waitForURL(/\/payroll\/payslip\//, { timeout: 20_000 });
    await page.getByText('Net pay').first().waitFor({ timeout: 20_000 });
    const body = (await page.locator('main').textContent()) ?? '';
    assert(/₹\s?[\d,]+/.test(body), 'payslip shows no amounts');
    const f = await expectDownload(suite, page, page.getByRole('button', { name: 'Download PDF' }), 'pdf', 'payslip-pdf');
    t.note(`payslip PDF ${f.name} ${f.bytes} B`);
    t.data.payslipUrl = new URL(page.url()).pathname;
    t.data.payslipId = t.data.payslipUrl.split('/').pop();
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
    await open(page, '/team', { heading: /^(Supervisors|Team & roles)$/ });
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
