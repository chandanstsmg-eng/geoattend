/**
 * Browser API client. Same-origin requests to /api/v1 (proxied to the API by
 * Next.js) with httpOnly auth cookies. State-changing requests carry the
 * double-submit CSRF token. A 401 triggers one single-flight refresh + retry.
 */
import { signedOutReason } from './auth-flow';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

function csrfToken() {
  if (typeof document === 'undefined') return '';
  return decodeURIComponent(document.cookie.match(/(?:^|; )ga_csrf=([^;]+)/)?.[1] ?? '');
}

let refreshing: Promise<boolean> | null = null;
/** One shared refresh for every caller that got a 401 at the same time (also used by file downloads). */
export function refreshSession() {
  refreshing ??= fetch('/api/v1/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', credentials: 'same-origin' })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => setTimeout(() => (refreshing = null), 0));
  return refreshing;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** A request still unanswered after this is ended with a message, instead of a spinner that never stops. */
export const REQUEST_TIMEOUT_MS = 45_000;

/**
 * What to tell the user when a request fails without a usable answer from the API: no connection, no
 * answer in time, the proxy reporting the API down (5xx without a message), or too many requests.
 * The API's own messages are kept: they already say what is wrong.
 */
export function failureMessage(f: { network?: boolean; timeout?: boolean; status?: number; apiMessage?: string | null }): string {
  if (f.timeout) return 'TimeSync is taking too long to answer. Check your connection and try again in a moment.';
  if (f.network) return 'Cannot reach TimeSync. Check your internet connection and try again.';
  // The general limiter says only "Too many requests"; sign-in's own limiter explains itself and is kept.
  if (f.status === 429 && (!f.apiMessage || f.apiMessage === 'Too many requests')) return 'Too many requests in a short time. Wait a minute, then try again.';
  if (f.apiMessage) return f.apiMessage;
  if (f.status && f.status >= 500) return 'TimeSync is not responding right now. Try again in a minute; if it keeps happening, contact support.';
  return `Request failed (${f.status ?? 'no answer'})`;
}

export async function api<T = any>(path: string, opts: { method?: Method; body?: unknown } = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const send = async () => {
    try {
      return await fetch(`/api/v1${path}`, {
        method,
        credentials: 'same-origin',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(method !== 'GET' ? { 'X-CSRF-Token': csrfToken() } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : method === 'GET' ? undefined : '{}',
      });
    } catch (err) {
      const timeout = (err as Error)?.name === 'TimeoutError';
      throw new ApiError(0, timeout ? 'TIMEOUT' : 'NETWORK', failureMessage({ timeout, network: !timeout }));
    }
  };

  let res = await send();
  if (res.status === 401 && !path.startsWith('/auth/login')) {
    if (await refreshSession()) res = await send();
    if (res.status === 401) {
      if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
        window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
      }
      throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in again.');
    }
  }
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => null);
  // The platform suspended the company: its sessions are over. Treat it as signed out and say why on the sign-in screen.
  if (signedOutReason(res.status, json?.error?.code) === 'suspended' && !path.startsWith('/auth/login') && typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
    await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken() }, body: '{}' }).catch(() => undefined);
    window.location.href = '/login?reason=suspended';
  }
  if (!res.ok) throw new ApiError(res.status, json?.error?.code ?? 'HTTP_' + res.status, failureMessage({ status: res.status, apiMessage: json?.error?.message }), json?.error?.details);
  return json as T;
}

export const get = <T = any>(path: string) => api<T>(path);
export const post = <T = any>(path: string, body?: unknown) => api<T>(path, { method: 'POST', body: body ?? {} });
export const patch = <T = any>(path: string, body: unknown) => api<T>(path, { method: 'PATCH', body });
export const put = <T = any>(path: string, body: unknown) => api<T>(path, { method: 'PUT', body });
export const del = <T = any>(path: string) => api<T>(path, { method: 'DELETE' });

export function qs(params: Record<string, string | number | boolean | null | undefined>) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  const out = s.toString();
  return out ? `?${out}` : '';
}

export function errorMessage(err: unknown) {
  if (err instanceof ApiError) {
    const fields = (err.details as any)?.fieldErrors as Record<string, string[]> | undefined;
    if (fields && Object.keys(fields).length) return `${err.message}: ${Object.entries(fields).map(([k, v]) => `${k} — ${v.join(', ')}`).join('; ')}`;
    return err.message;
  }
  return err instanceof Error ? err.message : 'Something went wrong';
}
