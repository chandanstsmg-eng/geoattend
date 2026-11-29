/** Sign-in rules, free of React Native so they can be tested on their own. */

/**
 * Headers of every API call. The install id goes on each one as `X-Device-Id`, so the server's per-device limit on
 * one-time codes (OTP_MAX_PER_DEVICE_HOUR) also covers the calls that do not carry `deviceId` in their body
 * (forgot password, resend code, account changes). Without an id (secure storage unavailable) the header is left out.
 */
export function requestHeaders(o: { json: boolean; token: string | null; deviceId: string | null }): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (o.json) headers['Content-Type'] = 'application/json';
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  if (o.deviceId && o.deviceId.length >= 8 && o.deviceId.length <= 128) headers['X-Device-Id'] = o.deviceId;
  return headers;
}

/**
 * An answer to an ordinary call that means the sign-in is over without a refresh: 403 COMPANY_SUSPENDED (the platform
 * suspended the company and ended its sessions). Treated like a lost sign-in: credentials cleared, queued items kept.
 */
export const isSuspended = (status: number, code: string | null | undefined) => status === 403 && code === 'COMPANY_SUSPENDED';

/** The note on the sign-in screen after the app was signed out for `reason` (the code given to authLost). */
export function signOutNotice(reason: string | null | undefined): string {
  if (reason === 'COMPANY_SUSPENDED') return 'Your company’s TimeSync account is suspended, so this phone was signed out. Anything saved on it stays here. Ask your employer.';
  return 'Your session has expired. Please sign in again.';
}

/** Only these answers to a refresh mean the sign-in is over. Anything else is a passing problem. */
export const sessionIsGone = (status: number) => status === 400 || status === 401 || status === 403;

/** The id sent with a refresh: the saved one when retrying the same token (its answer may have been lost), else a new one. */
export function refreshRequestFor(saved: { token: string; id: string } | null, refreshToken: string, newId: () => string) {
  return saved && saved.token === refreshToken ? saved : { token: refreshToken, id: newId() };
}

/**
 * Refresh tokens rotate on every use and re-using an old one revokes the whole family,
 * so concurrent callers must share one call.
 */
export function singleFlight<T>(fn: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | null = null;
  return () => {
    inFlight ??= fn().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}
