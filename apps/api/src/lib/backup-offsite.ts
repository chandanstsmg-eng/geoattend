/**
 * Server-side encryption requested for every off-site backup object (scripts/backup-production.ts). The dump is
 * already encrypted by the client (lib/backup-crypto.ts); this is a second layer the bucket provider applies.
 *
 *   BACKUP_S3_SSE=AES256   (default) SSE-S3, provider-managed keys
 *   BACKUP_S3_SSE=aws:kms  SSE-KMS; BACKUP_S3_SSE_KMS_KEY_ID optionally names the key
 *   BACKUP_S3_SSE=none     ask for nothing: only for S3-compatible servers that reject the header (the client-side
 *                          encryption still applies)
 */
export function offsitePutOptions(env: Record<string, string | undefined>): { ServerSideEncryption?: 'AES256' | 'aws:kms'; SSEKMSKeyId?: string } {
  const mode = (env.BACKUP_S3_SSE ?? '').trim() || 'AES256';
  if (mode === 'none') return {};
  if (mode === 'AES256') return { ServerSideEncryption: 'AES256' };
  if (mode === 'aws:kms') {
    const keyId = (env.BACKUP_S3_SSE_KMS_KEY_ID ?? '').trim();
    return { ServerSideEncryption: 'aws:kms', ...(keyId ? { SSEKMSKeyId: keyId } : {}) };
  }
  throw new Error(`BACKUP_S3_SSE must be AES256, aws:kms or none (got "${mode}").`);
}
