/**
 * Serves the BUILT function (out/.vercel/output/functions/index.func/index.mjs) on this machine the way Vercel
 * calls it, to smoke-test a build before deploying it. Not used on Vercel.
 *
 *   node --env-file=<a throwaway env file> local-serve.mjs        (LOCAL_PORT, default 5480)
 *
 * Emulates the parts of Vercel's edge the API depends on:
 *  - X-Forwarded-For, X-Real-IP and X-Vercel-Forwarded-For are REPLACED by the address that connected
 *    (Vercel: "we overwrite the X-Forwarded-For header and do not forward external IPs");
 *  - X-Forwarded-Proto https, VERCEL=1;
 *  - waitUntil(): background work is tracked and logged instead of being dropped.
 * Point it at a scratch database only: it runs the scheduled jobs against whatever DATABASE_URL names.
 */
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.VERCEL = '1';
const here = path.dirname(fileURLToPath(import.meta.url));
let pending = 0;
globalThis[Symbol.for('@vercel/request-context')] = {
  get: () => ({
    waitUntil: (p) => {
      pending++;
      console.log(`[local-serve] waitUntil: background work started (${pending} running)`);
      p.finally(() => {
        pending--;
        console.log(`[local-serve] waitUntil: background work finished (${pending} running)`);
      });
    },
  }),
};

const { default: handler } = await import(pathToFileURL(path.join(here, 'out', '.vercel', 'output', 'functions', 'index.func', 'index.mjs')).href);
const port = Number(process.env.LOCAL_PORT ?? 5480);
http
  .createServer((req, res) => {
    const client = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    req.headers['x-forwarded-for'] = client;
    req.headers['x-real-ip'] = client;
    req.headers['x-vercel-forwarded-for'] = client;
    req.headers['x-forwarded-proto'] = 'https';
    void handler(req, res);
  })
  .listen(port, '127.0.0.1', () => console.log(`[local-serve] built function on http://127.0.0.1:${port} (Vercel-style forwarding headers)`));
