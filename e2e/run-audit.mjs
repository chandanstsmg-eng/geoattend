#!/usr/bin/env node
/**
 * The e2e suite against a stack started by another script (the production-readiness audit's D:\au-e2e-run\stack.mjs),
 * plus the two-company isolation flows (tests/twocompany.mjs). run.mjs is unchanged.
 *
 *   node e2e/run-audit.mjs                       # every flow
 *   node e2e/run-audit.mjs --only "co[AB]-"      # only the two-company flows
 *   node e2e/run-audit.mjs --skip-sample         # only the flows that do not need the sample company
 *
 * Environment: E2E_STATE (default D:\au-e2e-run\state.json, same shape as .stack/state.json),
 * E2E_RESULTS (default D:\au-e2e-run\results\harness), E2E_COMPANIES (see tests/twocompany.mjs).
 * Exit code 0 when nothing failed.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const val = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
const stateFile = process.env.E2E_STATE || 'D:\\au-e2e-run\\state.json';
const resultsRoot = process.env.E2E_RESULTS || 'D:\\au-e2e-run\\results\\harness';

const { launchBrowser, Suite } = await import('./lib/harness.mjs');
const suites = {
  owner: (await import('./tests/owner.mjs')).default,
  supervisor: (await import('./tests/supervisor.mjs')).default,
  employee: (await import('./tests/employee.mjs')).default,
  roles: (await import('./tests/roles.mjs')).default,
  payident: (await import('./tests/payident.mjs')).default,
  approval: (await import('./tests/approval.mjs')).default,
  payreports: (await import('./tests/payreports.mjs')).default,
  loans: (await import('./tests/loans.mjs')).default,
  platform: (await import('./tests/platform.mjs')).default,
  quality: (await import('./tests/quality.mjs')).default,
  twocompany: (await import('./tests/twocompany.mjs')).default,
};

let exitCode = 1;
try {
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  if (!state.ready) throw new Error(`${stateFile}: the stack did not finish starting`);
  const health = await fetch(`${state.apiUrl}/health`).then((r) => r.status).catch(() => 0);
  if (health !== 200) throw new Error(`API ${state.apiUrl} is not healthy (${health}).`);
  const git = (a) => { try { return execFileSync('git', a, { cwd: state.repo, encoding: 'utf8' }).trim(); } catch { return '?'; } };
  const startedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, '-');
  const outDir = path.join(resultsRoot, stamp);
  const { browser, channel } = await launchBrowser();
  const suite = new Suite({ outDir, baseURL: state.adminUrl, browser, state });
  suite.saveState = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  const runInfo = { tag: stamp.slice(5, 19).replace(/[-T]/g, '').toLowerCase() };
  // Same order as run.mjs, then the two-company flows.
  const order = args.includes('--skip-sample') || state.noSample ? ['twocompany'] : ['owner', 'supervisor', 'employee', 'roles', 'payident', 'approval', 'payreports', 'loans', 'platform', 'quality', 'twocompany'];
  for (const k of order) suites[k](suite, runInfo);
  console.log(`E2E (audit) against ${state.adminUrl} (${state.repo} @ ${git(['rev-parse', '--short', 'HEAD'])}), browser ${channel}, suites: ${order.join(', ')}`);
  const only = val('--only');
  await suite.run(only ? new RegExp(only, 'i') : undefined);
  await browser.close();
  const counts = suite.writeReport({ commit: git(['rev-parse', '--short', 'HEAD']), branch: git(['rev-parse', '--abbrev-ref', 'HEAD']), repo: state.repo, channel, startedAt });
  for (const f of [state.apiLog, state.adminLog]) if (f && fs.existsSync(f)) fs.copyFileSync(f, path.join(outDir, `server-${path.basename(f)}`));
  fs.writeFileSync(path.join(resultsRoot, 'latest.txt'), outDir);
  console.log(`\n${counts.pass} passed, ${counts.fail} failed, ${counts.skip} skipped. Report: ${path.join(outDir, 'report.md')}`);
  exitCode = counts.fail ? 1 : 0;
} catch (e) {
  console.error(e.message || e);
}
process.exit(exitCode);
