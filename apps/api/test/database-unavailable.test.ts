/**
 * GET /api/v1/sos?open=true (polled every 15 s by the dashboard) answered 500 while the sample company was
 * being rebuilt under a running server: the seed drops the database WITH (FORCE) and creates it again, so a
 * request meets a closed pooled connection ("Connection terminated unexpectedly", no code) or a database that
 * does not exist yet (3D000). Those are a database that is briefly not there, answered 503 so the page retries.
 */
import { describe, expect, it } from 'vitest';
import { isDatabaseUnavailable } from '../src/lib/errors.js';

describe('a database that is briefly not there', () => {
  it('is recognised for connection loss, restarts and a database being recreated', () => {
    for (const code of ['ECONNREFUSED', 'ECONNRESET', '57P01', '57P03', '3D000', 'ETIMEDOUT']) expect(isDatabaseUnavailable({ code })).toBe(true);
    expect(isDatabaseUnavailable(new Error('Connection terminated unexpectedly'))).toBe(true);
    expect(isDatabaseUnavailable(new Error('Connection terminated'))).toBe(true);
    expect(isDatabaseUnavailable({ errors: [{ code: 'ECONNREFUSED' }] })).toBe(true);
  });

  it('is not used for real query errors, which stay visible as 500', () => {
    expect(isDatabaseUnavailable({ code: '42P01', message: 'relation "x" does not exist' })).toBe(false);
    expect(isDatabaseUnavailable({ code: '42703', message: 'Connection terminated' })).toBe(false);
    expect(isDatabaseUnavailable(new Error('boom'))).toBe(false);
    expect(isDatabaseUnavailable(null)).toBe(false);
  });
});
