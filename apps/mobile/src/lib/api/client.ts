/**
 * Minimal fetch client for the iamin365 API. Usable from React and from the
 * background location task (no React dependencies).
 *
 * Refresh tokens ROTATE on every use and re-using an old one revokes the whole
 * family, so refresh is single-flight: concurrent 401s share one refresh call.
 */
import { API_URL } from '../config';
import { randomUUID } from 'expo-crypto';
import { isSuspended, refreshRequestFor, requestHeaders, sessionIsGone, singleFlight } from './auth-rules';
import { clearCredentials, getDeviceId, getRefreshRequest, getTokens, setRefreshRequest, setTokens } from '../secure';
import type { RefreshResponse } from './types';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
  get isNetwork() {
    return this.status === 0;
  }
}

type AuthLostListener = (reason: string) => void;
const authLostListeners = new Set<AuthLostListener>();
/** Called when the session can no longer be refreshed (the user must sign in again). */
export function onAuthLost(l: AuthLostListener): () => void {
  authLostListeners.add(l);
  return () => authLostListeners.delete(l);
}

let accessMemo: string | null = null;

export function setAccessTokenMemo(t: string | null) {
  accessMemo = t;
}

async function currentAccessToken(): Promise<string | null> {
  if (accessMemo) return accessMemo;
  const t = await getTokens();
  accessMemo = t?.accessToken || null;
  return accessMemo;
}

async function rawFetch(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  if (!API_URL) throw new ApiError(0, 'API_URL_MISSING', 'The app is not configured with an API address (EXPO_PUBLIC_API_URL).');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(API_URL + path, { ...init, signal: ctrl.signal });
  } catch (err) {
    const aborted = (err as { name?: string })?.name === 'AbortError';
    throw new ApiError(0, aborted ? 'TIMEOUT' : 'NETWORK_ERROR', aborted ? 'The server did not respond in time.' : 'Cannot reach the iamin365 server. Check your connection.');
  } finally {
    clearTimeout(timer);
  }
}

async function toApiError(res: Response): Promise<ApiError> {
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  const e = body?.error;
  return new ApiError(res.status, e?.code ?? `HTTP_${res.status}`, e?.message ?? `Request failed (${res.status}).`, e?.details);
}

/** Clears credentials and notifies listeners. */
async function authLost(reason: string) {
  accessMemo = null;
  await clearCredentials();
  authLostListeners.forEach((l) => {
    try {
      l(reason);
    } catch {
      /* ignore listener errors */
    }
  });
}

/** Single-flight refresh. Resolves with the new access token. */
export const refreshAccessToken = singleFlight(async (): Promise<string> => {
    const t = await getTokens();
    if (!t) {
      await authLost('not signed in');
      throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in again.');
    }
    // Saved before sending: if the answer is lost, the retry repeats this id and the server can answer it again
    // with the same new token instead of treating the old token as stolen.
    const saved = await getRefreshRequest();
    const attempt = refreshRequestFor(saved, t.refreshToken, () => randomUUID().replaceAll('-', ''));
    if (attempt !== saved) await setRefreshRequest(attempt);
    const res = await rawFetch('/api/v1/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: t.refreshToken, requestId: attempt.id }) }, 20_000);
    if (!res.ok) {
      const err = await toApiError(res);
      if (sessionIsGone(res.status)) await authLost(err.code);
      throw err;
    }
    const data = (await res.json()) as RefreshResponse;
    await setTokens({ accessToken: data.accessToken, refreshToken: data.refreshToken });
    await setRefreshRequest(null);
    accessMemo = data.accessToken;
    return data.accessToken;
});

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  auth?: boolean;
  timeoutMs?: number;
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, auth = true, timeoutMs = 20_000 } = opts;
  const deviceId = await getDeviceId().catch(() => null);
  const send = async (token: string | null) => {
    const headers = requestHeaders({ json: body !== undefined, token: auth ? token : null, deviceId });
    return rawFetch(`/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, timeoutMs);
  };

  let token = auth ? await currentAccessToken() : null;
  if (auth && !token) token = await refreshAccessToken();
  let res = await send(token);
  if (auth && res.status === 401) {
    // Another call may already have refreshed while this one was in flight.
    const latest = accessMemo;
    token = latest && latest !== token ? latest : await refreshAccessToken();
    res = await send(token);
    if (res.status === 401) {
      await authLost('unauthorized after refresh');
      throw await toApiError(res);
    }
  }
  if (!res.ok) {
    const err = await toApiError(res);
    // The company was suspended: the sign-in is over (as for a 401), queued items stay on the phone.
    if (auth && isSuspended(err.status, err.code)) await authLost(err.code);
    throw err;
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/**
 * A file from the API (PDF) with the same sign-in and refresh as `api`. Errors carry the API's own
 * message, which a native download would reduce to "HTTP 422".
 */
export async function apiFile(path: string, timeoutMs = 60_000): Promise<{ bytes: ArrayBuffer; filename: string | null }> {
  const send = (token: string | null) => rawFetch(`/api/v1${path}`, { method: 'GET', headers: token ? { Authorization: `Bearer ${token}` } : {} }, timeoutMs);
  let token = (await currentAccessToken()) ?? (await refreshAccessToken());
  let res = await send(token);
  if (res.status === 401) {
    const latest = accessMemo;
    token = latest && latest !== token ? latest : await refreshAccessToken();
    res = await send(token);
    if (res.status === 401) {
      await authLost('unauthorized after refresh');
      throw await toApiError(res);
    }
  }
  if (!res.ok) throw await toApiError(res);
  let bytes: ArrayBuffer;
  try {
    bytes = await res.arrayBuffer();
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'The download was interrupted. Check your connection and try again.');
  }
  const name = res.headers.get('content-disposition')?.match(/filename="?([^";]+)"?/i)?.[1] ?? null;
  return { bytes, filename: name };
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong.';
}
