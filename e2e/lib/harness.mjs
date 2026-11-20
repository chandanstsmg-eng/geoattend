/**
 * A small test harness on playwright-core: flows run in order, each with pass / fail / skip, a screenshot at
 * the end (and on failure), uncaught page errors captured per page, and a JSON + Markdown report.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';

const require = createRequire(import.meta.url);
const AXE_SOURCE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

export class Skip extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'Skip';
  }
}
export const skip = (msg) => {
  throw new Skip(msg);
};
export const featureMissing = (what) => skip(`feature not present: ${what}`);

export class AssertionError extends Error {}
export function assert(cond, msg) {
  if (!cond) throw new AssertionError(msg);
}

/** Errors that come from Google Maps with the e2e placeholder key (billing / key errors), not from the app. */
const IGNORABLE_PAGE_ERROR = /maps\.googleapis|maps\.gstatic|google\.maps|InvalidKeyMapError|ApiNotActivatedMapError|BillingNotEnabled/i;

export async function launchBrowser() {
  const errors = [];
  for (const channel of [process.env.E2E_CHANNEL, 'msedge', 'chrome'].filter(Boolean)) {
    try {
      const browser = await chromium.launch({ channel, headless: process.env.E2E_HEADED !== '1' });
      return { browser, channel };
    } catch (e) {
      errors.push(`${channel}: ${e.message.split('\n')[0]}`);
    }
  }
  throw new Error(`No browser could be launched:\n${errors.join('\n')}`);
}

export class Suite {
  constructor({ outDir, baseURL, browser, state }) {
    this.outDir = outDir;
    this.baseURL = baseURL;
    this.browser = browser;
    this.state = state;
    this.flows = [];
    this.results = [];
    this.contexts = {};
    this.a11y = [];
    this.data = {}; // values flows hand to later flows
    fs.mkdirSync(path.join(outDir, 'screenshots'), { recursive: true });
    fs.mkdirSync(path.join(outDir, 'downloads'), { recursive: true });
  }

  flow(name, role, fn, opts = {}) {
    this.flows.push({ name, role, fn, ...opts });
  }

  /** One browser context per role, so a signed-in session is reused across flows. */
  async context(role) {
    if (!this.contexts[role]) {
      const ctx = await this.browser.newContext({ baseURL: this.baseURL, acceptDownloads: true, viewport: { width: 1366, height: 900 }, locale: 'en-IN', timezoneId: 'Asia/Kolkata' });
      ctx.setDefaultTimeout(15_000);
      ctx.setDefaultNavigationTimeout(45_000);
      this.contexts[role] = ctx;
    }
    return this.contexts[role];
  }

