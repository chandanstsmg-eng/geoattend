#!/usr/bin/env node
/**
 * Runs the end-to-end suite against the stack recorded by e2e/stack.mjs.
 *
 *   node e2e/run.mjs                 # against a running stack (node e2e/stack.mjs up)
 *   node e2e/run.mjs --up --down     # start a fresh disposable stack, run, stop and delete it
 *   node e2e/run.mjs --only "payroll|platform"   # only flows whose name or role matches
 *
 * Results: e2e/results/<timestamp>/report.md, report.json, screenshots/, downloads/
 * Exit code: 0 when nothing failed (skips are fine), 1 otherwise.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const val = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);

if (!fs.existsSync(path.join(HERE, 'node_modules', 'playwright-core'))) {
  console.log('Installing the e2e dependencies (playwright-core, axe-core)…');
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund'], { cwd: HERE, stdio: 'inherit', shell: process.platform === 'win32' });
}

const stack = (cmd) => {
  const r = spawnSync(process.execPath, [path.join(HERE, 'stack.mjs'), cmd], { stdio: 'inherit', env: process.env });
  if (r.status !== 0) throw new Error(`stack ${cmd} failed`);
};

const { launchBrowser, Suite } = await import('./lib/harness.mjs');
const ownerFlows = (await import('./tests/owner.mjs')).default;
const supervisorFlows = (await import('./tests/supervisor.mjs')).default;
const platformFlows = (await import('./tests/platform.mjs')).default;
const qualityFlows = (await import('./tests/quality.mjs')).default;
const employeeFlows = (await import('./tests/employee.mjs')).default;
const roleFlows = (await import('./tests/roles.mjs')).default;
const payIdentityFlows = (await import('./tests/payident.mjs')).default;
const approvalFlows = (await import('./tests/approval.mjs')).default;
const payrollReportFlows = (await import('./tests/payreports.mjs')).default;
const loanFlows = (await import('./tests/loans.mjs')).default;

let exitCode = 1;
try {
  if (flag('--up')) stack('up');
  const stateFile = path.join(HERE, '.stack', 'state.json');
  if (!fs.existsSync(stateFile)) throw new Error('No stack is running. Start one with: node e2e/stack.mjs up   (or run with --up)');
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  if (!state.ready) throw new Error('The recorded stack did not finish starting; run node e2e/stack.mjs down, then up.');
  const health = await fetch(`${state.apiUrl}/health`).then((r) => r.status).catch(() => 0);
  if (health !== 200) throw new Error(`API ${state.apiUrl} is not healthy (${health}).`);

  const git = (a) => {
    try {
      return execFileSync('git', a, { cwd: state.repo, encoding: 'utf8' }).trim();
    } catch {
      return '?';
    }
  };
  const startedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, '-');
  const outDir = path.join(HERE, 'results', stamp);
  const { browser, channel } = await launchBrowser();
  const suite = new Suite({ outDir, baseURL: state.adminUrl, browser, state });
  suite.saveState = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  const runInfo ={ tag: stamp.slice(5, 19).replace(/[-T]/g, '').toLowerCase() };

  ownerFlows(suite, runInfo);
  supervisorFlows(suite, runInfo);
  employeeFlows(suite, runInfo);
  // Client release 2: roles, pay identity, payroll approval, payroll reports, advances & loans. They run after the
  // owner's flows, which approve last month directly (possible only while the company has no accountant).
  roleFlows(suite, runInfo);
  payIdentityFlows(suite, runInfo);
  approvalFlows(suite, runInfo);
  payrollReportFlows(suite, runInfo);
  loanFlows(suite, runInfo);
  platformFlows(suite, runInfo);
  qualityFlows(suite, runInfo);

  console.log(`E2E against ${state.adminUrl} (${state.repo} @ ${git(['rev-parse', '--short', 'HEAD'])}), browser ${channel}`);
  const only = val('--only');
  await suite.run(only ? new RegExp(only, 'i') : undefined);
  await browser.close();
  const counts = suite.writeReport({ commit: git(['rev-parse', '--short', 'HEAD']), branch: git(['rev-parse', '--abbrev-ref', 'HEAD']), repo: state.repo, channel, startedAt });
  // Keep the server logs with the results (the stack folder is deleted by --down).
  for (const f of [state.apiLog, state.adminLog, path.join(state.dir, 'scripts.log')]) {
    if (f && fs.existsSync(f)) fs.copyFileSync(f, path.join(outDir, `server-${path.basename(f)}`));
  }
  console.log(`\n${counts.pass} passed, ${counts.fail} failed, ${counts.skip} skipped. Report: ${path.join(outDir, 'report.md')}`);
  exitCode = counts.fail ? 1 : 0;
} catch (e) {
  console.error(e.message || e);
} finally {
  if (flag('--down')) {
    try {
      stack('down');
    } catch (e) {
      console.error(e.message);
    }
  }
}
process.exit(exitCode);
