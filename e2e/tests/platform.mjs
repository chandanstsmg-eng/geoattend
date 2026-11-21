/** Flows as the PLATFORM ADMIN (/platform), including a company's owner being blocked while suspended. */
import { apiGet, assert, freshTotp, open, settle, signIn, skip, totp, visible } from '../lib/harness.mjs';

const DEPENDS = 'not run: depends on "create a company with its first owner", which did not pass';

const toast = (page, text) => page.getByText(text).first().waitFor({ timeout: 20_000 });
const dialog = (page, name) => (name ? page.getByRole('dialog', { name }) : page.getByRole('dialog')).last();

export { totp };

export default function platformFlows(suite, run) {
  const role = 'platform';
  const pw = `E2e-Platform-${run.tag}-9x`;
  const ownerPw = `E2e-Owner-${run.tag}-9x`;
  const company = `E2E Company ${run.tag}`;

  suite.flow('sign in with the temporary password and choose a new one', role, async (t) => {
    const page = await t.page();
    const pa = t.state.platformAdmin;
    // A rerun on the same stack: the temporary password was already replaced by an earlier run.
    const current = pa.password ?? pa.tempPassword;
    const r = await signIn(page, { email: pa.email, password: current, newPassword: pw, platform: true, totpSecret: pa.totpSecret });
    assert(r.ok, `platform sign-in failed: ${r.error}`);
    t.note(r.changedPassword ? 'temporary password changed at first sign-in' : 'signed in (password already changed by an earlier run)');
    t.data.platformPassword = r.changedPassword ? pw : current;
    if (r.changedPassword) {
      pa.password = pw;
      suite.saveState?.();
    }
    await page.goto('/platform', { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { level: 1, name: 'Platform overview' }).waitFor({ timeout: 30_000 });
    await t.shot(page, 'overview');
  });

  suite.flow('overview and companies list', role, async (t) => {
    const page = await t.page();
    await open(page, '/platform', { heading: 'Platform overview' });
    await open(page, '/platform/companies', { heading: 'Companies' });
    await page.getByText('Sample company').first().waitFor({ timeout: 15_000 });
    await page.getByLabel('Search companies').fill('Sample');
    await settle(page);
    await page.getByText('Sample company').first().waitFor();
    await open(page, '/platform/editions', { heading: 'Editions' });
    await open(page, '/platform/settings', { heading: 'Platform settings' });
    await t.shot(page, 'settings');
  });

  suite.flow('create a company with its first owner', role, async (t) => {
    const page = await t.page();
    await open(page, '/platform/companies/new', { heading: 'New company' });
    await page.getByLabel('Company name').fill(company);
    await page.getByLabel('Phone', { exact: true }).fill('+91 80 2222 3333');
    await page.getByLabel('Full name').fill(`E2E Owner ${run.tag}`);
    await page.getByLabel(/^E-mail/).fill(`owner.${run.tag}@e2e.test`);
    await page.getByLabel('First sign-in').selectOption('temporary-password');
    await page.getByRole('button', { name: 'Create company' }).click();
    await page.getByRole('heading', { level: 1, name: `${company} created` }).waitFor({ timeout: 30_000 });
    const secret = ((await page.locator('p.font-mono.select-all').first().textContent()) ?? '').trim();
    assert(secret.length >= 8, 'no temporary password shown for the first owner');
    t.data.newOwner = { email: `owner.${run.tag}@e2e.test`, password: secret };
    await t.shot(page, 'created');
    await page.getByRole('link', { name: 'Open company' }).click();
    await page.waitForURL(/\/platform\/companies\/[0-9a-f-]{36}/, { timeout: 20_000 });
    t.data.companyUrl = new URL(page.url()).pathname;
  });

  suite.flow('new company owner signs in and changes the temporary password', 'newowner', async (t) => {
    if (!t.data.newOwner) skip(DEPENDS);
    const page = await t.page();
    const r = await signIn(page, { ...t.data.newOwner, newPassword: ownerPw });
    assert(r.ok, `new owner sign-in failed: ${r.error}`);
    t.data.newOwner.password = ownerPw;
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { level: 1, name: 'Workforce Overview' }).waitFor({ timeout: 30_000 });
    await t.shot(page, 'overview');
  });

  suite.flow('invite another owner', role, async (t) => {
    if (!t.data.companyUrl) skip(DEPENDS);
    const page = await t.page();
    await open(page, t.data.companyUrl);
    await page.getByRole('button', { name: 'Add owner…' }).click();
    const d = dialog(page, 'Add an owner');
    await d.getByLabel('Full name').fill(`E2E Second Owner ${run.tag}`);
    await d.getByLabel('E-mail').fill(`owner2.${run.tag}@e2e.test`);
    const first = d.getByLabel('First sign-in');
    if (await visible(first, 500)) await first.selectOption('invitation');
    await d.getByRole('button', { name: 'Add owner' }).click();
    const details = dialog(page, 'Owner sign-in details');
    await details.waitFor({ timeout: 20_000 });
    const link = ((await details.locator('p.font-mono').first().textContent()) ?? '').trim();
    assert(/accept-invite/.test(link), `invitation link not shown: ${link}`);
    t.note(`invitation link shown (${link.replace(/token=.*/, 'token=…')})`);
    t.data.inviteLink = link;
    await t.shot(page, 'invited');
    await page.keyboard.press('Escape');
    // The link opens the accept page
    const p2 = await suite.browser.newPage({ baseURL: suite.baseURL });
    await p2.goto(link.replace(/^https?:\/\/[^/]+/, ''), { waitUntil: 'domcontentloaded' });
    await p2.getByLabel('Choose a password').waitFor({ timeout: 20_000 });
    await p2.close();
  });

  suite.flow('change edition and modules', role, async (t) => {
    if (!t.data.companyUrl) skip(DEPENDS);
    const page = await t.page();
    await open(page, t.data.companyUrl);
    const edition = page.getByLabel('Edition', { exact: true });
    const opts = await edition.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
    const current = await edition.inputValue();
    const other = opts.find((o) => o !== current);
    if (other) await edition.selectOption(other);
    const payroll = page.getByRole('checkbox', { name: 'Payroll' });
    if (await visible(payroll, 1000)) await payroll.setChecked(!(await payroll.isChecked()));
    const reason = page.getByLabel('Reason (optional)');
    if (await visible(reason, 500)) await reason.fill('E2E edition change');
    await page.getByRole('button', { name: 'Save subscription' }).click();
    await page.getByText(/saved|updated/i).first().waitFor({ timeout: 20_000 });
    t.note(`edition ${current} → ${other ?? current}; payroll module toggled`);
    await t.shot(page, 'edition');
  });

  suite.flow('suspend blocks the company owner; reactivate restores access', role, async (t) => {
    if (!t.data.companyUrl) skip(DEPENDS);
    const page = await t.page();
    await open(page, t.data.companyUrl);
    await page.getByRole('button', { name: 'Suspend…' }).click();
    const d = dialog(page, /Suspend /);
    await d.getByLabel('Reason').fill('E2E suspension check');
    await d.getByRole('button', { name: 'Suspend company' }).click();
    await toast(page, 'Company suspended');
    await page.getByText('E2E suspension check').first().waitFor({ timeout: 10_000 }).then(() => t.note('suspension reason shown on the company page')).catch(() => t.note('suspension reason not shown on the company page (it is in the audit log)'));
    await t.shot(page, 'suspended');
    // The owner's open session is refused
    const ownerPage = await suite.page('newowner');
    const me = await apiGet(ownerPage, '/auth/me');
    assert(me.status === 403 && me.body?.error?.code === 'COMPANY_SUSPENDED', `suspended owner's session: ${me.status} ${JSON.stringify(me.body?.error)}`);
    // A fresh sign-in is refused with the suspension message
    const fresh = await suite.browser.newContext({ baseURL: suite.baseURL });
    const fp = await fresh.newPage();
    const r = await signIn(fp, t.data.newOwner);
    assert(!r.ok && /suspended/i.test(r.error ?? ''), `suspended owner could sign in: ${JSON.stringify(r)}`);
    t.note(`sign-in refused: "${r.error}"`);
    await fp.screenshot({ path: suite.shotPath('platform-suspended-owner-login') });
    // Reactivate
    await page.getByRole('button', { name: 'Reactivate…' }).click();
    const d2 = dialog(page, /Reactivate /);
    await d2.getByLabel('Reason').fill('E2E reactivation');
    await d2.getByRole('button', { name: 'Reactivate company' }).click();
    await toast(page, 'Company reactivated');
    assert(!(await visible(page.getByRole('button', { name: 'Reactivate…' }), 2000)), 'still shows Reactivate after reactivating');
    const r2 = await signIn(fp, t.data.newOwner);
    assert(r2.ok, `owner cannot sign in after reactivation: ${r2.error}`);
    await fp.getByRole('heading', { level: 1, name: 'Workforce Overview' }).waitFor({ timeout: 30_000 });
    await fresh.close();
    await ownerPage.close();
  });

  suite.flow('renew the subscription', role, async (t) => {
    if (!t.data.companyUrl) skip(DEPENDS);
    const page = await t.page();
    await open(page, t.data.companyUrl);
    await page.getByRole('button', { name: 'Renew or extend…' }).click();
    const d = dialog(page, /Renew /);
    const ext = d.getByLabel('Extend by');
    if (await visible(ext, 500)) {
      await ext.selectOption('days');
      await d.getByLabel('Days').fill('30');
    }
    await d.getByRole('button', { name: 'Renew', exact: true }).click();
    await toast(page, 'Subscription renewed');
    await d.waitFor({ state: 'detached', timeout: 20_000 });
    await t.shot(page, 'renewed');
  });

  suite.flow('platform audit log records the changes', role, async (t) => {
    const page = await t.page();
    await open(page, '/platform/audit', { heading: 'Platform audit log' });
    const text = (await page.locator('main').textContent()) ?? '';
    const want = ['suspend', 'reactivat', 'renew', 'creat'];
    const missing = want.filter((w) => !new RegExp(w, 'i').test(text));
    assert(!missing.length, `audit log lacks: ${missing.join(', ')}`);
    await t.shot(page, 'audit');
  });

  suite.flow('companies list: status and edition filters, sort', role, async (t) => {
    const page = await t.page();
    await open(page, '/platform/companies', { heading: 'Companies' });
    const rows = page.locator('main tbody tr');
    await rows.first().waitFor({ timeout: 15_000 });
    const all = await rows.count();
    const status = page.getByLabel('Status', { exact: true });
    const sopts = await status.locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: (o.textContent ?? '').trim() })));
    const seen = [];
    for (const o of sopts.filter((x) => x.v)) {
      await status.selectOption(o.v);
      await settle(page, 4000);
      const n = (await visible(rows, 1500)) ? await rows.count() : 0;
      const texts = n ? await page.locator('main tbody tr td:nth-child(2)').allTextContents() : [];
      seen.push(`${o.t}: ${n}`);
      // every listed company shows the chosen status
      if (n && !/All|Any/i.test(o.t)) assert(texts.every((x) => x.toLowerCase().includes(o.t.toLowerCase().split(' ')[0])), `status filter ${o.t} lists other statuses: ${texts.join(', ')}`);
    }
    await status.selectOption('');
    const edition = page.getByLabel('Edition', { exact: true });
    const eopts = await edition.locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: (o.textContent ?? '').trim() })).filter((o) => o.v));
    for (const o of eopts) {
      await Promise.all([page.waitForResponse((r) => r.url().includes('/companies?') && r.url().includes(`edition=${o.v}`), { timeout: 15_000 }).catch(() => null), edition.selectOption(o.v)]);
      await page.waitForTimeout(500);
      await settle(page, 4000);
      const texts = (await visible(rows, 1500)) ? await page.locator('main tbody tr td:nth-child(3)').allTextContents() : [];
      seen.push(`${o.t}: ${texts.length}`);
      assert(texts.every((x) => x.includes(o.t)), `edition filter ${o.t} lists ${texts.join(', ')}`);
    }
    await edition.selectOption('');
    // Desktop sorts by the column headers (the "Sort by" select is the phone layout's).
    const names = () => page.locator('main tbody tr td:nth-child(1)').allTextContents().then((xs) => xs.map((x) => x.trim()));
    const sorts = [];
    for (const col of ['Company', 'Subscription ends']) {
      const th = page.locator('main thead th').filter({ hasText: col }).first();
      const btn = th.getByRole('button');
      await btn.click();
      await settle(page, 2000);
      const a1 = await th.getAttribute('aria-sort');
      const first = await names();
      await btn.click();
      await settle(page, 2000);
      const a2 = await th.getAttribute('aria-sort');
      const second = await names();
      assert(a1 !== 'none' && a2 !== 'none' && a1 !== a2, `${col}: aria-sort ${a1} → ${a2}`);
      if (col === 'Company') assert(JSON.stringify(second) === JSON.stringify([...first].reverse()), `sorting by Company the other way does not reverse the list:\n${first.join(' | ')}\n${second.join(' | ')}`);
      sorts.push(`${col} ${a1}/${a2}`);
    }
    t.note(`${all} companies; ${seen.join('; ')}; sorts: ${sorts.join(', ')}`);
    await t.shot(page, 'companies');
  });

  suite.flow('company detail opens for the sample (default, migration-created) company', role, async (t) => {
    const page = await t.page();
    await open(page, '/platform/companies', { heading: 'Companies' });
    const [resp] = await Promise.all([
      page.waitForResponse((r) => /\/api\/v1\/platform\/companies\/[0-9a-f-]{36}(\?|$)/.test(r.url()), { timeout: 20_000 }),
      page.getByRole('row', { name: /Open Sample company/ }).first().click(),
    ]);
    const body = await resp.text();
    await settle(page);
    await t.shot(page, 'sample-company');
    assert(resp.status() === 200, `GET ${new URL(resp.url()).pathname} → ${resp.status()} ${body.slice(0, 200)}`);
    await page.getByText('Active employees').first().waitFor({ timeout: 20_000 });
  });

  suite.flow('company detail: usage figures', role, async (t) => {
    if (!t.data.companyUrl) skip(DEPENDS);
    const page = await t.page();
    await open(page, t.data.companyUrl);
    await page.getByText('Active employees').first().waitFor({ timeout: 20_000 });
    const card = page.locator('section, div').filter({ has: page.getByText('Usage', { exact: true }) }).filter({ hasText: 'Active employees' }).last();
    const text = ((await card.textContent()) ?? '').replace(/\s+/g, ' ');
    for (const k of ['Active employees', 'Active supervisors', 'Owners', 'Workplaces', 'Last activity']) assert(text.includes(k), `Usage lacks "${k}": ${text.slice(0, 200)}`);
    assert(/Active employees\s*0/.test(text) && /Owners\s*[12](?!\d)/.test(text), `Usage of the new company (0 employees, 1–2 owners) shows: ${text.slice(0, 200)}`);
    t.note(text.slice(0, 260));
    await t.shot(page, 'usage');
  });

  suite.flow('owners: resend invitation and password-reset link', role, async (t) => {
    if (!t.data.companyUrl) skip(DEPENDS);
    const page = await t.page();
    await open(page, t.data.companyUrl);
    // The second owner never signed in: send the invitation again
    const again = page.getByRole('button', { name: 'Send invitation again' });
    await again.first().waitFor({ timeout: 15_000 });
    await again.first().click();
    await dialog(page, /a new invitation\?/).getByRole('button', { name: 'Send invitation' }).click();
    const details = dialog(page, 'Owner sign-in details');
    await details.waitFor({ timeout: 20_000 });
    const link = ((await details.locator('p.font-mono').first().textContent()) ?? '').trim();
    assert(/accept-invite/.test(link), `new invitation link not shown: ${link}`);
    assert(!t.data.inviteLink || link !== t.data.inviteLink, 'the resent invitation link is the same as the first one');
    t.note('a new invitation link was shown (different from the first)');
    await t.shot(page, 'reinvited');
    await page.keyboard.press('Escape');
    const p2 = await suite.browser.newPage({ baseURL: suite.baseURL });
    await p2.goto(link.replace(/^https?:\/\/[^/]+/, ''), { waitUntil: 'domcontentloaded' });
    await p2.getByLabel('Choose a password').waitFor({ timeout: 20_000 });
    await p2.close();
    // The first owner has signed in: e-mail a password-reset link
    const reset = page.getByRole('button', { name: 'Send password-reset link' });
    await reset.first().waitFor({ timeout: 10_000 });
    const [resp] = await Promise.all([
      page.waitForResponse((r) => /\/owners\/[0-9a-f-]{36}\/password-reset/.test(r.url()), { timeout: 20_000 }),
      (async () => {
        await reset.first().click();
        await dialog(page, /password-reset link\?/).getByRole('button', { name: 'Send reset link' }).click();
      })(),
    ]);
    const body = await resp.json().catch(() => null);
    assert(resp.status() < 300, `password-reset → ${resp.status()} ${JSON.stringify(body)}`);
    const note = ((await page.locator('main [role="status"], main [role="alert"], main div').filter({ hasText: body?.message ?? '§' }).last().textContent().catch(() => '')) ?? '').trim();
    assert(body?.message && note.includes(body.message), `the reset result is not shown on the page: ${JSON.stringify(body)}`);
    t.note(`reset link: emailed=${body.emailed}; "${body.message}"`);
    await t.shot(page, 'reset');
  });

  suite.flow('two-step sign-in: enrol (QR), sign out, sign in with TOTP and with a recovery code, require it', role, async (t) => {
    const page = await t.page();
    const pa = t.state.platformAdmin;
    const password = t.data.platformPassword ?? pa.password ?? pa.tempPassword;
    await open(page, '/platform/account', { heading: 'Your account' });
    if (pa.totpSecret) skip('two-step sign-in was enrolled by an earlier run on this stack');
    await page.getByRole('button', { name: 'Set up two-step sign-in' }).click();
    await page.getByLabel('Your password').fill(password);
    await page.getByRole('button', { name: 'Continue' }).click();
    const qr = page.getByRole('img', { name: /QR code for the authenticator app/ });
    await qr.waitFor({ timeout: 20_000 });
    assert(/^data:image\/svg/.test((await qr.getAttribute('src')) ?? ''), 'the QR code is not an image');
    const secret = ((await page.locator('code.select-all').first().textContent()) ?? '').replace(/\s+/g, '');
    assert(/^[A-Z2-7]{16,}$/.test(secret), `setup key is not base32: ${secret}`);
    await t.shot(page, 'qr');
    // A wrong code is refused
    await page.getByLabel('Enter the 6-digit code the app now shows.').fill(String((Number(totp(secret)) + 1) % 1_000_000).padStart(6, '0'));
    await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
    await page.locator('[role="alert"]').filter({ hasText: /\S{4,}/ }).first().waitFor({ timeout: 10_000 });
    await page.getByLabel('Enter the 6-digit code the app now shows.').fill(await freshTotp(secret));
    await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
    const list = page.getByRole('list', { name: 'Recovery codes' });
    await list.waitFor({ timeout: 20_000 });
    const codes = (await list.locator('li').allTextContents()).map((c) => c.trim());
    assert(codes.length === 10, `${codes.length} recovery codes shown, expected 10`);
    pa.totpSecret = secret;
    suite.saveState?.();
    t.data.platformPassword = password;
    await t.shot(page, 'recovery-codes');
    const doneBtn = page.getByRole('button', { name: 'I have saved them' });
    assert(await doneBtn.isDisabled(), '"I have saved them" is enabled before the codes were copied or downloaded');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined);
    await page.getByRole('button', { name: 'Copy codes' }).click();
    await doneBtn.click();
    await page.getByText('Recovery codes left').waitFor({ timeout: 15_000 });
    // A second browser: password, then the authenticator code; sign out; then a recovery code
    const ctx = await suite.browser.newContext({ baseURL: suite.baseURL });
    const p = await ctx.newPage();
    const r1 = await signIn(p, { email: pa.email, password, platform: true, totpSecret: secret });
    assert(r1.ok && r1.secondStep, `TOTP sign-in: ${JSON.stringify(r1)}`);
    await p.getByRole('heading', { level: 1, name: 'Platform overview' }).waitFor({ timeout: 30_000 });
    await p.getByRole('button', { name: 'Sign out' }).first().click();
    await p.waitForURL(/\/platform\/login/, { timeout: 20_000 });
    const r2 = await signIn(p, { email: pa.email, password, platform: true, recoveryCode: codes[0] });
    assert(r2.ok && r2.secondStep, `recovery-code sign-in: ${JSON.stringify(r2)}`);
    await p.getByRole('heading', { level: 1, name: 'Platform overview' }).waitFor({ timeout: 30_000 });
    await p.goto('/platform/account');
    await p.getByText(/9 of 10/).waitFor({ timeout: 15_000 });
    await p.getByRole('button', { name: 'Sign out' }).first().click();
    await p.waitForURL(/\/platform\/login/, { timeout: 20_000 });
    // The used recovery code does not work twice; a wrong TOTP is refused
    const r3 = await signIn(p, { email: pa.email, password, platform: true, recoveryCode: codes[0] });
    assert(!r3.ok, 'a recovery code worked twice');
    t.note(`used recovery code refused: "${r3.error}"`);
    await ctx.close();
    // Require two-step sign-in for every platform administrator
    await open(page, '/platform/settings', { heading: 'Platform settings' });
    const req = page.getByRole('checkbox', { name: /Require two-step sign-in for all platform administrators/ });
    if (!(await req.isChecked())) await req.check();
    await page.getByRole('button', { name: 'Save security' }).click();
    await toast(page, 'Two-step sign-in is now required for every platform administrator');
    t.note(`enrolled (secret ${secret.length} chars, 10 recovery codes); TOTP sign-in, sign-out, recovery-code sign-in (9 of 10 left), reuse refused; "require two-step" saved`);
    await t.shot(page, 'required');
  }, { timeout: 300_000 });
}
