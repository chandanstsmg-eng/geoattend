import type { Server } from 'node:http';

/**
 * How long the API keeps an idle keep-alive connection open. It must be longer than the idle time of whatever sits
 * in front of it (the dashboard's /api proxy, Vercel, Caddy or nginx, a load balancer, usually 60 s or less). With
 * Node's default of 5 s, the API sometimes closed a connection at the moment the proxy sent the next request on it,
 * and the proxy answered that request with 500 (ECONNRESET / "socket hang up"); seen in the production audit's
 * browser run on the payroll pages.
 */
export const KEEP_ALIVE_TIMEOUT_MS = 65_000;
/** Must be above keepAliveTimeout, or Node can drop a connection while a request's headers are still arriving. */
export const HEADERS_TIMEOUT_MS = 66_000;

export function tuneServer(server: Server) {
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  return server;
}
