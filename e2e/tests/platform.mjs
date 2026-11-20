/** Flows as the PLATFORM ADMIN (/platform), including a company's owner being blocked while suspended. */
import crypto from 'node:crypto';
import { apiGet, assert, featureMissing, open, settle, signIn, skip, visible } from '../lib/harness.mjs';

const DEPENDS = 'not run: depends on "create a company with its first owner", which did not pass';

const toast = (page, text) => page.getByText(text).first().waitFor({ timeout: 20_000 });
const dialog = (page, name) => (name ? page.getByRole('dialog', { name }) : page.getByRole('dialog')).last();

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s) from a base32 secret. */
export function totp(secret, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secret.replace(/[\s=-]/g, '').toUpperCase();
  let bits = '';
  for (const c of clean) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = crypto.createHmac('sha1', key).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, '0');
}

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
    const r = await signIn(page, { email: pa.email, password: current, newPassword: pw, platform: true });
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
    await page.getByRole('button', { name: 'Renew…' }).click();
    const d = dialog(page, /Renew /);
    const ext = d.getByLabel('Extend by');
    if (await visible(ext, 500)) {
      await ext.selectOption('days');
      await d.getByLabel('Days').fill('30');
    }
    await d.getByRole('button', { name: 'Renew', exact: true }).click();
    await page.getByText(/renew/i).first().waitFor({ timeout: 20_000 });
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

  suite.flow('two-factor sign-in enrolment and login (client release)', role, async (t) => {
    const page = await t.page();
    await open(page, '/platform/settings', { heading: 'Platform settings' });
    let start = page.getByRole('button', { name: /two-factor|2FA|authenticator|Set up|Enable/i });
    if (!(await visible(start, 1500))) {
      for (const p of ['/platform/account', '/platform/security', '/platform/settings/security']) {
        const r = await page.goto(p, { waitUntil: 'domcontentloaded' });
        if (r && r.status() < 400 && (await visible(page.getByText(/two-factor|2FA|authenticator/i), 3000))) break;
      }
      start = page.getByRole('button', { name: /two-factor|2FA|authenticator|Set up|Enable/i });
    }
    if (!(await visible(start, 1500))) featureMissing('no two-factor (2FA) enrolment in the platform console');
    await start.first().click();
    const mainText = (await page.locator('body').textContent()) ?? '';
    const secret = mainText.match(/\b([A-Z2-7]{16,64})\b/)?.[1];
    assert(secret, 'no 2FA secret (base32) shown for manual entry');
    const code = page.getByLabel(/code/i).first();
    await code.fill(totp(secret));
    await page.getByRole('button', { name: /Verify|Confirm|Enable|Turn on/i }).first().click();
    await page.getByText(/enabled|turned on|active/i).first().waitFor({ timeout: 20_000 });
    t.data.totpSecret = secret;
    // Sign in again with the code
    const ctx = await suite.browser.newContext({ baseURL: suite.baseURL });
    const p = await ctx.newPage();
    await p.goto('/platform/login');
    await p.getByLabel('Email').fill(t.state.platformAdmin.email);
    await p.getByLabel('Password', { exact: true }).fill(t.data.platformPassword);
    await p.getByRole('button', { name: 'Sign in' }).click();
    await p.getByLabel(/code/i).first().fill(totp(secret));
    await p.getByRole('button', { name: /Verify|Sign in|Continue/i }).first().click();
    await p.getByRole('heading', { level: 1, name: 'Platform overview' }).waitFor({ timeout: 30_000 });
    await ctx.close();
    await t.shot(page, '2fa');
  });
}
