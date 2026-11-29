/**
 * Restore a backup INTO A NEW DATABASE, never over the live one:
 *   npm run db:restore -- data/backups/geoattend-....dump.enc geoattend_restored
 * The target must not exist; it is created here. With NODE_ENV=production also set RESTORE_CONFIRM
 * to the new name. Then point PG_DATABASE (embedded) or DATABASE_URL at it after checking the data.
 *
 * An encrypted backup (.dump.enc) needs the BACKUP_ENCRYPTION_KEY it was made with. It is decrypted into a private
 * temporary folder and its AES-GCM tag (and the manifest's SHA-256s, when the manifest is beside it) are verified
 * BEFORE the new database is created: a wrong key or an altered file creates nothing. The decrypted copy is
 * deleted afterwards. A legacy plain .dump (from before encryption) is still restored, with a warning.
 *
 * FIELD_ENCRYPTION_KEY: the backup records the fingerprint of the key its bank account numbers need. A different (or,
 * in production, a missing) configured key is refused before anything is created, unless
 * RESTORE_ALLOW_FIELD_KEY_MISMATCH=true. After the restore one stored account number is decrypted to prove the key;
 * if that fails the command exits 2 and says so (the new database is left for inspection).
 */
import { execFileSync } from 'node:child_process';
import { config } from '../src/config.js';
import { embeddedBinary, ensureDatabase } from '../src/db/postgres.js';
import { clientEnvironment, ensureTenantRole, prepareRestoreTarget } from '../src/db/restore-target.js';
import { openBackup, resolveBackupKey } from '../src/lib/backup-io.js';
import { checkFieldKey, configuredFieldKeyId, probeBankAccounts } from '../src/lib/backup-keys.js';

const [file, target] = process.argv.slice(2);
if (!file || !target) {
  console.error('Usage: npm run db:restore -- <backup.dump.enc | backup.dump> <new_database_name>');
  process.exit(1);
}
let cleanup = () => undefined as void;
try {
  // The tool is found BEFORE the new database is created: otherwise a missing pg_restore left an empty
  // database behind, and the retry was refused because the name now existed.
  // PG_BIN, when set, wins; else PATH for an external server, else the embedded package (none on Windows).
  const pgRestore = config.externalDatabaseUrl && !process.env.PG_BIN ? 'pg_restore' : await embeddedBinary('pg_restore');
  // A restore never needs the key to exist (a legacy plain dump), so a missing key is only an error for an encrypted file.
  const key = (process.env.BACKUP_ENCRYPTION_KEY ?? '').trim() ? resolveBackupKey(process.env, false).key : null;
  const t0 = Date.now();
  const opened = await openBackup(file, key);
  cleanup = opened.cleanup;
  for (const w of opened.warnings) console.warn(`  WARNING: ${w}`);
  if (opened.encrypted) console.log(`  Decrypted and verified (AES-256-GCM tag${opened.manifest?.encryption ? ', manifest SHA-256s' : ''}) in ${((Date.now() - t0) / 1000).toFixed(1)} s.`);
  const verdict = checkFieldKey({
    recorded: opened.header?.fieldKeyId ?? opened.manifest?.fieldKeyId ?? null,
    configured: configuredFieldKeyId(process.env, config.isProduction),
    production: config.isProduction,
    allowMismatch: process.env.RESTORE_ALLOW_FIELD_KEY_MISMATCH === 'true',
  });
  if (verdict.action === 'refuse') throw new Error(verdict.message);
  console[verdict.action === 'ok' ? 'log' : 'warn'](`  ${verdict.action === 'ok' ? '' : 'WARNING: '}${verdict.message}`);
  const liveUrl = await ensureDatabase();
  await ensureTenantRole(liveUrl); // before creating anything: a missing role must not leave an empty database behind
  const url = await prepareRestoreTarget(liveUrl, target, { production: config.isProduction, confirm: process.env.RESTORE_CONFIRM });
  const client = clientEnvironment(url);
  execFileSync(pgRestore, ['--no-owner', '--exit-on-error', `--dbname=${client.url}`, opened.dumpPath], { stdio: 'inherit', windowsHide: true, env: { ...process.env, PGPASSWORD: client.password } });
  console.log(`  Restored into new database "${target}". The live database was not touched.`);
  const probe = await probeBankAccounts(url);
  if (probe.result === 'ok') console.log(`  Bank account numbers: one of ${probe.total} decrypted with the configured FIELD_ENCRYPTION_KEY.`);
  else if (probe.result === 'none') console.log('  Bank account numbers: none stored, so the FIELD_ENCRYPTION_KEY could not be tested on the data.');
  else {
    console.error(`  FIELD_ENCRYPTION_KEY does NOT open the restored bank account numbers (${probe.total} stored). Do not switch over: set the key the backup was made with.`);
    cleanup();
    process.exit(2);
  }
} catch (err) {
  console.error(`  ${(err as Error).message}`);
  cleanup();
  process.exit(1);
}
cleanup();
process.exit(0);