  /** A page that records uncaught errors and console errors. */
  async page(role, { viewport } = {}) {
    const ctx = await this.context(role);
    const page = await ctx.newPage();
    if (viewport) await page.setViewportSize(viewport);
    page._pageErrors = [];
    page._consoleErrors = [];
    page.on('pageerror', (err) => {
      const text = `${err.message}\n${err.stack ?? ''}`;
      if (!IGNORABLE_PAGE_ERROR.test(text)) page._pageErrors.push({ url: page.url(), message: err.message, stack: (err.stack ?? '').split('\n').slice(0, 6).join('\n') });
    });
    page._serverErrors = [];
    page.on('response', (res) => {
      if (res.status() >= 500) page._serverErrors.push({ url: page.url(), message: `${res.request().method()} ${res.url().replace(this.baseURL, '')} → ${res.status()}` });
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const src = msg.location()?.url;
        page._consoleErrors.push({ url: page.url(), text: `${msg.text().slice(0, 400)}${src && /Failed to load resource/.test(msg.text()) ? ` [${src}]` : ''}` });
      }
    });
    return page;
  }

  shotPath(name) {
    return path.join(this.outDir, 'screenshots', `${String(this.results.length + 1).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`);
  }

  async run(filter) {
    for (const f of this.flows) {
      if (filter && !filter.test(f.name) && !filter.test(f.role)) continue;
      const started = Date.now();
      const r = { name: f.name, role: f.role, status: 'pass', message: '', notes: [], screenshots: [], pageErrors: [], consoleErrors: [], ms: 0 };
      const pages = [];
      const t = {
        suite: this,
        state: this.state,
        data: this.data,
        note: (s) => r.notes.push(s),
        page: async (opts) => {
          const p = await this.page(f.role, opts);
          pages.push(p);
          return p;
        },
        shot: async (p, label) => {
          const file = this.shotPath(`${f.name}-${label}`);
          await p.screenshot({ path: file, fullPage: false }).catch(() => undefined);
          r.screenshots.push(path.relative(this.outDir, file));
          return file;
        },
      };
      process.stdout.write(`  ${f.role.padEnd(10)} ${f.name} … `);
      try {
        await withTimeout(f.fn(t), f.timeout ?? 180_000, `flow timed out after ${(f.timeout ?? 180_000) / 1000}s`);
      } catch (e) {
        if (e instanceof Skip) {
          r.status = 'skip';
          r.message = e.message;
        } else {
          r.status = 'fail';
          r.message = (e?.message ?? String(e)).split('\n').slice(0, 8).join('\n');
        }
      }
      for (const p of pages) {
        r.pageErrors.push(...p._pageErrors);
        r.serverErrors = [...(r.serverErrors ?? []), ...p._serverErrors];
        r.consoleErrors.push(...p._consoleErrors.slice(0, 20));
      }
      if (r.status === 'pass' && r.pageErrors.length && !f.allowPageErrors) {
        r.status = 'fail';
        r.message = `Uncaught page error: ${r.pageErrors[0].message}`;
      }
      if (r.status === 'pass' && r.serverErrors?.length && !f.allowServerErrors) {
        r.status = 'fail';
        r.message = `Server error while the page was open: ${[...new Set(r.serverErrors.map((e) => e.message))].join('; ')}`;
      }
      if (r.status !== 'pass' || !r.screenshots.length) {
        const p = pages.filter((x) => !x.isClosed()).at(-1);
        if (p) {
          const file = this.shotPath(`${f.name}-${r.status === 'fail' ? 'FAILED' : 'end'}`);
          await p.screenshot({ path: file }).catch(() => undefined);
          r.screenshots.push(path.relative(this.outDir, file));
        }
      }
      for (const p of pages) if (!f.keepPages) await p.close().catch(() => undefined);
      r.ms = Date.now() - started;
      this.results.push(r);
      console.log(`${r.status.toUpperCase()}${r.message ? ` — ${r.message.split('\n')[0]}` : ''} (${(r.ms / 1000).toFixed(1)}s)`);
    }
  }

  /** axe-core on the current page; records violations, never fails a flow. */
  async axe(page, label) {
    await page.addScriptTag({ content: AXE_SOURCE });
    const res = await page.evaluate(async () => {
      // eslint-disable-next-line no-undef
      const r = await axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } });
      return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length, sample: v.nodes.slice(0, 2).map((n) => n.target.join(' ')) }));
    });
    this.a11y.push({ page: label, url: page.url(), violations: res });
    return res;
  }

  writeReport(meta) {
    const counts = { pass: 0, fail: 0, skip: 0 };
    for (const r of this.results) counts[r.status]++;
    const json = { ...meta, finishedAt: new Date().toISOString(), counts, results: this.results, accessibility: this.a11y };
    fs.writeFileSync(path.join(this.outDir, 'report.json'), JSON.stringify(json, null, 2));
    const md = [];
    md.push(`# GeoAttend E2E report`, '', `- Commit: ${meta.commit}`, `- Branch: ${meta.branch}`, `- Repo: ${meta.repo}`, `- Browser: ${meta.channel}`, `- Started: ${meta.startedAt}`, `- Result: **${counts.pass} passed, ${counts.fail} failed, ${counts.skip} skipped**`, '');
    md.push('| # | Role | Flow | Result | Time | Message |', '|---|---|---|---|---|---|');
    this.results.forEach((r, i) => md.push(`| ${i + 1} | ${r.role} | ${r.name} | ${r.status.toUpperCase()} | ${(r.ms / 1000).toFixed(1)}s | ${(r.message || r.notes.slice(-1)[0] || '').replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 220)} |`));
    md.push('', '## Details', '');
    for (const r of this.results) {
      md.push(`### ${r.role} — ${r.name}: ${r.status.toUpperCase()}`);
      if (r.message) md.push('', '```', r.message, '```');
      for (const n of r.notes) md.push(`- ${n}`);
      for (const s of r.screenshots) md.push(`- screenshot: \`${s}\``);
      for (const e of r.pageErrors.slice(0, 5)) md.push(`- page error at ${e.url}: ${e.message}`);
      for (const e of [...new Map((r.serverErrors ?? []).map((x) => [x.message, x])).values()].slice(0, 5)) md.push(`- server error (5xx) on ${e.url}: ${e.message}`);
      if (r.consoleErrors.length) md.push(`- console errors (${r.consoleErrors.length}): ${[...new Set(r.consoleErrors.map((c) => c.text.slice(0, 160)))].slice(0, 4).join(' ‖ ')}`);
      md.push('');
    }
    md.push('## Accessibility (axe-core; recorded, not failing)', '', '| Page | Critical | Serious | Moderate | Minor | Rules |', '|---|---|---|---|---|---|');
    for (const a of this.a11y) {
      const c = (lvl) => a.violations.filter((v) => v.impact === lvl).length;
      md.push(`| ${a.page} | ${c('critical')} | ${c('serious')} | ${c('moderate')} | ${c('minor')} | ${a.violations.map((v) => `${v.id}(${v.impact},${v.nodes})`).join(', ')} |`);
    }
    fs.writeFileSync(path.join(this.outDir, 'report.md'), md.join('\n'));
    return counts;
  }
}

