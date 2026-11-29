// Edge via playwright-core (from D:\ga-e2e\e2e\node_modules), against the e2e dashboard on :3721.
import { createRequire } from 'node:module';
import path from 'node:path';
import { ROOT, WEB, state } from './lib.mjs';

const require = createRequire('D:/ga-e2e/e2e/package.json');
const { chromium } = require('playwright-core');

export const SHOTS = path.join(ROOT, 'docs', 'billing', 'screens');
export async function browser() {
  return chromium.launch({ channel: 'msedge', headless: true });
}
export async function companyPage(b, kind, viewport = { width: 1366, height: 900 }) {
  const u = state().users[kind];
  const ctx = await b.newContext({ viewport });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  await page.goto(`${WEB}/login`);
  await page.fill('input[type=email]', u.email);
  await page.fill('input[type=password]', u.password);
  await Promise.all([page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 60000 }), page.click('button[type=submit]')]);
  return page;
}
export async function platformPage(b, viewport = { width: 1366, height: 900 }) {
  const u = state().users.platform;
  const ctx = await b.newContext({ viewport });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  await page.goto(`${WEB}/platform/login`);
  await page.fill('input[type=email]', u.email);
  await page.fill('input[type=password]', u.password);
  await Promise.all([page.waitForURL((url) => !url.pathname.startsWith('/platform/login'), { timeout: 60000 }), page.click('button[type=submit]')]);
  return page;
}
export const shot = (page, name, fullPage = true) => page.screenshot({ path: path.join(SHOTS, `e2e-${name}.png`), fullPage });
