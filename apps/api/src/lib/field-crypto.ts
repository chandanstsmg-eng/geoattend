/**
 * Encryption of single fields stored in the database (employees' full bank account numbers).
 *
 * AES-256-GCM with a random 96-bit IV per value, keyed by FIELD_ENCRYPTION_KEY (32 bytes, base64 or 64 hex characters). Each value is
 * bound to what it belongs to (`context`, e.g. "bank_account:<employee id>") as additional authenticated data, so a
 * stored value copied onto another row does not decrypt there. Stored as `v1.<iv>.<tag>.<ciphertext>` (base64url).
 *
 * Production refuses to start without the key (config.ts). In development and tests, without it, a key derived from
 * JWT_SECRET is used and a warning is logged once. Decrypted values are never logged: callers return them only from
 * the audited reveal route.
 */
import crypto from 'node:crypto';
import { config, fieldKeyBytes, fieldKeyProblem } from '../config.js';
import { logger } from './logger.js';
import { keyFingerprint } from './backup-crypto.js';

const VERSION = 'v1';
let cachedKey: Buffer | null = null;

function key(): Buffer {
  if (cachedKey) return cachedKey;
  if (config.fieldEncryptionKey) {
    const problem = fieldKeyProblem(config.fieldEncryptionKey);
    if (problem) throw new Error(problem);
    cachedKey = fieldKeyBytes(config.fieldEncryptionKey)!;
  } else {
    if (config.isProduction) throw new Error('FIELD_ENCRYPTION_KEY is required in production.');
    if (!config.jwtSecret) throw new Error('FIELD_ENCRYPTION_KEY is not set and there is no JWT_SECRET to derive a development key from.');
    logger.warn('FIELD_ENCRYPTION_KEY is not set: encrypting fields with a key derived from JWT_SECRET (development and tests only; production requires its own key).');
    cachedKey = crypto.createHash('sha256').update(`geoattend:field-encryption:${config.jwtSecret}`).digest();
  }
  return cachedKey;
}

/**
 * The configured key's public fingerprint (lib/backup-crypto.ts keyFingerprint): backups record it so a restore can
 * tell whether the right FIELD_ENCRYPTION_KEY is set. Never the key itself.
 */
export const fieldKeyId = () => keyFingerprint(key(), 'field');

/** What a bank account number is bound to (its AAD): shared by the pay-identity module and the restore check. */
export const bankAccountContext = (employeeId: string) => `employee_pay_identity.bank_account:${employeeId}`;

/** Tests only: forget the key, so a changed configuration is read again. */
export const resetFieldKeyForTests = () => void (cachedKey = null);

export function encryptField(plain: string, context: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  c.setAAD(Buffer.from(context, 'utf8'));
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [VERSION, ...[iv, c.getAuthTag(), body].map((b) => b.toString('base64url'))].join('.');
}

/** The plain value, or an error when the box was altered, belongs to another context or was made with another key. */
export function decryptField(box: string, context: string): string {
  const [version, iv, tag, body] = box.split('.');
  if (version !== VERSION || !iv || !tag || body === undefined) throw new Error('Unrecognised encrypted value.');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAAD(Buffer.from(context, 'utf8'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
}

/** Startup check: the key is usable (throws with the reason otherwise). Logs the development warning when it applies. */
export function assertFieldKey() {
  key();
}