function withTimeout(p, ms, msg) {
  let timer;
  return Promise.race([p, new Promise((_, rej) => (timer = setTimeout(() => rej(new Error(msg)), ms)))]).finally(() => clearTimeout(timer));
}

// ── page helpers ────────────────────────────────────────────────────────────────────────────

/** Goes to a dashboard path and waits until the app has rendered (an h1, an empty state or an error). */
export async function open(page, p, { heading } = {}) {
  const resp = await page.goto(p, { waitUntil: 'domcontentloaded' });
  if (heading) await page.getByRole('heading', { level: 1, name: heading }).first().waitFor({ timeout: 30_000 });
  else await page.locator('main h1, main [role="alert"], main h2, h1').first().waitFor({ timeout: 30_000 });
  await settle(page);
  return resp;
}

/** Waits for network-driven spinners to finish (best effort). */
export async function settle(page, ms = 8000) {
  await page.waitForLoadState('networkidle', { timeout: ms }).catch(() => undefined);
  await page.locator('[aria-busy="true"]').first().waitFor({ state: 'detached', timeout: ms }).catch(() => undefined);
}

export async function h1(page) {
  return (await page.locator('h1').first().textContent({ timeout: 10_000 }).catch(() => ''))?.trim() ?? '';
}

export async function visible(locator, ms = 3000) {
  return locator
    .first()
    .waitFor({ state: 'visible', timeout: ms })
    .then(() => true)
    .catch(() => false);
}

/** Opens a <select> by label and picks an option index (> 0 means a real choice). Returns the chosen label. */
export async function selectNth(locator, n = 1) {
  const opts = await locator.locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: o.textContent?.trim() ?? '' })));
  if (opts.length <= n) return null;
  await locator.selectOption(opts[n].v);
  return opts[n].t;
}

const MAGIC = {
  pdf: (b) => b.subarray(0, 4).toString() === '%PDF',
  xlsx: (b) => b[0] === 0x50 && b[1] === 0x4b, // a zip
  csv: (b) => {
    const s = b.subarray(0, 2000).toString('utf8');
    return !s.startsWith('<') && !s.startsWith('{') && (s.includes(',') || s.includes('\n'));
  },
};
export function kindOf(name, contentType = '') {
  const n = `${name} ${contentType}`.toLowerCase();
  if (/\.pdf|application\/pdf/.test(n)) return 'pdf';
  if (/\.xlsx|spreadsheetml|excel/.test(n)) return 'xlsx';
  if (/\.csv|text\/csv/.test(n)) return 'csv';
  return 'unknown';
}

