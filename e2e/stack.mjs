#!/usr/bin/env node
/**
 * A fully disposable GeoAttend stack for the end-to-end suite.
 *
 *   node e2e/stack.mjs up       # new PostgreSQL cluster in a temp folder, migrations, sample company,
 *                               # platform admin, API on 4460, dashboard on 3460 (next build + start)
 *   node e2e/stack.mjs down     # stops everything it started and deletes the temp folder
 *   node e2e/stack.mjs status
 *
 * Options (environment):
 *   E2E_REPO        the checkout to test (default: the folder above e2e/). Point it at another worktree.
 *   E2E_TMP         parent folder for the throw-away cluster (default: <drive of repo>:\geoattend-e2e-tmp)
 *   E2E_ADMIN_MODE  build (default: next build + next start) or dev (next dev)
 *   E2E_KEEP=1      `down` stops processes but keeps the temp folder (for looking at logs)
 *
 * Safety: every variable the API and the dashboard need is passed explicitly. The API is told to read a
 * non-existent env file (GEOATTEND_ENV_FILE), so the repo's .env is never loaded; the database is a new
 * cluster on a random free port named e2e_demo, so geoattend / geoattend_demo are never touched; and the
 * ports are 4460 / 3460 only (3400 / 4400 / 3500 are refused).
 */
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(process.env.E2E_REPO || path.join(HERE, '..'));
const STATE_DIR = path.join(HERE, '.stack');
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const API_PORT = 4460;
const ADMIN_PORT = 3460;
const FORBIDDEN_PORTS = [3400, 4400, 3500];
const DB_NAME = 'e2e_demo';
const NODE = process.execPath;
const IS_WIN = process.platform === 'win32';

if (FORBIDDEN_PORTS.includes(API_PORT) || FORBIDDEN_PORTS.includes(ADMIN_PORT)) throw new Error('Refusing a developer port.');

const log = (...a) => console.log(`[stack ${new Date().toISOString().slice(11, 19)}]`, ...a);
const rand = (n = 32) => crypto.randomBytes(n).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return null;
  }
}
function writeState(s) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2), { mode: 0o600 });
}

const portFree = (port) =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** HH:mm in IST, `minutes` from now. */
function istTime(minutes) {
  const d = new Date(Date.now() + minutes * 60_000);
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
}

