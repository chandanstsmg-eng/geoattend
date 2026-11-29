/**
 * Encryption at rest for database backups (audit, 29 Nov 2026: dumps held password hashes, PAN/UAN numbers and
 * location history in a plain file).
 *
 * Envelope scheme, Node's crypto only:
 *   - every backup gets its own random 256-bit data key and 96-bit IV; the dump is encrypted with AES-256-GCM as a
 *     stream (constant memory, no plain copy on disk while backing up);
 *   - the data key is wrapped (AES-256-GCM, its own IV) with BACKUP_ENCRYPTION_KEY, 32 bytes base64 or 64 hex;
 *   - the file carries a small authenticated header, so it can be restored even if its manifest is lost:
 *
 *     "TSBKENC1" | uint32 BE header length | header JSON | ciphertext | 16-byte GCM tag
 *
 *     The magic, length and header are the GCM additional data: changing any of them fails the tag.
 *
 * Decryption writes the plain dump to a private temporary folder and only returns once `final()` has accepted the
 * tag, so pg_restore never sees a byte of an altered or truncated file.
 *
 * Key fingerprints (`keyFingerprint`) identify a key without revealing it: an HMAC keyed by the key itself over a
 * fixed label. They are safe to store in manifests and logs; the keys never are.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fieldKeyBytes } from '../config.js';

export const MAGIC = Buffer.from('TSBKENC1', 'ascii');
/** The first bytes of a pg_dump custom-format file: a backup made before encryption existed. */
const PGDMP = Buffer.from('PGDMP', 'ascii');
const TAG_BYTES = 16;
export const ALGORITHM = 'AES-256-GCM';

export interface EncryptedHeader {
  format: 'timesync-backup';
  version: 1;
  alg: typeof ALGORITHM;
  /** Fingerprint of the BACKUP_ENCRYPTION_KEY that wraps the data key. */
  keyId: string;
  /** The data key, wrapped with BACKUP_ENCRYPTION_KEY. */
  wrap: { alg: typeof ALGORITHM; iv: string; tag: string; key: string };
  /** IV of the dump's own encryption. */
  iv: string;
  /** Fingerprint of the FIELD_ENCRYPTION_KEY the bank account numbers in this dump were written with, when known. */
  fieldKeyId?: string;
  createdAt: string;
}

export interface EncryptionRecord {
  algorithm: typeof ALGORITHM;
  keyWrap: typeof ALGORITHM;
  keyId: string;
  iv: string;
  authTag: string;
  /** SHA-256 and size of the plain dump, checked again after every decryption. */
  plainSha256: string;
  plainSize: number;
}

/** Why a BACKUP_ENCRYPTION_KEY value cannot be used, or null. Never includes the value. */
export function backupKeyProblem(value: string | undefined): string | null {
  const v = (value ?? '').trim();
  if (!v) return 'BACKUP_ENCRYPTION_KEY is required: 32 random bytes, base64 (openssl rand -base64 32).';
  if (/change[-_]?me|replace[-_]?me|your[-_]|example|placeholder/i.test(v)) return 'BACKUP_ENCRYPTION_KEY is still a placeholder value.';
  if (!fieldKeyBytes(v)) return 'BACKUP_ENCRYPTION_KEY must be exactly 32 bytes, base64-encoded (openssl rand -base64 32) or as 64 hex characters.';
  return null;
}

export function backupKeyBytes(value: string | undefined): Buffer {
  const problem = backupKeyProblem(value);
  if (problem) throw new Error(problem);
  return fieldKeyBytes(value!.trim())!;
}

/** A key's public identifier: HMAC-SHA-256 keyed by the key over a fixed label, first 128 bits. Not reversible. */
export function keyFingerprint(key: Buffer, purpose: 'backup' | 'field') {
  return `hmac-sha256:${crypto.createHmac('sha256', key).update(`timesync:key-fingerprint:v1:${purpose}`).digest('hex').slice(0, 32)}`;
}

