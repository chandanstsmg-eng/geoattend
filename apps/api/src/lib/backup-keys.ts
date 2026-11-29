/**
 * FIELD_ENCRYPTION_KEY and backups (audit: the key was in no backup, so a restored database without it cannot show or
 * pay to any bank account). The key is deliberately NOT put in the backup: whoever holds a backup must not also hold
 * the key to its bank data. Instead:
 *
 *   - every backup records the key's fingerprint (`fieldKeyId`, lib/backup-crypto.ts keyFingerprint) in its encrypted
 *     header and its manifest;
 *   - a restore compares it with the configured key's fingerprint and refuses a mismatch (RESTORE_ALLOW_FIELD_KEY_MISMATCH=true
 *     to restore anyway, e.g. to recover everything except account numbers);
 *   - after the restore, one stored account number is decrypted with the configured key, which proves the key on the data.
 *
 * The backup job needs only the fingerprint: give it FIELD_ENCRYPTION_KEY_ID (printed by `npm run keys:fingerprint`)
 * instead of the key where it should not hold the key.
 */
import pg from 'pg';
import { fieldKeyBytes } from '../config.js';
import { keyFingerprint } from './backup-crypto.js';
import { bankAccountContext, decryptField, fieldKeyId } from './field-crypto.js';

const ID = /^hmac-sha256:[0-9a-f]{32}$/;

/** The fingerprint a backup records. Production: from FIELD_ENCRYPTION_KEY or FIELD_ENCRYPTION_KEY_ID, else refused. */
export function backupFieldKeyId(env: Record<string, string | undefined>, production: boolean): string {
  const raw = (env.FIELD_ENCRYPTION_KEY ?? '').trim();
  if (raw) {
    const bytes = fieldKeyBytes(raw);
    if (!bytes) throw new Error('FIELD_ENCRYPTION_KEY is set but is not 32 bytes (base64 or 64 hex characters).');
    return keyFingerprint(bytes, 'field');
  }
  const id = (env.FIELD_ENCRYPTION_KEY_ID ?? '').trim();
  if (id) {
    if (!ID.test(id)) throw new Error('FIELD_ENCRYPTION_KEY_ID must be the value printed by `npm run keys:fingerprint` (hmac-sha256:<32 hex>).');
    return id;
  }
  if (production) throw new Error('Set FIELD_ENCRYPTION_KEY_ID (npm run keys:fingerprint on a machine holding the key) so this backup records which FIELD_ENCRYPTION_KEY its bank account numbers need.');
  return fieldKeyId(); // development: the key derived from JWT_SECRET
}

/** The fingerprint of the key this restoring process would use, or null when none is configured (production). */
export function configuredFieldKeyId(env: Record<string, string | undefined>, production: boolean): string | null {
  const raw = (env.FIELD_ENCRYPTION_KEY ?? '').trim();
  if (raw) {
    const bytes = fieldKeyBytes(raw);
    return bytes ? keyFingerprint(bytes, 'field') : null;
  }
  if (production) return null;
  try {
    return fieldKeyId();
  } catch {
    return null;
  }
}

export type FieldKeyVerdict = { action: 'ok' | 'warn' | 'refuse'; message: string };

/** Whether a restore may go ahead, given the backup's recorded fingerprint and the configured one. */
export function checkFieldKey(o: { recorded?: string | null; configured?: string | null; production: boolean; allowMismatch: boolean }): FieldKeyVerdict {
  const { recorded, configured } = o;
  if (!recorded) {
    return { action: 'warn', message: 'This backup does not record which FIELD_ENCRYPTION_KEY it needs (made before key fingerprints). The account-number check after the restore proves the key instead.' };
  }
  if (!configured) {
    const message = `No FIELD_ENCRYPTION_KEY is configured. This backup's bank account numbers need the key ${recorded}; without it they cannot be shown or paid to.`;
    if (o.allowMismatch) return { action: 'warn', message: `${message} Restoring anyway (RESTORE_ALLOW_FIELD_KEY_MISMATCH=true).` };
    return { action: o.production ? 'refuse' : 'warn', message: o.production ? `${message} Set it (from the key custody copy, docs/BACKUPS.md) and run again.` : message };
  }
  if (recorded === configured) return { action: 'ok', message: `FIELD_ENCRYPTION_KEY matches the backup (${recorded}).` };
  const message = `Wrong FIELD_ENCRYPTION_KEY: the backup's bank account numbers were written with key ${recorded}; the configured key is ${configured}. A restore with this key would leave every account number unreadable.`;
  if (o.allowMismatch) return { action: 'warn', message: `${message} Restoring anyway (RESTORE_ALLOW_FIELD_KEY_MISMATCH=true).` };
  return { action: 'refuse', message: `${message} Nothing was restored. Set the right key, or RESTORE_ALLOW_FIELD_KEY_MISMATCH=true to restore without usable account numbers.` };
}

/** Decrypts one stored account number in the restored database with the configured key: 'none' when there are none. */
export async function probeBankAccounts(url: string): Promise<{ result: 'ok' | 'failed' | 'none'; total: number }> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    const exists = (await c.query(`SELECT to_regclass('public.employee_pay_identity') AS t`)).rows[0].t;
    if (!exists) return { result: 'none', total: 0 };
    const total = Number((await c.query(`SELECT count(*) FROM employee_pay_identity WHERE bank_account_enc IS NOT NULL`)).rows[0].count);
    const row = (await c.query(`SELECT employee_id, bank_account_enc FROM employee_pay_identity WHERE bank_account_enc IS NOT NULL ORDER BY employee_id LIMIT 1`)).rows[0];
    if (!row) return { result: 'none', total };
    try {
      decryptField(row.bank_account_enc, bankAccountContext(row.employee_id)); // the value is discarded, never printed
      return { result: 'ok', total };
    } catch {
      return { result: 'failed', total };
    }
  } finally {
    await c.end();
  }
}