function apiEnv(s) {
  const d = s.dir;
  return {
    // A clean environment: only what Windows needs to run processes, plus our variables.
    ...pick(process.env, ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ComSpec', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'HOME']),
    GEOATTEND_ENV_FILE: path.join(d, 'no-such.env'), // the repo .env is never read
    NODE_ENV: 'development',
    LOG_LEVEL: 'warn',
    DATA_DIR: path.join(d, 'data'),
    STORAGE_LOCAL_DIR: path.join(d, 'data', 'photos'),
    BACKUP_DIR: path.join(d, 'data', 'backups'),
    PG_PORT: String(s.pgPort),
    PG_PASSWORD: s.pgPassword,
    PG_DATA_SUBDIR: 'pg',
    PG_DATABASE: DB_NAME,
    PG_MAX_CONNECTIONS: '120',
    API_PORT: String(API_PORT),
    PUBLIC_API_URL: `http://localhost:${API_PORT}`,
    CORS_ORIGINS: `http://localhost:${ADMIN_PORT},http://127.0.0.1:${ADMIN_PORT}`,
    DASHBOARD_URL: `http://localhost:${ADMIN_PORT}`,
    JWT_SECRET: s.jwtSecret,
    STORAGE_SIGNING_KEY: s.storageKey,
    STORAGE_DRIVER: 'local',
    COOKIE_SECURE: 'false',
    TRUST_PROXY: 'loopback',
    DEMO_MODE: 'true',
    DEMO_PASSWORD: s.demoPassword,
    PAYROLL_ENABLED: 'true',
    FACE_MATCH_PROVIDER: 'off',
    EXPO_PUSH_ENABLED: 'false',
    JOBS_ENABLED: 'true',
  };
}
function adminEnv(s) {
  return {
    ...pick(process.env, ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ComSpec', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'HOME']),
    NODE_ENV: s.adminMode === 'dev' ? 'development' : 'production',
    API_INTERNAL_URL: `http://localhost:${API_PORT}`,
    // Set so next.config's dotenv (which reads <repo>/.env for unset keys only) cannot supply them.
    // (an empty string still counts as "set" for dotenv, so the repo .env cannot fill these in)
    NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: process.env.E2E_MAPS_KEY ?? '',
    NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID: '',
    NEXT_PUBLIC_BRAND_LOGO_URL: '',
    PHOTO_ORIGIN: `http://localhost:${API_PORT}`,
    GEOATTEND_RELEASE: 'false',
    NEXT_TELEMETRY_DISABLED: '1',
    PORT: String(ADMIN_PORT),
  };
}
function pick(o, keys) {
  const r = {};
  for (const k of keys) if (o[k] !== undefined) r[k] = o[k];
  return r;
}

function runScript(s, script, args = [], extraEnv = {}) {
  const r = spawnSync(NODE, ['--import', 'tsx', path.join('scripts', script), ...args], {
    cwd: path.join(REPO, 'apps', 'api'),
    env: { ...apiEnv(s), ...extraEnv },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15 * 60_000,
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  fs.appendFileSync(path.join(s.dir, 'scripts.log'), `\n$ ${script} ${args.join(' ')}\n${out}`);
  if (r.status !== 0) throw new Error(`${script} failed (exit ${r.status}):\n${out.slice(-3000)}`);
  return out;
}

function startDetached(s, name, args, cwd, env) {
  const logFile = path.join(s.dir, `${name}.log`);
  const fd = fs.openSync(logFile, 'a');
  const child = spawn(NODE, args, { cwd, env, stdio: ['ignore', fd, fd], detached: true, windowsHide: true });
  child.unref();
  fs.closeSync(fd);
  return { pid: child.pid, logFile };
}

async function waitFor(url, ms, what, logFile) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(url, { redirect: 'manual' });
      if (r.status < 500) return r.status;
    } catch {
      /* not yet */
    }
    await sleep(1000);
  }
  const tail = logFile && fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(-2500) : '';
  throw new Error(`${what} did not answer on ${url} within ${ms / 1000}s.\n${tail}`);
}

function killTree(pid) {
  if (!pid) return;
  try {
    if (IS_WIN) execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(-pid, 'SIGTERM');
  } catch {
    /* already gone */
  }
}

/** Next.js 16 dev may stop on its first start after printing a notice; we only ever retry the start. */
async function startAdmin(s) {
  const nextBin = path.join(REPO, 'node_modules', 'next', 'dist', 'bin', 'next');
  const cwd = path.join(REPO, 'apps', 'admin');
  const env = adminEnv(s);
  if (s.adminMode !== 'dev') {
    log('Building the dashboard (next build)…');
    const r = spawnSync(NODE, [nextBin, 'build'], { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 15 * 60_000 });
    fs.writeFileSync(path.join(s.dir, 'admin-build.log'), `${r.stdout ?? ''}${r.stderr ?? ''}`);
    if (r.status !== 0) throw new Error(`next build failed (exit ${r.status}); see ${path.join(s.dir, 'admin-build.log')}\n${(r.stdout ?? '').slice(-2000)}${(r.stderr ?? '').slice(-2000)}`);
  }
  const args = s.adminMode === 'dev' ? [nextBin, 'dev', '--port', String(ADMIN_PORT)] : [nextBin, 'start', '--port', String(ADMIN_PORT)];
  for (let attempt = 1; attempt <= 3; attempt++) {
    const p = startDetached(s, `admin-${attempt}`, args, cwd, env);
    s.adminPid = p.pid;
    s.adminLog = p.logFile;
    writeState(s);
    try {
      await waitFor(`http://localhost:${ADMIN_PORT}/login`, s.adminMode === 'dev' ? 180_000 : 90_000, 'Dashboard', p.logFile);
      return;
    } catch (e) {
      log(`Dashboard start attempt ${attempt} failed; retrying.`);
      killTree(p.pid);
      if (attempt === 3) throw e;
    }
  }
}

async function up() {
  const prev = readState();
  if (prev?.dir && fs.existsSync(prev.dir)) {
    log('A previous stack is recorded; stopping it first.');
    await down();
  }
  for (const p of [API_PORT, ADMIN_PORT]) if (!(await portFree(p))) throw new Error(`Port ${p} is in use. Stop whatever runs there (or run "node e2e/stack.mjs down").`);
  if (fs.existsSync(path.join(REPO, '.env'))) log(`Note: ${path.join(REPO, '.env')} exists. The API never reads it; the dashboard's next.config can only use it for keys this script does not set.`);

  const drive = path.parse(REPO).root;
  const tmpRoot = process.env.E2E_TMP || path.join(drive, 'geoattend-e2e-tmp');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const s = {
    repo: REPO,
    dir: path.join(tmpRoot, `stack-${stamp}`),
    pgPort: await freePort(),
    pgPassword: rand(18),
    jwtSecret: rand(48),
    storageKey: rand(48),
    demoPassword: `E2e-${rand(9)}-7`,
    adminMode: process.env.E2E_ADMIN_MODE === 'dev' ? 'dev' : 'build',
    apiUrl: `http://localhost:${API_PORT}`,
    adminUrl: `http://localhost:${ADMIN_PORT}`,
    dbName: DB_NAME,
    startedAt: new Date().toISOString(),
  };
  if ([3400, 4400, 3500].includes(s.pgPort)) s.pgPort = await freePort();
  fs.mkdirSync(path.join(s.dir, 'data'), { recursive: true });
  writeState(s);
  log(`Repo ${REPO}`);
  log(`Temp folder ${s.dir}, PostgreSQL port ${s.pgPort}, database ${DB_NAME}`);

  // The sample company: creates the cluster (initdb), the database, runs every migration and builds 90 days.
  let lastErr;
  for (const minutes of [6, 9, 12]) {
    const at = istTime(minutes);
    try {
      log(`Seeding the sample company (DEMO_PRESENT_AT=${at} IST)…`);
      const out = runScript(s, 'sample-seed.ts', [], { DEMO_PRESENT_AT: at });
      s.presentAt = at;
      s.seedSummary = out.trim().split('\n').slice(-3).join('\n');
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
      log(String(e.message).split('\n').slice(-3).join(' | '));
    }
  }
  if (lastErr) throw lastErr;

  log('Creating the platform administrator…');
  const pa = runScript(s, 'platform-admin.ts', ['create', 'e2e-platform@e2e.test', 'E2E Platform Admin']);
  const m = pa.match(/Temporary password \(shown once\): (\S+)/);
  if (!m) throw new Error(`Could not read the platform admin password:\n${pa}`);
  s.platformAdmin = { email: 'e2e-platform@e2e.test', tempPassword: m[1] };
  s.owner = { email: 'owner@sample.test', password: s.demoPassword };
  s.supervisor = { email: 'sup1@sample.test', password: s.demoPassword };
  writeState(s);

  log('Starting the API on 4460…');
  const api = startDetached(s, 'api', ['--import', 'tsx', path.join('src', 'server.ts')], path.join(REPO, 'apps', 'api'), apiEnv(s));
  s.apiPid = api.pid;
  s.apiLog = api.logFile;
  writeState(s);
  await waitFor(`${s.apiUrl}/health`, 90_000, 'API', api.logFile);

  await startAdmin(s);
  s.ready = true;
  writeState(s);
  log(`Ready. Dashboard ${s.adminUrl}  API ${s.apiUrl}  (state: ${STATE_FILE})`);
}

async function down() {
  const s = readState();
  if (!s) return log('No stack recorded.');
  killTree(s.adminPid);
  killTree(s.apiPid);
  if (s.dir && fs.existsSync(path.join(s.dir, 'data', 'pg', 'PG_VERSION'))) {
    try {
      runScript(s, 'db-stop.ts');
      log('Database stopped.');
    } catch (e) {
      log(`Database stop: ${e.message.split('\n')[0]}`);
    }
  }
  if (s.dir && process.env.E2E_KEEP !== '1') {
    for (let i = 0; i < 5; i++) {
      try {
        fs.rmSync(s.dir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(1500);
      }
    }
    log(fs.existsSync(s.dir) ? `Could not remove ${s.dir} (files still locked).` : `Removed ${s.dir}`);
  }
  fs.rmSync(STATE_FILE, { force: true });
  log('Stack stopped.');
}

async function status() {
  const s = readState();
  if (!s) return log('No stack recorded.');
  const ok = async (u) => fetch(u, { redirect: 'manual' }).then((r) => r.status).catch(() => 'down');
  log(`API ${s.apiUrl} → ${await ok(`${s.apiUrl}/health`)}; dashboard ${s.adminUrl} → ${await ok(`${s.adminUrl}/login`)}; dir ${s.dir}`);
}

const cmd = process.argv[2];
const fn = { up, down, status }[cmd];
if (!fn) {
  console.log('Usage: node e2e/stack.mjs <up|down|status>');
  process.exit(1);
}
fn().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