export type BackupFileKind = 'encrypted' | 'plain-dump' | 'unknown';

/** What a backup file is, from its first bytes. */
export function backupFileKind(file: string): BackupFileKind {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(MAGIC.length);
    const n = fs.readSync(fd, head, 0, head.length, 0);
    if (n === MAGIC.length && head.equals(MAGIC)) return 'encrypted';
    if (n >= PGDMP.length && head.subarray(0, PGDMP.length).equals(PGDMP)) return 'plain-dump';
    return 'unknown';
  } finally {
    fs.closeSync(fd);
  }
}

/** Reads and parses the header of an encrypted backup. */
export function readHeader(file: string): { header: EncryptedHeader; aad: Buffer; bodyStart: number; size: number } {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  try {
    const pre = Buffer.alloc(MAGIC.length + 4);
    if (fs.readSync(fd, pre, 0, pre.length, 0) !== pre.length || !pre.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not an encrypted TimeSync backup.');
    const len = pre.readUInt32BE(MAGIC.length);
    if (len < 2 || len > 64 * 1024 || pre.length + len + TAG_BYTES > size) throw new Error('The encrypted backup is damaged (bad header length).');
    const json = Buffer.alloc(len);
    fs.readSync(fd, json, 0, len, pre.length);
    let header: EncryptedHeader;
    try {
      header = JSON.parse(json.toString('utf8'));
    } catch {
      throw new Error('The encrypted backup is damaged (unreadable header).');
    }
    if (header?.format !== 'timesync-backup' || header.version !== 1 || header.alg !== ALGORITHM || !header.wrap || !header.iv) throw new Error('Unsupported encrypted backup format.');
    return { header, aad: Buffer.concat([pre, json]), bodyStart: pre.length + len, size };
  } finally {
    fs.closeSync(fd);
  }
}

/** Creates a file only this OS user may read (POSIX mode 0600; on Windows the folder's ACL applies). Never replaces one. */
export function createPrivateWriteStream(file: string) {
  return fs.createWriteStream(file, { flags: 'wx', mode: 0o600 });
}

/** A new folder only this OS user may open (0700 on POSIX), for a decrypted dump during a restore. */
export function privateTempDir(prefix = 'timesync-restore-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    /* Windows: the user's own temp folder is already private to that user */
  }
  return dir;
}

/** Counts and hashes what passes through. */
function meter() {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  const t = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk);
      bytes += chunk.length;
      cb(null, chunk);
    },
  });
  return { t, done: () => ({ sha256: hash.digest('hex'), size: bytes }) };
}

/**
 * Encrypts `input` (a pg_dump stream) into `file`, which must not exist. Returns what the manifest records.
 * On any error the partial file stays for the FAILED manifest to describe; it holds only ciphertext.
 */
export async function encryptToFile(input: Readable, file: string, masterKey: Buffer, extra: { fieldKeyId?: string; createdAt?: string } = {}): Promise<EncryptionRecord> {
  const dataKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const wrapIv = crypto.randomBytes(12);
  const w = crypto.createCipheriv('aes-256-gcm', masterKey, wrapIv);
  w.setAAD(Buffer.from('timesync-backup-key-wrap-v1'));
  const wrapped = Buffer.concat([w.update(dataKey), w.final()]);
  const header: EncryptedHeader = {
    format: 'timesync-backup',
    version: 1,
    alg: ALGORITHM,
    keyId: keyFingerprint(masterKey, 'backup'),
    wrap: { alg: ALGORITHM, iv: wrapIv.toString('base64'), tag: w.getAuthTag().toString('base64'), key: wrapped.toString('base64') },
    iv: iv.toString('base64'),
    ...(extra.fieldKeyId ? { fieldKeyId: extra.fieldKeyId } : {}),
    createdAt: extra.createdAt ?? new Date().toISOString(),
  };
  const json = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(json.length);
  const aad = Buffer.concat([MAGIC, len, json]);
  const cipher = crypto.createCipheriv('aes-256-gcm', dataKey, iv);
  cipher.setAAD(aad);
  const plain = meter();
  const out = createPrivateWriteStream(file);
  let tag: Buffer | null = null;
  const frame = new Transform({
    construct(cb) {
      this.push(aad);
      cb();
    },
    transform(chunk: Buffer, _e, cb) {
      cb(null, cipher.update(chunk));
    },
    flush(cb) {
      const last = cipher.final();
      tag = cipher.getAuthTag();
      this.push(last);
      this.push(tag);
      cb();
    },
  });
  await pipeline(input, plain.t, frame, out);
  dataKey.fill(0);
  const p = plain.done();
  return { algorithm: ALGORITHM, keyWrap: ALGORITHM, keyId: header.keyId, iv: header.iv, authTag: tag!.toString('base64'), plainSha256: p.sha256, plainSize: p.size };
}

