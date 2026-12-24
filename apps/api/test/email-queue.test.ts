/**
 * The e-mail outbox (lib/email): dedupe, suppression, secrets never stored or logged, attachments carried, retries
 * with back-off, permanent failures, at-most-once with two concurrent senders, the company login, retention and
 * the outbox provider refused in production. No real mail is sent: a fake provider or the outbox provider.
 */
import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { one, q, tx, withOrg } from '../src/db/pool.js';
import { config, emailProvider as resolveProvider, productionConfigErrors } from '../src/config.js';
import { logger } from '../src/lib/logger.js';
import {
  backoffSeconds,
  clearEmailOutbox,
  emailOutbox,
  EmailDataError,
  EmailSendError,
  processEmailOutbox,
  purgeEmailAttachments,
  queueEmail,
  useEmailProvider,
} from '../src/lib/email/index.js';
import type { EmailProvider, OutgoingEmail } from '../src/lib/email/providers/index.js';
import { outboxProvider } from '../src/lib/email/providers/outbox.js';
import { SAMPLE_DATA } from '../src/lib/email/templates/samples.js';
import { createTestDatabase } from './helpers.js';

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let orgA: string;
let orgB: string;
const uid = () => crypto.randomUUID();
const addr = () => `person-${uid().slice(0, 8)}@acme.test`;

/** A provider that records what it is given; `fail` decides per call. */
function fakeProvider(fail: (m: OutgoingEmail, n: number) => EmailSendError | null = () => null, delayMs = 0) {
  const sent: OutgoingEmail[] = [];
  let calls = 0;
  const p: EmailProvider & { sent: OutgoingEmail[]; calls: () => number } = {
    name: 'smtp',
    sent,
    calls: () => calls,
    async send(m) {
      calls++;
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const e = fail(m, calls);
      if (e) throw e;
      sent.push(m);
      return { providerMessageId: `fake-${m.id}` };
    },
  };
  return p;
}

const row = (id: string) => one(`SELECT * FROM email_messages WHERE id = $1`, [id]);
const invoiceMail = (over: Partial<Parameters<typeof queueEmail>[0]> = {}) =>
  ({ template: 'invoice_generated' as const, to: addr(), data: SAMPLE_DATA.invoice_generated, orgId: orgA, ...over });

beforeAll(async () => {
  db = await createTestDatabase();
  orgA = (await one(`INSERT INTO organizations (name) VALUES ('Mail A') RETURNING id`))!.id;
  orgB = (await one(`INSERT INTO organizations (name) VALUES ('Mail B') RETURNING id`))!.id;
});
afterAll(async () => {
  useEmailProvider(null);
  await db.drop();
});
beforeEach(() => clearEmailOutbox());
afterEach(() => {
  useEmailProvider(null);
  vi.restoreAllMocks();
});

describe('queueing', () => {
  it('billing mail is stored rendered and QUEUED, from the billing sender, with its company', async () => {
    const id = (await queueEmail(invoiceMail()))!;
    const r = await row(id);
    expect(r).toMatchObject({ status: 'QUEUED', category: 'billing', org_id: orgA, contains_secret: false, attempts: 0, from_address: config.email.fromBilling });
    expect(r.body_html).toContain('TS/2026-27/000123');
    expect(r.body_text).toContain('₹2,360.00');
    expect(emailOutbox).toHaveLength(0); // not sent until the job runs
  });

  it('the same dedupe key is queued once: the second call answers null', async () => {
    const key = `invoice:${uid()}:generated`;
    const first = await queueEmail(invoiceMail({ dedupeKey: key }));
    const second = await queueEmail(invoiceMail({ dedupeKey: key }));
    expect(first).toBeTruthy();
    expect(second).toBeNull();
    expect((await one(`SELECT count(*)::int AS n FROM email_messages WHERE dedupe_key = $1`, [key]))!.n).toBe(1);
    // Concurrently, too.
    const k2 = `reminder:${uid()}:-3`;
    const ids = await Promise.all(Array.from({ length: 5 }, () => queueEmail(invoiceMail({ dedupeKey: k2 }))));
    expect(ids.filter(Boolean)).toHaveLength(1);
  });

  it('bad data fails the caller and nothing is queued', async () => {
    const to = addr();
    await expect(queueEmail(invoiceMail({ to, data: { ...SAMPLE_DATA.invoice_generated, totalPaise: 10.5 } }))).rejects.toThrow(EmailDataError);
    await expect(queueEmail(invoiceMail({ to: 'not-an-address' }))).rejects.toThrow(EmailDataError);
    await expect(queueEmail(invoiceMail({ to: 'a@b.test, c@d.test' }))).rejects.toThrow(EmailDataError);
    expect(await one(`SELECT 1 FROM email_messages WHERE to_address = $1`, [to])).toBeNull();
  });

  it('inside the caller’s transaction on the company login: kept on commit, gone on rollback; never for another company', async () => {
    const kept = addr();
    const id = await withOrg(orgA, () => tx((c) => queueEmail(invoiceMail({ to: kept }), c)));
    expect((await row(id!)).org_id).toBe(orgA);
    expect(await withOrg(orgA, () => one(`SELECT id FROM email_messages WHERE id = $1`, [id]))).toBeTruthy();
    expect(await withOrg(orgB, () => one(`SELECT id FROM email_messages WHERE id = $1`, [id]))).toBeNull();

    const lost = addr();
    await expect(
      withOrg(orgA, () =>
        tx(async (c) => {
          await queueEmail(invoiceMail({ to: lost }), c);
          throw new Error('invoice failed');
        }),
      ),
    ).rejects.toThrow('invoice failed');
    expect(await one(`SELECT 1 FROM email_messages WHERE to_address = $1`, [lost])).toBeNull();

    await expect(withOrg(orgA, () => tx((c) => queueEmail(invoiceMail({ orgId: orgB }), c)))).rejects.toThrow(/only queue mail for itself/);
    // The company login cannot change delivery state or read suppressions.
    await expect(withOrg(orgA, () => q(`UPDATE email_messages SET status = 'SENT' WHERE id = $1`, [id]))).rejects.toMatchObject({ code: '42501' });
    await q(`INSERT INTO email_suppressions (address, reason, source) VALUES ($1, 'MANUAL', 'test')`, [addr()]);
    await expect(withOrg(orgA, () => q(`SELECT * FROM email_suppressions`))).rejects.toMatchObject({ code: '42501' });
  });
});

