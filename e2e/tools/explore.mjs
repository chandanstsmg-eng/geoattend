/**
 * Debug helper: signs in as a role and prints each page's heading, buttons, links to /api and form labels.
 *   node e2e/tools/explore.mjs owner /reports /payroll
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, signIn, settle } from '../lib/harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const state = JSON.parse(fs.readFileSync(path.join(HERE, '..', '.stack', 'state.json'), 'utf8'));
const [role = 'owner', ...paths] = process.argv.slice(2);
const { browser } = await launchBrowser();
const ctx = await browser.newContext({ baseURL: state.adminUrl, viewport: { width: 1366, height: 900 } });
const page = await ctx.newPage();
const cred = role === 'platform' ? { email: state.platformAdmin.email, password: process.env.PW || state.platformAdmin.tempPassword, platform: true } : state[role];
console.log(await signIn(page, cred));
const out = path.join(HERE, '..', 'results', 'explore');
fs.mkdirSync(out, { recursive: true });
for (const p of paths) {
  await page.goto(p, { waitUntil: 'domcontentloaded' });
  await page.locator('h1').first().waitFor({ timeout: 20000 }).catch(() => undefined);
  await settle(page);
  const info = await page.evaluate(() => {
    const t = (e) => (e.getAttribute('aria-label') || e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    return {
      url: location.pathname + location.search,
      h1: [...document.querySelectorAll('h1,h2,h3')].map(t).slice(0, 25),
      buttons: [...new Set([...document.querySelectorAll('button,[role=tab]')].map(t))].slice(0, 80),
      apiLinks: [...document.querySelectorAll('a[href^="/api"]')].map((a) => `${t(a)} -> ${a.getAttribute('href')}`),
      labels: [...document.querySelectorAll('label,[aria-label]')].map(t).slice(0, 60),
      links: [...new Set([...document.querySelectorAll('main a[href]')].map((a) => `${t(a)} -> ${a.getAttribute('href')}`))].slice(0, 40),
    };
  });
  console.log(JSON.stringify(info, null, 1));
  await page.screenshot({ path: path.join(out, `${role}${p.replace(/[^a-z0-9]+/gi, '_')}.png`) });
}
await browser.close();