/** Unwraps the data key; a wrong BACKUP_ENCRYPTION_KEY is refused with its fingerprint, never its value. */
function unwrapKey(header: EncryptedHeader, masterKey: Buffer) {
  const configured = keyFingerprint(masterKey, 'backup');
  if (configured !== header.keyId) {
    throw new Error(`Wrong BACKUP_ENCRYPTION_KEY: this backup was encrypted with key ${header.keyId}, the configured key is ${configured}. Nothing was restored.`);
  }
  const u = crypto.createDecipheriv('aes-256-gcm', masterKey, Buffer.from(header.wrap.iv, 'base64'));
  u.setAAD(Buffer.from('timesync-backup-key-wrap-v1'));
  u.setAuthTag(Buffer.from(header.wrap.tag, 'base64'));
  try {
    return Buffer.concat([u.update(Buffer.from(header.wrap.key, 'base64')), u.final()]);
  } catch {
    throw new Error('The backup key does not open this backup (the wrapped key failed authentication). Nothing was restored.');
  }
}

/**
 * Decrypts an encrypted backup into `outFile` (created 0600). Resolves only after the GCM tag has been verified;
 * on any failure the partial output is deleted and an error says why. `expect` (from the manifest) is checked too.
 */
export async function decryptToFile(file: string, outFile: string, masterKey: Buffer, expect?: Pick<EncryptionRecord, 'plainSha256' | 'plainSize'>) {
  const { header, aad, bodyStart, size } = readHeader(file);
  const dataKey = unwrapKey(header, masterKey);
  const tag = Buffer.alloc(TAG_BYTES);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, tag, 0, TAG_BYTES, size - TAG_BYTES);
  } finally {
    fs.closeSync(fd);
  }
  const d = crypto.createDecipheriv('aes-256-gcm', dataKey, Buffer.from(header.iv, 'base64'));
  d.setAAD(aad);
  d.setAuthTag(tag);
  const plain = meter();
  const finalizer = new Transform({
    transform(chunk: Buffer, _e, cb) {
      cb(null, d.update(chunk));
    },
    flush(cb) {
      try {
        this.push(d.final()); // throws when the tag does not match: altered, truncated or wrong key
        cb();
      } catch {
        cb(new Error('The backup failed its integrity check (AES-GCM authentication tag): it was altered or damaged. Nothing was restored.'));
      }
    },
  });
  try {
    const end = size - TAG_BYTES - 1;
    const body = end >= bodyStart ? fs.createReadStream(file, { start: bodyStart, end }) : Readable.from([]);
    await pipeline(body, finalizer, plain.t, createPrivateWriteStream(outFile));
  } catch (err) {
    fs.rmSync(outFile, { force: true });
    throw err;
  } finally {
    dataKey.fill(0);
  }
  const p = plain.done();
  if (expect && (expect.plainSha256 !== p.sha256 || expect.plainSize !== p.size)) {
    fs.rmSync(outFile, { force: true });
    throw new Error('The decrypted dump does not match the SHA-256 recorded in its manifest. Nothing was restored.');
  }
  return { header, plainSha256: p.sha256, plainSize: p.size };
}
