import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { HEADERS_TIMEOUT_MS, KEEP_ALIVE_TIMEOUT_MS, tuneServer } from '../src/lib/http-server.js';

/** Two requests on one keep-alive agent, `idleMs` apart; the client port of each tells whether the socket was reused. */
async function twoRequests(tune: boolean, idleMs: number) {
  const server = http.createServer((req, res) => res.end(String(req.socket.remotePort)));
  if (tune) tuneServer(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const get = () =>
    new Promise<string>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, agent, path: '/' }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve(body));
      }).on('error', reject);
    });
  try {
    const first = await get();
    await new Promise((r) => setTimeout(r, idleMs));
    const second = await get();
    return { first, second };
  } finally {
    agent.destroy();
    await new Promise((r) => server.close(r));
  }
}

describe('API keep-alive (proxy ECONNRESET race)', () => {
  it('keeps idle connections longer than a proxy in front of it, headers timeout above that', () => {
    const server = tuneServer(http.createServer());
    expect(server.keepAliveTimeout).toBe(KEEP_ALIVE_TIMEOUT_MS);
    expect(KEEP_ALIVE_TIMEOUT_MS).toBeGreaterThan(60_000);
    expect(server.headersTimeout).toBe(HEADERS_TIMEOUT_MS);
    expect(HEADERS_TIMEOUT_MS).toBeGreaterThan(KEEP_ALIVE_TIMEOUT_MS);
  });

  // Node 24's default closes an idle connection after 5 s plus a 1 s keepAliveTimeoutBuffer.
  it('a connection idle for 8 s is still open (the default had closed it)', async () => {
    const before = await twoRequests(false, 8_000);
    expect(before.second).not.toBe(before.first); // the default server had closed it: a new connection
    const after = await twoRequests(true, 8_000);
    expect(after.second).toBe(after.first); // tuned: the same connection is reused
  }, 40_000);
});