describe('suppression', () => {
  it('a suppressed address is not sent: SUPPRESSED is recorded and null comes back', async () => {
    const to = addr();
    await q(`INSERT INTO email_suppressions (address, reason, source) VALUES ($1, 'HARD_BOUNCE', 'test')`, [to]);
    const p = fakeProvider();
    useEmailProvider(p);
    expect(await queueEmail(invoiceMail({ to: to.toUpperCase() }))).toBeNull();
    expect(await queueEmail({ template: 'otp', to, data: { code: '123456', expiresInMinutes: 5 } })).toBeNull();
    const rows = await q(`SELECT status FROM email_messages WHERE lower(to_address) = $1`, [to]);
    expect(rows.map((r) => r.status)).toEqual(['SUPPRESSED', 'SUPPRESSED']);
    expect(p.calls()).toBe(0);
  });

  it('an address suppressed after queueing is checked again at send time', async () => {
    const to = addr();
    const id = (await queueEmail(invoiceMail({ to })))!;
    await q(`INSERT INTO email_suppressions (address, reason, source) VALUES ($1, 'SPAM_COMPLAINT', 'test')`, [to]);
    const p = fakeProvider();
    useEmailProvider(p);
    await processEmailOutbox();
    expect((await row(id)).status).toBe('SUPPRESSED');
    expect(p.sent.find((m) => m.id === id)).toBeUndefined();
  });
});

describe('secrets (OTP, password reset) are never stored or logged', () => {
  it('sent at once; no body, no data; the code appears in no column and no log line', async () => {
    const lines: string[] = [];
    for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) {
      vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => {
        lines.push(JSON.stringify(args, (_k, v) => (v instanceof Error ? { message: v.message, stack: v.stack } : v)));
      }) as any);
    }
    const code = String(crypto.randomInt(100000, 999999));
    const token = `tok-${uid()}`;
    const to = addr();
    // First send fails (temporary), the immediate retry fails permanently: both paths log.
    useEmailProvider(fakeProvider((m, n) => (n === 1 ? new EmailSendError('SMTP 421: try later', false) : null)));
    const otpId = await queueEmail({ template: 'otp', to, data: { code, expiresInMinutes: 5 }, category: 'billing' });
    expect(otpId).toBeTruthy();
    useEmailProvider(fakeProvider(() => new EmailSendError('SMTP 550: mailbox unavailable', true)));
    const resetId = await queueEmail({ template: 'password_reset', to, data: { resetUrl: `https://app.timesync.test/reset-password#token=${token}`, expiresInMinutes: 60 } });
    expect(resetId).toBeNull(); // not sent
    const rows = await q(`SELECT * FROM email_messages WHERE to_address = $1 ORDER BY created_at`, [to]);
    expect(rows.map((r) => [r.template, r.status, r.category, r.contains_secret, r.body_html, r.body_text])).toEqual([
      ['otp', 'SENT', 'auth', true, null, null],
      ['password_reset', 'FAILED', 'auth', true, null, null],
    ]);
    expect(rows[0].attempts).toBe(2); // one immediate retry
    const everything = JSON.stringify(rows);
    expect(everything).not.toContain(code);
    expect(everything).not.toContain(token);
    expect(lines.length).toBeGreaterThan(0);
    const logged = lines.join('\n');
    expect(logged).not.toContain(code);
    expect(logged).not.toContain(token);
    expect(logged).not.toContain(to);
    // The database refuses a body on a secret template, whatever the code does.
    await expect(q(`UPDATE email_messages SET body_text = 'x' WHERE id = $1`, [otpId])).rejects.toMatchObject({ code: '23514' });
    await expect(q(`INSERT INTO email_messages (template, category, to_address, from_address, subject) VALUES ('otp','auth','a@b.test','f@b.test','s')`)).rejects.toMatchObject({ code: '23514' });
  });

  it('in tests the outbox provider keeps the rendered OTP in memory only, for the auth tests to read', async () => {
    const to = addr();
    await queueEmail({ template: 'otp', to, data: { code: '246810', expiresInMinutes: 5 } });
    const m = emailOutbox.find((x) => x.to === to)!;
    expect(m.text).toContain('246810');
    expect(m.subject).not.toContain('246810');
    expect(m.attachments.map((a) => a.cid)).toEqual(['timesync-logo']);
  });

  it('secret templates cannot carry attachments', async () => {
    await expect(queueEmail({ template: 'otp', to: addr(), data: { code: '123456', expiresInMinutes: 5 }, attachments: [{ filename: 'a.pdf', contentType: 'application/pdf', content: Buffer.from('x') }] })).rejects.toThrow(EmailDataError);
  });
});

