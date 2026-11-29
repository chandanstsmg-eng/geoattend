import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refreshRequestFor, requestHeaders, sessionIsGone, singleFlight } from './auth-rules.ts';

test('a retry of the same refresh repeats its request id; a new token gets a new id', () => {
  let n = 0;
  const id = () => `id-${++n}`;
  const first = refreshRequestFor(null, 'token-A', id);
  assert.deepEqual(first, { token: 'token-A', id: 'id-1' });
  // the answer was lost: the phone still holds token-A and must repeat id-1
  assert.equal(refreshRequestFor(first, 'token-A', id), first);
  // the refresh succeeded and the phone now holds token-B: a fresh id
  assert.deepEqual(refreshRequestFor(first, 'token-B', id), { token: 'token-B', id: 'id-2' });
});

test('only a real refusal ends the sign-in', () => {
  for (const s of [400, 401, 403]) assert.equal(sessionIsGone(s), true, String(s));
  for (const s of [0, 404, 408, 409, 429, 500, 502, 503]) assert.equal(sessionIsGone(s), false, String(s));
});

test('concurrent refreshes share one call, so a rotated token is never reused', async () => {
  let calls = 0;
  let release: (v: string) => void = () => undefined;
  const refresh = singleFlight(() => {
    calls++;
    return new Promise<string>((r) => { release = r; });
  });
  const all = [refresh(), refresh(), refresh()];
  release('token');
  assert.deepEqual(await Promise.all(all), ['token', 'token', 'token']);
  assert.equal(calls, 1);
});

test('a failed refresh can be tried again', async () => {
  let calls = 0;
  const refresh = singleFlight(async () => {
    if (++calls === 1) throw new Error('offline');
    return 'token';
  });
  await assert.rejects(refresh());
  assert.equal(await refresh(), 'token');
});

test('every API call names the install id (X-Device-Id), so per-device code limits cover forgot password and resend', () => {
  const id = '3f2b6c1e-8d2a-4c55-9a51-0d6c7f1a2b3c';
  // forgot password / resend: public, JSON body, no token
  assert.deepEqual(requestHeaders({ json: true, token: null, deviceId: id }), { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Device-Id': id });
  // signed-in GET
  assert.deepEqual(requestHeaders({ json: false, token: 'tok', deviceId: id }), { Accept: 'application/json', Authorization: 'Bearer tok', 'X-Device-Id': id });
  // no id (secure storage unavailable) or one the server would ignore: header left out
  assert.equal(requestHeaders({ json: false, token: null, deviceId: null })['X-Device-Id'], undefined);
  assert.equal(requestHeaders({ json: false, token: null, deviceId: 'short' })['X-Device-Id'], undefined);
});
test('403 COMPANY_SUSPENDED is a lost sign-in, and the sign-in screen says why', async () => {
  const { isSuspended, signOutNotice } = await import('./auth-rules.ts');
  assert.equal(isSuspended(403, 'COMPANY_SUSPENDED'), true);
  assert.equal(isSuspended(403, 'FORBIDDEN'), false);
  assert.equal(isSuspended(401, 'COMPANY_SUSPENDED'), false);
  assert.match(signOutNotice('COMPANY_SUSPENDED'), /suspended/);
  assert.match(signOutNotice('unauthorized after refresh'), /expired/);
});