/**
 * Clicks something that should download a file; checks it is non-empty and of the expected type
 * (by its name and its first bytes). Returns { name, bytes, kind }.
 */
export async function expectDownload(suite, page, clickable, expectKind, label) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 45_000 }), clickable.click()]);
  const name = dl.suggestedFilename();
  const file = path.join(suite.outDir, 'downloads', `${label.replace(/[^a-z0-9]+/gi, '-')}-${name}`);
  await dl.saveAs(file);
  const failure = await dl.failure();
  assert(!failure, `${label}: download failed: ${failure}`);
  const buf = fs.readFileSync(file);
  const kind = kindOf(name);
  assert(buf.length > 0, `${label}: downloaded file ${name} is empty`);
  if (expectKind) {
    assert(kind === expectKind || MAGIC[expectKind]?.(buf), `${label}: expected a ${expectKind} file, got ${name}`);
    assert(MAGIC[expectKind] ? MAGIC[expectKind](buf) : true, `${label}: ${name} does not look like a ${expectKind} file (first bytes: ${JSON.stringify(buf.subarray(0, 16).toString('latin1'))})`);
  }
  return { name, bytes: buf.length, kind, file };
}

/** GET through the signed-in browser context; returns { status, body }. */
export async function apiGet(page, p) {
  const r = await page.request.get(p.startsWith('/api') ? p : `/api/v1${p}`, { failOnStatusCode: false });
  let body;
  try {
    body = await r.json();
  } catch {
    body = null;
  }
  return { status: r.status(), body, headers: r.headers() };
}

/** POST/PATCH/PUT through the signed-in context, with the double-submit CSRF header the dashboard uses. */
export async function apiSend(page, method, p, data) {
  const cookies = await page.context().cookies();
  const csrf = decodeURIComponent(cookies.find((c) => c.name === 'ga_csrf')?.value ?? '');
  const r = await page.request.fetch(p.startsWith('/api') ? p : `/api/v1${p}`, { method, data, headers: { 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }, failOnStatusCode: false });
  let body;
  try {
    body = await r.json();
  } catch {
    body = null;
  }
  return { status: r.status(), body };
}

/** Phone-width check: no horizontal page scroll and the page heading is visible. */
export async function phoneCheck(page) {
  const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  return { ...m, overflow: m.sw > m.w + 1 };
}

/** Signs in at /login (or /platform/login) and handles a forced first-sign-in password change. */
export async function signIn(page, { email, password, newPassword, platform = false }) {
  await page.goto(platform ? '/platform/login' : '/login', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  const btn = page.getByRole('button', { name: 'Sign in' });
  await btn.waitFor();
  await page.waitForFunction(() => !document.querySelector('button[type=submit][disabled]'), null, { timeout: 15_000 }).catch(() => undefined);
  await btn.click();
  const outcome = await Promise.race([
    page.waitForURL((u) => !/\/login/.test(u.pathname), { timeout: 30_000 }).then(() => 'in'),
    page.getByText('Choose your own password').waitFor({ timeout: 30_000 }).then(() => 'change'),
    page.locator('form [role="alert"]').filter({ hasText: /\S/ }).first().waitFor({ timeout: 30_000 }).then(() => 'alert'),
  ]).catch(() => 'timeout');
  if (outcome === 'alert') {
    const text = (await page.locator('form [role="alert"]').filter({ hasText: /\S/ }).first().textContent())?.trim();
    return { ok: false, error: text };
  }
  if (outcome === 'timeout') return { ok: false, error: 'sign-in did not finish within 30s' };
  if (outcome === 'change' || (await visible(page.getByText('Choose your own password'), 4000))) {
    if (!newPassword) return { ok: false, error: 'password change required but no new password given' };
    await page.getByLabel('Temporary password').fill(password);
    await page.getByLabel('New password', { exact: true }).fill(newPassword);
    await page.getByRole('button', { name: 'Change password' }).click();
    await page.getByText('Choose your own password').waitFor({ state: 'detached', timeout: 30_000 });
    return { ok: true, changedPassword: true };
  }
  return { ok: true };
}
