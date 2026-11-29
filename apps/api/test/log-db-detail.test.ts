/**
 * Database audit (logging): a PostgreSQL error that reaches the log ("unhandled error") must not carry the values of the
 * row it refused. node-postgres puts them in `detail`, and pino's error serializer copies every field of the error.
 */
import { Writable } from 'node:stream';
import pg from 'pg';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { logger, redactDatabaseDetail } from '../src/lib/logger.js';

const ROW = 'Failing row contains (5c0e, someone@example.com, scrypt$32768$8$3$c2FsdA==$aGFzaA==, 12.9716, 77.5946).';

describe('database error details in the log', () => {
  it('drops the row values of a refused row and of a duplicate key', () => {
    expect(redactDatabaseDetail(ROW)).toBe('Failing row contains ([row values redacted]).');
    expect(redactDatabaseDetail('Key (lower(email))=(someone@example.com) already exists.')).toBe('Key (lower(email))=([redacted]) already exists.');
    expect(redactDatabaseDetail('Key (employee_id)=(9b2f0c1e-0000-4000-8000-000000000001) is not present in table "users".')).toBe('Key (employee_id)=([redacted]) is not present in table "users".');
    expect(redactDatabaseDetail('Key (employee_id, month)=(abc, 2026-10) conflicts with existing key')).toContain('=([redacted]) conflicts');
  });

  it('the logger writes the redacted detail, keeping the code and message', () => {
    const lines: string[] = [];
    const sink = new Writable({ write: (c, _e, cb) => (lines.push(String(c)), cb()) });
    // The same serializer configuration as the application's logger, writing to memory.
    const test = pino({ serializers: (logger as any)[pino.symbols.serializersSym] }, sink);
    const e: any = new pg.DatabaseError('null value in column "full_name" of relation "users" violates not-null constraint', 10, 'error');
    e.code = '23502';
    e.detail = ROW;
    test.error({ err: e }, 'unhandled error');
    const out = JSON.parse(lines.join(''));
    expect(out.err.code).toBe('23502');
    expect(out.err.message).toContain('violates not-null constraint');
    expect(JSON.stringify(out)).not.toMatch(/someone@example\.com|scrypt|12\.9716|77\.5946/);
  });
});
