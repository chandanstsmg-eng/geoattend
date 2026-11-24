/**
 * Field encryption (lib/field-crypto.ts) and its key (FIELD_ENCRYPTION_KEY, config.ts). No database needed.
 */
import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { config, fieldKeyProblem, productionConfigErrors } from '../src/config.js';
import { decryptField, encryptField, resetFieldKeyForTests } from '../src/lib/field-crypto.js';

const original = config.fieldEncryptionKey;
afterEach(() => {
  config.fieldEncryptionKey = original;
  resetFieldKeyForTests();
});

describe('field encryption', () => {
  it('round-trips, with a fresh IV every time, and never stores the plain value', () => {
    const a = encryptField('123456789012', 'bank_account:e1');
    const b = encryptField('123456789012', 'bank_account:e1');
    expect(a).not.toBe(b);
    expect(a).not.toContain('123456789012');
    expect(a.startsWith('v1.')).toBe(true);
    expect(decryptField(a, 'bank_account:e1')).toBe('123456789012');
    expect(decryptField(b, 'bank_account:e1')).toBe('123456789012');
  });

  it('refuses a value moved to another record, altered, or made with another key', () => {
    const box = encryptField('987654321', 'bank_account:e1');
    expect(() => decryptField(box, 'bank_account:e2')).toThrow();
    const [v, iv, tag, body] = box.split('.');
    const flipped = Buffer.from(body!, 'base64url');
    flipped[0] ^= 1;
    expect(() => decryptField([v, iv, tag, flipped.toString('base64url')].join('.'), 'bank_account:e1')).toThrow();
    expect(() => decryptField('not-a-box', 'bank_account:e1')).toThrow();
    config.fieldEncryptionKey = crypto.randomBytes(32).toString('base64');
    resetFieldKeyForTests();
    expect(() => decryptField(box, 'bank_account:e1')).toThrow();
    // The configured key itself works, base64 or hex.
    expect(decryptField(encryptField('42', 'c'), 'c')).toBe('42');
    config.fieldEncryptionKey = crypto.randomBytes(32).toString('hex');
    resetFieldKeyForTests();
    expect(decryptField(encryptField('43', 'c'), 'c')).toBe('43');
  });

  it('refuses an unusable key instead of falling back', () => {
    config.fieldEncryptionKey = crypto.randomBytes(16).toString('base64');
    resetFieldKeyForTests();
    expect(() => encryptField('1', 'c')).toThrow(/32 bytes/);
  });
});

describe('FIELD_ENCRYPTION_KEY in production', () => {
  it('is required, must be 32 bytes and not a placeholder, and the message never contains the value', () => {
    expect(fieldKeyProblem('')).toMatch(/required/);
    expect(fieldKeyProblem('change-me')).toMatch(/placeholder/);
    const short = crypto.randomBytes(20).toString('base64');
    expect(fieldKeyProblem(short)).toMatch(/32 bytes/);
    expect(fieldKeyProblem(short)).not.toContain(short);
    expect(fieldKeyProblem(crypto.randomBytes(32).toString('base64'))).toBeNull();
    expect(fieldKeyProblem(crypto.randomBytes(32).toString('hex'))).toBeNull();
    expect(productionConfigErrors({ NODE_ENV: 'production' }).join('\n')).toContain('FIELD_ENCRYPTION_KEY is required');
  });
});
