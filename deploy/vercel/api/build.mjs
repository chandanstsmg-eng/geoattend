/**
 * Builds the TimeSync API as a prebuilt Vercel deployment (Build Output API v3) from THIS repository:
 *
 *   out/.vercel/output/config.json                       routes + the daily cron      (from vercel-output.json)
 *   out/.vercel/output/functions/index.func/index.mjs    src/entry.ts + apps/api, bundled by esbuild
 *   out/.vercel/output/functions/index.func/.vc-config.json  runtime, region, max duration (from vercel-output.json)
 *   out/.vercel/output/functions/index.func/package.json + node_modules  packages that cannot be bundled
 *   out/.vercel/output/functions/index.func/assets/fonts  PDF fonts (apps/api/assets/fonts)
 *
 * Usage (README.md): npm ci at the repository root, npm ci here, then `node build.mjs`. Deploying is a separate,
 * deliberate step (`vercel deploy --prebuilt --prod` from out/). This script never deploys and reads no secret.
 * out/.vercel/project.json (which Vercel project to deploy to; written by `vercel link`) is kept between builds.
 */
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const api = path.join(repo, 'apps', 'api');
const outDir = path.join(here, 'out');
const output = path.join(outDir, '.vercel', 'output');
const fn = path.join(output, 'functions', 'index.func');
const settings = JSON.parse(fs.readFileSync(path.join(here, 'vercel-output.json'), 'utf8'));

const fail = (msg) => {
  console.error(`build failed: ${msg}`);
  process.exit(1);
};
if (!fs.existsSync(path.join(repo, 'node_modules'))) fail('run `npm ci` at the repository root first.');
if (!fs.existsSync(path.join(here, 'node_modules', '@vercel', 'functions'))) fail('run `npm ci` in deploy/vercel/api first.');

// Packages loaded from disk at run time (data files, wasm, worker threads), installed next to the bundle instead.
const EXTERNAL = ['pdfkit', 'exceljs', 'pino', 'swagger-ui-dist', '@vladmandic/human', '@tensorflow/tfjs-backend-wasm', '@tensorflow/tfjs-core', '@tensorflow/tfjs-converter'];
// Never loaded by the function (development database, dev logging, native pg, the TypeScript runner).
const NEVER = ['embedded-postgres', '@embedded-postgres/*', 'pino-pretty', 'pg-native', 'tsx'];

// The exact versions the repository's lock file installed, so the function runs what the tests ran.
const lock = JSON.parse(fs.readFileSync(path.join(repo, 'package-lock.json'), 'utf8'));
const versionOf = (name) => {
  const v = lock.packages[`node_modules/${name}`]?.version ?? lock.packages[`apps/api/node_modules/${name}`]?.version;
  if (!v) fail(`${name} is not in package-lock.json`);
  return v;
};

// A clean output, keeping only the Vercel project link.
const projectLink = path.join(outDir, '.vercel', 'project.json');
const link = fs.existsSync(projectLink) ? fs.readFileSync(projectLink) : null;
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(fn, { recursive: true });
if (link) fs.writeFileSync(projectLink, link);
fs.writeFileSync(path.join(outDir, '.gitignore'), '*\n');

const esbuild = createRequire(path.join(api, 'package.json'))('esbuild');
const bundle = path.join(fn, 'index.mjs');
await esbuild.build({
  entryPoints: [path.join(here, 'src', 'entry.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: bundle,
  external: [...EXTERNAL, ...NEVER, '@tensorflow/*'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  nodePaths: [path.join(here, 'node_modules'), path.join(repo, 'node_modules'), path.join(api, 'node_modules')],
  logLevel: 'warning',
});

// lib/export.ts finds its fonts at ../../assets/fonts from its own file; in the bundle they sit next to index.mjs.
let code = fs.readFileSync(bundle, 'utf8');
const fontRef = /new URL\(`\.\.\/\.\.\/assets\/fonts\/\$\{(\w+)\}`, import\.meta\.url\)/g;
if (!fontRef.test(code)) fail('font path pattern not found in the bundle (lib/export.ts changed?)');
code = code.replace(fontRef, 'new URL(`./assets/fonts/$${$1}`, import.meta.url)');
fs.writeFileSync(bundle, code);
fs.cpSync(path.join(api, 'assets', 'fonts'), path.join(fn, 'assets', 'fonts'), { recursive: true });

fs.writeFileSync(path.join(output, 'config.json'), JSON.stringify(settings.config, null, 2) + '\n');
fs.writeFileSync(path.join(fn, '.vc-config.json'), JSON.stringify(settings.function, null, 2) + '\n');

// The external packages, installed for the function from a committed lock file (function-lock.json).
const deps = Object.fromEntries([...EXTERNAL, 'jpeg-js'].map((n) => [n, versionOf(n)]));
fs.writeFileSync(path.join(fn, 'package.json'), JSON.stringify({ type: 'module', private: true, dependencies: deps }, null, 2) + '\n');
const savedLock = path.join(here, 'function-lock.json');
const sorted = (o) => JSON.stringify(Object.entries(o ?? {}).sort(([a], [b]) => a.localeCompare(b)));
const lockMatches = fs.existsSync(savedLock) && sorted(JSON.parse(fs.readFileSync(savedLock, 'utf8')).packages?.['']?.dependencies) === sorted(deps);
if (lockMatches) fs.copyFileSync(savedLock, path.join(fn, 'package-lock.json'));
const npmArgs = lockMatches ? ['ci', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts'] : ['install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts'];
// Fixed arguments only (nothing from outside), so one command string through the shell is safe; Windows needs the shell for npm.cmd.
const npm = spawnSync(`npm ${npmArgs.join(' ')}`, { cwd: fn, stdio: 'inherit', shell: true });
if (npm.status !== 0) fail(`npm ${npmArgs[0]} in the function folder failed`);
if (!lockMatches) {
  fs.copyFileSync(path.join(fn, 'package-lock.json'), savedLock);
  console.log('function-lock.json written (versions changed): commit it with the change that moved them.');
}

console.log(`built ${path.relative(repo, output)}: bundle ${(code.length / 1e6).toFixed(1)} MB, ${Object.keys(deps).length} external packages, cron ${settings.config.crons.map((c) => `${c.path} "${c.schedule}"`).join(', ')}`);
