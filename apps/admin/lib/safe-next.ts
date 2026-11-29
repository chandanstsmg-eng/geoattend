/**
 * Where to go after signing in, from a `?next=` value anyone can put in a link.
 *
 * Only a path on this dashboard is accepted. A check on the first characters alone is not enough:
 * browsers read `\` as `/` and drop tabs and newlines, so `/\evil.example` or `/<tab>/evil.example`
 * pass a "starts with / but not //" test and still leave the site. The value is therefore resolved as
 * a URL against a placeholder origin, and kept only if it stays on that origin and under `prefix`.
 */
const BASE = 'https://dashboard.invalid';

export function safeNext(next: string | null | undefined, fallback: string, prefix = '/'): string {
  if (!next || !next.startsWith('/') || /[\\\u0000-\u001f\u007f]/.test(next)) return fallback;
  let url: URL;
  try {
    url = new URL(next, BASE);
  } catch {
    return fallback;
  }
  if (url.origin !== BASE) return fallback;
  const path = `${url.pathname}${url.search}${url.hash}`;
  if (prefix !== '/' && url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return fallback;
  return path;
}
