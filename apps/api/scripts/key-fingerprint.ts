/**
 * Prints the fingerprints of the configured FIELD_ENCRYPTION_KEY and BACKUP_ENCRYPTION_KEY (never the keys):
 *   npm run keys:fingerprint -w @geoattend/api
 * A fingerprint is an HMAC of a fixed label keyed by the key (lib/backup-crypto.ts): it identifies the key and
 * reveals nothing about it. Use it to label the key custody copies, and as FIELD_ENCRYPTION_KEY_ID for a backup job
 * that should not hold the field key itself (docs/BACKUPS.md).
 */
import { fieldKeyBytes } from '../src/config.js';
import { keyFingerprint } from '../src/lib/backup-crypto.js';

for (const [name, purpose] of [['FIELD_ENCRYPTION_KEY', 'field'], ['BACKUP_ENCRYPTION_KEY', 'backup']] as const) {
  const raw = (process.env[name] ?? '').trim();
  const bytes = raw ? fieldKeyBytes(raw) : null;
  console.log(`  ${name.padEnd(22)} ${!raw ? 'not set' : bytes ? keyFingerprint(bytes, purpose) : 'set, but not 32 bytes (base64 or 64 hex)'}`);
}