describe('sending', () => {
  it('attachments are stored with their hash and carried byte for byte, after the inline logo', async () => {
    const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), crypto.randomBytes(40_000)]);
    const id = (await queueEmail(invoiceMail({ attachments: [{ filename: 'TS-2026-27-000123.pdf', contentType: 'application/pdf', content: pdf }] })))!;
    const r = await row(id);
    expect(r.attachments).toEqual([{ filename: 'TS-2026-27-000123.pdf', contentType: 'application/pdf', sizeBytes: pdf.length, sha256: crypto.createHash('sha256').update(pdf).digest('hex') }]);
    const p = fakeProvider();
    useEmailProvider(p);
    await processEmailOutbox();
    const sent = p.sent.find((m) => m.id === id)!;
    expect(sent.attachments.map((a) => a.filename)).toEqual(['iamin365-logo.png', 'TS-2026-27-000123.pdf']);
    expect(sent.attachments[1]!.content.equals(pdf)).toBe(true);
    expect((await row(id))).toMatchObject({ status: 'SENT', attempts: 1, provider: 'smtp', provider_message_id: `fake-${id}` });
  });

  it('a temporary failure is retried with exponential back-off until max attempts, then FAILED', async () => {
    expect([1, 2, 3, 4, 5].map((n) => backoffSeconds(n, 0.5))).toEqual([60, 240, 960, 3840, 15360]);
    expect(backoffSeconds(9, 0.5)).toBe(21600); // capped at 6 h
    expect(backoffSeconds(1, 0)).toBe(54);
    expect(backoffSeconds(1, 1)).toBe(66);

    await q(`UPDATE email_messages SET status = 'SENT' WHERE status = 'QUEUED'`);
    const id = (await queueEmail(invoiceMail()))!;
    await q(`UPDATE email_messages SET max_attempts = 3 WHERE id = $1`, [id]);
    useEmailProvider(fakeProvider(() => new EmailSendError('SMTP 421: busy', false)));
    const before = Date.now();
    await processEmailOutbox({ jitter: 0.5 });
    let r = await row(id);
    expect(r).toMatchObject({ status: 'QUEUED', attempts: 1, last_error: 'SMTP 421: busy' });
    const wait = (new Date(r.next_attempt_at).getTime() - before) / 1000;
    expect(wait).toBeGreaterThan(55);
    expect(wait).toBeLessThan(70);
    await processEmailOutbox(); // not due yet
    expect((await row(id)).attempts).toBe(1);
    await q(`UPDATE email_messages SET next_attempt_at = now() WHERE id = $1`, [id]);
    await processEmailOutbox({ jitter: 0.5 });
    r = await row(id);
    expect(r).toMatchObject({ status: 'QUEUED', attempts: 2 });
    expect((new Date(r.next_attempt_at).getTime() - Date.now()) / 1000).toBeGreaterThan(200);
    await q(`UPDATE email_messages SET next_attempt_at = now() WHERE id = $1`, [id]);
    await processEmailOutbox();
    expect(await row(id)).toMatchObject({ status: 'FAILED', attempts: 3 });
  });

  it('a permanent failure ends FAILED at once; an inactive address is also suppressed', async () => {
    const to = addr();
    const id = (await queueEmail(invoiceMail({ to })))!;
    useEmailProvider(fakeProvider(() => new EmailSendError('Postmark HTTP 422 ErrorCode 406: inactive', true, 'PROVIDER_INACTIVE')));
    await processEmailOutbox();
    expect(await row(id)).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(await one(`SELECT reason, source, message_id FROM email_suppressions WHERE address = $1`, [to])).toEqual({ reason: 'PROVIDER_INACTIVE', source: 'smtp-send', message_id: id });
  });

  it('two workers at once send every message exactly once (FOR UPDATE SKIP LOCKED)', async () => {
    await q(`UPDATE email_messages SET status = 'SENT' WHERE status = 'QUEUED'`);
    const ids = await Promise.all(Array.from({ length: 24 }, () => queueEmail(invoiceMail())));
    const p = fakeProvider(() => null, 15);
    useEmailProvider(p);
    const [a, b, c] = await Promise.all([processEmailOutbox(), processEmailOutbox(), processEmailOutbox()]);
    expect(a.sent + b.sent + c.sent).toBe(24);
    expect([a.sent, b.sent, c.sent].filter((n) => n > 0).length).toBeGreaterThan(1); // they really ran side by side
    const sentIds = p.sent.map((m) => m.id).sort();
    expect(sentIds).toEqual([...(ids as string[])].sort());
    expect(new Set(sentIds).size).toBe(24);
    expect((await q(`SELECT DISTINCT status, attempts FROM email_messages WHERE id = ANY($1)`, [ids]))).toEqual([{ status: 'SENT', attempts: 1 }]);
  });

  it('a send interrupted by a dying worker is not repeated: FAILED, outcome unknown', async () => {
    const id = (await queueEmail(invoiceMail()))!;
    await q(`UPDATE email_messages SET status = 'SENDING', attempts = 1, next_attempt_at = now() - interval '1 second' WHERE id = $1`, [id]);
    const p = fakeProvider();
    useEmailProvider(p);
    const run = await processEmailOutbox();
    expect(run.interrupted).toBeGreaterThanOrEqual(1);
    expect((await row(id))).toMatchObject({ status: 'FAILED' });
    expect((await row(id)).last_error).toMatch(/outcome is unknown/);
    expect(p.sent.find((m) => m.id === id)).toBeUndefined();
  });

  it('with no provider configured nothing is claimed: mail waits', async () => {
    const id = (await queueEmail(invoiceMail()))!;
    const saved = config.email.provider;
    config.email.provider = 'none';
    try {
      await processEmailOutbox();
      expect((await row(id))).toMatchObject({ status: 'QUEUED', attempts: 0 });
    } finally {
      config.email.provider = saved;
    }
  });

  it('attachment bytes of finished mail are removed after the retention period; the metadata stays', async () => {
    const id = (await queueEmail(invoiceMail({ attachments: [{ filename: 'x.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1') }] })))!;
    const queued = (await queueEmail(invoiceMail({ attachments: [{ filename: 'y.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-2') }] })))!;
    await q(`UPDATE email_messages SET status = 'SENT', updated_at = now() - interval '40 days' WHERE id = $1`, [id]);
    await q(`UPDATE email_messages SET updated_at = now() - interval '40 days' WHERE id = $1`, [queued]);
    await purgeEmailAttachments(30);
    expect(await one(`SELECT content IS NULL AS gone, purged_at IS NOT NULL AS purged FROM email_attachments WHERE message_id = $1`, [id])).toEqual({ gone: true, purged: true });
    expect(await one(`SELECT content IS NULL AS gone FROM email_attachments WHERE message_id = $1`, [queued])).toEqual({ gone: false }); // still to be sent
    expect((await row(id)).attachments).toHaveLength(1);
  });
});

describe('the outbox provider', () => {
  it('is refused in production, by the config check and when sending', async () => {
    expect(productionConfigErrors({ EMAIL_PROVIDER: 'outbox' }).join('\n')).toMatch(/EMAIL_PROVIDER=outbox never sends/);
    expect(resolveProvider('', '', 'production')).toBe('none');
    expect(resolveProvider('', '', 'test')).toBe('outbox');
    expect(resolveProvider('', 'smtp://x', 'development')).toBe('smtp');
    expect(resolveProvider('ses', '', 'production')).toBe('ses');
    config.isProduction = true;
    try {
      await expect(outboxProvider.send({ id: uid(), template: 'welcome', category: 'auth', from: 'a@b.test', to: 'c@d.test', replyTo: null, subject: 's', html: '', text: '', attachments: [] })).rejects.toThrow(/refused in production/);
    } finally {
      config.isProduction = false;
    }
  });
});
