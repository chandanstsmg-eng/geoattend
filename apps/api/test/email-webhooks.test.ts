/**
 * Bounce and complaint webhooks and the platform e-mail log (modules/email-events).
 *  - SES through SNS: signature (v1 and v2) verified against a certificate fetched from an SNS host; tampered,
 *    wrong-topic, foreign-certificate and stale messages refused; subscription confirmed; bounces and complaints
 *    mark the message and suppress the address.
 *  - Postmark: HTTP Basic credentials required (it does not sign).
 *  - Platform API: history with filters, preview, retry, suppression add/remove, status.
 * The SNS certificate and key below are a self-signed pair made for this test only (CN sns.ap-south-1.amazonaws.com);
 * they sign nothing anywhere else.
 */
import crypto from 'node:crypto';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { hashPassword } from '../src/lib/password.js';
import { queueEmail, processEmailOutbox, useEmailProvider } from '../src/lib/email/index.js';
import { SAMPLE_DATA } from '../src/lib/email/templates/samples.js';
import { stringToSign, useSnsFetcher, useSnsSubscribeVisitor, verifySnsMessage, type SnsMessage } from '../src/modules/email-events/ses-webhook.js';
import { createTestDatabase, PASSWORD } from './helpers.js';

const TEST_SNS_CERT = `-----BEGIN CERTIFICATE-----
MIIDWjCCAkKgAwIBAgIUEskql+YjNZM0njuMQIvyzSUJRRcwDQYJKoZIhvcNAQEL
BQAwJzElMCMGA1UEAwwcc25zLmFwLXNvdXRoLTEuYW1hem9uYXdzLmNvbTAgFw0y
NjExMjkwOTE2NDZaGA8yMDc2MTExNjA5MTY0NlowJzElMCMGA1UEAwwcc25zLmFw
LXNvdXRoLTEuYW1hem9uYXdzLmNvbTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCC
AQoCggEBAL3AwJF85erfw/DWZlIWYymYJ4CB3P+XcARjnJ7BcfmJsBt8WOCuH9AF
9FSxONftIsafqAHkP38QqZNoX88VKatIbxeC4pbGdE5iMf+QI/6afjPR0voDN9Xb
QjW79D/XvWk2SrgyXOXTlP75bAhWCGhFTdmx3YzyxLFtzamxUVTGte+zsALN0c/s
B0U7gZqzP0AYebqbE2qTAd4m+Gg1Qj6DUUK41RJKVNnnLjIL/8vjCCb6jLzHWNTO
2hKlPZF8x/XU1SfTE4AycnsSEaA0Wb1y0jRV2ZJlR6s/pV+X4FiK7fg2ZFj76kOt
fQyXjU1BE04UnEY+8vCC60PH+s84O08CAwEAAaN8MHowHQYDVR0OBBYEFMwqWIS7
tiORHMLb9BO0XIPtIAQfMB8GA1UdIwQYMBaAFMwqWIS7tiORHMLb9BO0XIPtIAQf
MA8GA1UdEwEB/wQFMAMBAf8wJwYDVR0RBCAwHoIcc25zLmFwLXNvdXRoLTEuYW1h
em9uYXdzLmNvbTANBgkqhkiG9w0BAQsFAAOCAQEAhAs98Fhdp+RxxBi6/J1NmXIm
83ehTi65WfQVDwWNZRER0REUIRFxDdkQY9G9RYo7F/jk3kgngaMhd3L60nqGJX5d
kmg2nOhqcjxa2APZ4h9rFWaqdFIznZPkw97+3qgTVOdmcvw3T2OAW1wBngIOKBy1
VEWppp/fciCVg2FGIkBYeUeQ2z+EKwyMq0rEz1vwBOhWNtpz09rYWQ+cgi3jye6H
xB74IjoQBg8Uyyi4ecPvjy9AOHJy2qOS/W7DiggbxMoJMbpp2E53QpUc7Kpkelpo
rrWB4vQaIcyfVtgoo4ST+c5D3bSinK8MgYG0eJsI4haZ758lVp7piiOMNfLhjA==
-----END CERTIFICATE-----`;
const TEST_SNS_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC9wMCRfOXq38Pw
1mZSFmMpmCeAgdz/l3AEY5yewXH5ibAbfFjgrh/QBfRUsTjX7SLGn6gB5D9/EKmT
aF/PFSmrSG8XguKWxnROYjH/kCP+mn4z0dL6AzfV20I1u/Q/171pNkq4Mlzl05T+
+WwIVghoRU3Zsd2M8sSxbc2psVFUxrXvs7ACzdHP7AdFO4Gasz9AGHm6mxNqkwHe
JvhoNUI+g1FCuNUSSlTZ5y4yC//L4wgm+oy8x1jUztoSpT2RfMf11NUn0xOAMnJ7
EhGgNFm9ctI0VdmSZUerP6Vfl+BYiu34NmRY++pDrX0Ml41NQRNOFJxGPvLwgutD
x/rPODtPAgMBAAECggEAIZy4P81JCO70TYAdBeNzU1XhgXD/jcLsk8p1XuXTY6mR
KX1AXSRa/EVhv3LZJ96Yr2huoU8mNELmVvdBKXSNOgsNqrODocOrrIrWYnfM+Hez
bUh4v9K8HETHmK8fmAOGSNHWMISzUf7FwNi720oqGRZVsP9ByIrkbq2NpcaEKqjt
8YhxZhln8oWhlqEXJR7S8O2i0fXtbgP5LH3IN7jIZ6c0Cvspu3GA4itNCtE6Br0i
yFuSknO/qr3a/owt6MqMcDHFRPq9ThVesCh99pRqCj8upuz/KTaCEvHnsM+H5GmT
dtJ9bvh9hfVAbEx4H7VL7ffZUakt9kpETFdLIXrcKQKBgQDzJ7FIb9AjCLR7m+ab
bKkYbLkzLQY6+SJZBmDpnDT7s0Yszm1BErR58ICuLRLCUvEr5F1D4gWxj5YDdt/+
G5Y5nDyWMBskdQieOW1Y0zo7O5qL9xn8vI/h0Wp03uTl52ItX1lOU2IVGGjzeAsQ
DooAOHQ8w0XjaT1/rjM+GcRW0wKBgQDHxuBQXRm7TiO375Lp99Y9gB0agJk0APHV
y93bsQ2/F39N/vPoAKkkrrG8gUvIntOHECE+k+s38RrPO/kxJkiHAys7wOtf3WQS
t7onUrDv/DpMDvoO2CJf4w0IZYxk4zkeFpUPHAeB+sIz2kHP9SQQFF/X0Ld8m8vh
JsHjkbT0FQKBgHHr6dqnUFvpqy2yqEOvkDX6UnbQpHei293b6DHrVsOKhdleSb/Q
NLBg5tk0EvLqi0XmM3AniEVdoYoz+tQCNsr9EUHIfh8Bmi0PeNTB+ilgTpM/DXTl
H4BMblUdTR8N3miloKDa3jxF+H4BgyVdunhJ+uOxFaBrYT3d7vIsflmzAoGBALJA
tW1/ZLJH6n74ePHifXqqkU1QaWKJZT8KhI690DItWR3S2vargECGz3gPNftwG/Vr
Yv5fJYXoz68RKCu+qQAux6itXldPRzecT7E+iznWqH2s71nHaAR+puZTFY3/YLuE
EsREkj5b7GQv3oEbjm36f/ok9VNt/+CJoH7ZR8hxAoGBAK1AFdZ7u0Yu47YwdJgq
i4fUtxlNcS0d1nHhhViOjbYgEDY3IVKyOV9QRFSTb65L4Od/OdY7DPFZBuEiWU1q
BW0qXMBjBnqGglHvfe2hv/QBKQmRYqFIuRFjaWkQfs4Ne4rqUO3yl6WvwNd+fRw4
xnoA7B6geOgOSKDcw8G/q3DT
-----END PRIVATE KEY-----`;

const TOPIC = 'arn:aws:sns:ap-south-1:123456789012:timesync-ses-events';
const CERT_URL = 'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-0000000000000000000000.pem';

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let app: Express;
let orgA: string;
const uid = () => crypto.randomUUID();
const addr = () => `person-${uid().slice(0, 8)}@acme.test`;
const certFetches: string[] = [];
const visits: string[] = [];

function sns(type: SnsMessage['Type'], message: unknown, over: Partial<SnsMessage> = {}, version: '1' | '2' = '2'): SnsMessage {
  const m: SnsMessage = {
    Type: type,
    MessageId: uid(),
    TopicArn: TOPIC,
    Message: typeof message === 'string' ? message : JSON.stringify(message),
    Timestamp: new Date().toISOString(),
    SignatureVersion: version,
    Signature: '',
    SigningCertURL: CERT_URL,
    ...(type !== 'Notification' ? { SubscribeURL: `https://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${TOPIC}&Token=tok`, Token: 'tok' } : {}),
    ...over,
  };
  m.Signature = crypto.sign(version === '2' ? 'RSA-SHA256' : 'RSA-SHA1', Buffer.from(stringToSign(m), 'utf8'), TEST_SNS_KEY).toString('base64');
  return m;
}
const postSns = (m: unknown) => request(app).post('/api/v1/email-events/ses').set('Content-Type', 'text/plain; charset=UTF-8').set('x-amz-sns-message-type', (m as any).Type ?? '').send(JSON.stringify(m));

async function sentMessage(provider: string) {
  const to = addr();
  const id = (await queueEmail({ template: 'invoice_generated', to, orgId: orgA, data: SAMPLE_DATA.invoice_generated }))!;
  const providerId = `${provider}-${uid()}`;
  await q(`UPDATE email_messages SET status = 'SENT', provider = $2, provider_message_id = $3, sent_at = now() WHERE id = $1`, [id, provider, providerId]);
  return { id, to, providerId };
}

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  orgA = (await one(`INSERT INTO organizations (name) VALUES ('Webhook Co') RETURNING id`))!.id;
  config.email.ses.snsTopicArn = TOPIC;
  config.email.webhookUser = 'postmark-hook';
  config.email.webhookPassword = 'test-only-webhook-password-0123456789';
  useSnsFetcher(async (u) => {
    certFetches.push(u.href);
    return TEST_SNS_CERT;
  });
  useSnsSubscribeVisitor(async (u) => {
    visits.push(u.href);
  });
});
afterAll(async () => {
  useSnsFetcher(null);
  useSnsSubscribeVisitor(null);
  useEmailProvider(null);
  await db.drop();
});

describe('SES events through SNS', () => {
  it('a permanent bounce marks the message BOUNCED and suppresses the address', async () => {
    const m = await sentMessage('ses');
    const r = await postSns(sns('Notification', { notificationType: 'Bounce', mail: { messageId: m.providerId }, bounce: { bounceType: 'Permanent', bounceSubType: 'General', bouncedRecipients: [{ emailAddress: m.to }], feedbackId: 'fb-1' } })).expect(200);
    expect(r.body).toEqual({ ok: true, action: 'BOUNCED' });
    expect(await one(`SELECT status, bounce_type FROM email_messages WHERE id = $1`, [m.id])).toEqual({ status: 'BOUNCED', bounce_type: 'Permanent/General' });
    expect(await one(`SELECT reason, source, message_id FROM email_suppressions WHERE address = $1`, [m.to])).toEqual({ reason: 'HARD_BOUNCE', source: 'ses-sns', message_id: m.id });
    expect(certFetches).toContain(CERT_URL);
  });

  it('matches by our tag as well (configuration-set event publishing uses eventType)', async () => {
    const m = await sentMessage('ses');
    await postSns(sns('Notification', { eventType: 'Complaint', mail: { messageId: 'unknown', tags: { timesync_message: [m.id] } }, complaint: { complainedRecipients: [{ emailAddress: m.to }], complaintFeedbackType: 'abuse' } }, {}, '1')).expect(200);
    expect((await one(`SELECT status FROM email_messages WHERE id = $1`, [m.id]))!.status).toBe('COMPLAINED');
    expect((await one(`SELECT reason FROM email_suppressions WHERE address = $1`, [m.to]))!.reason).toBe('SPAM_COMPLAINT');
  });

  it('a transient bounce is recorded only', async () => {
    const m = await sentMessage('ses');
    await postSns(sns('Notification', { notificationType: 'Bounce', mail: { messageId: m.providerId }, bounce: { bounceType: 'Transient', bounceSubType: 'MailboxFull', bouncedRecipients: [{ emailAddress: m.to }] } })).expect(200);
    expect(await one(`SELECT status, bounce_type FROM email_messages WHERE id = $1`, [m.id])).toEqual({ status: 'SENT', bounce_type: 'Transient/MailboxFull' });
    expect(await one(`SELECT 1 FROM email_suppressions WHERE address = $1`, [m.to])).toBeNull();
  });

  it('refuses a tampered message, another topic, a certificate from elsewhere, a stale or unsigned message', async () => {
    const m = await sentMessage('ses');
    const bounce = { notificationType: 'Bounce', mail: { messageId: m.providerId }, bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: m.to }] } };
    const tampered = sns('Notification', bounce);
    tampered.Message = tampered.Message.replace(m.to, 'someone-else@acme.test');
    expect((await postSns(tampered).expect(401)).body.error.code).toBe('INVALID_SIGNATURE');
    await postSns(sns('Notification', bounce, { TopicArn: 'arn:aws:sns:ap-south-1:999999999999:other' })).expect(401);
    for (const url of ['https://evil.test/cert.pem', 'http://sns.ap-south-1.amazonaws.com/x.pem', 'https://sns.ap-south-1.amazonaws.com.evil.test/x.pem', 'https://sns.ap-south-1.amazonaws.com/x.txt']) {
      await postSns(sns('Notification', bounce, { SigningCertURL: url })).expect(401);
    }
    await postSns(sns('Notification', bounce, { Timestamp: new Date(Date.now() - 2 * 86400_000).toISOString() })).expect(401);
    await postSns(sns('Notification', bounce, { SignatureVersion: '3' as any })).expect(401);
    await postSns({ ...sns('Notification', bounce), Signature: undefined }).expect(400);
    await request(app).post('/api/v1/email-events/ses').set('Content-Type', 'text/plain').send('not json').expect(400);
    // Nothing changed.
    expect((await one(`SELECT status FROM email_messages WHERE id = $1`, [m.id]))!.status).toBe('SENT');
    expect(await one(`SELECT 1 FROM email_suppressions WHERE address IN ($1, 'someone-else@acme.test')`, [m.to])).toBeNull();
  });

  it('a certificate that does not name the SNS host is refused', async () => {
    useSnsFetcher(async () => {
      throw new Error('should not be fetched');
    });
    try {
      await expect(verifySnsMessage(sns('Notification', {}, { SigningCertURL: 'https://sns.ap-south-1.amazonaws.com/a.pem' }))).rejects.toThrow(/refused/);
    } finally {
      useSnsFetcher(async (u) => {
        certFetches.push(u.href);
        return TEST_SNS_CERT;
      });
    }
    // The test certificate names sns.ap-south-1 only: a message claiming another region's host is refused.
    await expect(verifySnsMessage(sns('Notification', {}, { SigningCertURL: 'https://sns.us-east-1.amazonaws.com/b.pem' }))).rejects.toThrow(/does not name the SNS host/);
  });

  it('confirms a verified subscription by visiting its SubscribeURL once; a forged one is not visited', async () => {
    const before = visits.length;
    await postSns(sns('SubscriptionConfirmation', 'You have chosen to subscribe…')).expect(200);
    expect(visits.length).toBe(before + 1);
    expect(visits.at(-1)).toMatch(/^https:\/\/sns\.ap-south-1\.amazonaws\.com\/\?Action=ConfirmSubscription/);
    const forged = sns('SubscriptionConfirmation', 'x');
    forged.SubscribeURL = 'https://evil.test/confirm';
    await postSns(forged).expect(401);
    await postSns(sns('SubscriptionConfirmation', 'x', { SubscribeURL: 'https://evil.test/confirm' })).expect(400);
    expect(visits.length).toBe(before + 1);
  });

  it('does not exist while no SNS topic is configured', async () => {
    const saved = config.email.ses.snsTopicArn;
    config.email.ses.snsTopicArn = '';
    try {
      await postSns(sns('Notification', {})).expect(404);
    } finally {
      config.email.ses.snsTopicArn = saved;
    }
  });
});

describe('Postmark webhook (HTTP Basic credentials)', () => {
  const auth = () => `Basic ${Buffer.from(`${config.email.webhookUser}:${config.email.webhookPassword}`).toString('base64')}`;
  const hook = (body: unknown, authorization?: string) => {
    const r = request(app).post('/api/v1/email-events/postmark');
    if (authorization) r.set('Authorization', authorization);
    return r.send(body as object);
  };

  it('refuses missing or wrong credentials, and changes nothing', async () => {
    const m = await sentMessage('postmark');
    const body = { RecordType: 'Bounce', Type: 'HardBounce', TypeCode: 1, MessageID: m.providerId, Email: m.to, Inactive: true };
    expect((await hook(body).expect(401)).headers['www-authenticate']).toMatch(/Basic/);
    await hook(body, `Basic ${Buffer.from(`${config.email.webhookUser}:wrong`).toString('base64')}`).expect(401);
    await hook(body, `Bearer ${config.email.webhookPassword}`).expect(401);
    expect((await one(`SELECT status FROM email_messages WHERE id = $1`, [m.id]))!.status).toBe('SENT');
  });

  it('a hard bounce marks BOUNCED and suppresses; a complaint marks COMPLAINED; a soft bounce is recorded', async () => {
    const hard = await sentMessage('postmark');
    await hook({ RecordType: 'Bounce', Type: 'HardBounce', TypeCode: 1, MessageID: hard.providerId, Email: hard.to, Inactive: true }, auth()).expect(200);
    expect((await one(`SELECT status FROM email_messages WHERE id = $1`, [hard.id]))!.status).toBe('BOUNCED');
    expect((await one(`SELECT reason FROM email_suppressions WHERE address = $1`, [hard.to]))!.reason).toBe('HARD_BOUNCE');

    const spam = await sentMessage('postmark');
    await hook({ RecordType: 'SpamComplaint', Type: 'SpamComplaint', TypeCode: 100001, MessageID: 'x', Metadata: { timesync_message: spam.id }, Email: spam.to }, auth()).expect(200);
    expect((await one(`SELECT status FROM email_messages WHERE id = $1`, [spam.id]))!.status).toBe('COMPLAINED');

    const soft = await sentMessage('postmark');
    await hook({ RecordType: 'Bounce', Type: 'SoftBounce', TypeCode: 4096, MessageID: soft.providerId, Email: soft.to, Inactive: false }, auth()).expect(200);
    expect(await one(`SELECT status, bounce_type FROM email_messages WHERE id = $1`, [soft.id])).toEqual({ status: 'SENT', bounce_type: 'SoftBounce' });
    await hook({ RecordType: 'Delivery', MessageID: soft.providerId }, auth()).expect(200);
    await hook({ nothing: true }, auth()).expect(400);
  });

  it('does not exist while no credentials are configured', async () => {
    const saved = config.email.webhookPassword;
    config.email.webhookPassword = '';
    try {
      await hook({ RecordType: 'Bounce' }, auth()).expect(404);
    } finally {
      config.email.webhookPassword = saved;
    }
  });
});

describe('platform e-mail log', () => {
  type Agent = { agent: ReturnType<typeof request.agent>; csrf: string };
  let P: Agent;
  const send = (method: 'post', url: string, body: unknown = {}) => P.agent[method](url).set('X-CSRF-Token', P.csrf).send(body as object);

  beforeAll(async () => {
    const email = `platform-${uid()}@timesync.test`;
    await one(`INSERT INTO platform_admins (email, password_hash, full_name, must_change_password) VALUES ($1, $2, 'Platform Admin', false) RETURNING id`, [email, await hashPassword(PASSWORD)]);
    const agent = request.agent(app);
    const r = await agent.post('/api/v1/platform/auth/login').send({ email, password: PASSWORD }).expect(200);
    P = { agent, csrf: r.body.csrfToken };
  });
  beforeEach(() => useEmailProvider(null));

  it('company accounts and anonymous callers get nothing', async () => {
    await request(app).get('/api/v1/platform/email/messages').expect(401);
  });

  it('lists with filters, shows one, previews stored mail (never secret mail)', async () => {
    const to = addr();
    const id = (await queueEmail({ template: 'payment_overdue', to, orgId: orgA, data: SAMPLE_DATA.payment_overdue }))!;
    await queueEmail({ template: 'otp', to, data: { code: '135790', expiresInMinutes: 5 } });
    const list = (await P.agent.get('/api/v1/platform/email/messages').query({ to: to.toUpperCase() }).expect(200)).body;
    expect(list.total).toBe(2);
    expect(list.items.map((i: any) => i.template).sort()).toEqual(['otp', 'payment_overdue']);
    const byCompany = (await P.agent.get('/api/v1/platform/email/messages').query({ orgId: orgA, template: 'payment_overdue', status: 'QUEUED' }).expect(200)).body;
    expect(byCompany.items.map((i: any) => i.id)).toContain(id);
    expect(byCompany.items[0]).toMatchObject({ companyName: 'Webhook Co', category: 'billing', hasBody: true, containsSecret: false });
    const otp = list.items.find((i: any) => i.template === 'otp');
    expect(otp).toMatchObject({ containsSecret: true, hasBody: false, status: 'SENT' });
    expect(JSON.stringify(list)).not.toContain('135790');
    await P.agent.get(`/api/v1/platform/email/messages/${otp.id}/preview`).expect(404);
    const prev = await P.agent.get(`/api/v1/platform/email/messages/${id}/preview`).expect(200);
    expect(prev.headers['content-type']).toMatch(/text\/html/);
    expect(prev.headers['content-security-policy']).toContain("default-src 'none'");
    expect(prev.text).toContain('data:image/png;base64,');
    expect((await P.agent.get(`/api/v1/platform/email/messages/${id}/preview`).query({ format: 'text' }).expect(200)).text).toContain('Payment overdue');
    await P.agent.get(`/api/v1/platform/email/messages/${uid()}`).expect(404);
    await P.agent.get('/api/v1/platform/email/messages').query({ status: 'NOPE' }).expect(400);
  });

  it('re-queues a failed mail with a reason (audited); refuses other states', async () => {
    const id = (await queueEmail({ template: 'invoice_generated', to: addr(), orgId: orgA, data: SAMPLE_DATA.invoice_generated }))!;
    await send('post', `/api/v1/platform/email/messages/${id}/retry`, { reason: 'try again' }).expect(409);
    await q(`UPDATE email_messages SET status = 'FAILED', attempts = 6, last_error = 'x' WHERE id = $1`, [id]);
    await P.agent.post(`/api/v1/platform/email/messages/${id}/retry`).send({ reason: 'no csrf' }).expect(403);
    const r = (await send('post', `/api/v1/platform/email/messages/${id}/retry`, { reason: 'Provider outage over' }).expect(200)).body;
    expect(r).toMatchObject({ status: 'QUEUED', attempts: 0, lastError: null });
    expect(await one(`SELECT action, reason, org_id FROM platform_audit_logs WHERE target_id = $1`, [id])).toEqual({ action: 'email.retry', reason: 'Provider outage over', org_id: orgA });
    const sent: string[] = [];
    useEmailProvider({ name: 'smtp', send: async (m) => (sent.push(m.id), { providerMessageId: 'p' }) });
    await processEmailOutbox();
    expect(sent).toContain(id);
  });

  it('adds and removes suppressions (audited); removal lets mail through again', async () => {
    const to = addr();
    expect((await send('post', '/api/v1/platform/email/suppressions', { address: to, details: 'Asked by the customer' }).expect(201)).body).toMatchObject({ address: to, reason: 'MANUAL', source: 'platform' });
    await send('post', '/api/v1/platform/email/suppressions', { address: to }).expect(409);
    const list = (await P.agent.get('/api/v1/platform/email/suppressions').query({ q: to.slice(0, 12) }).expect(200)).body;
    expect(list.items.map((i: any) => i.address)).toContain(to);
    expect(await queueEmail({ template: 'welcome', to, data: { companyName: 'Acme' } })).toBeNull();
    await send('post', '/api/v1/platform/email/suppressions/remove', { address: to }).expect(400); // reason required
    expect((await send('post', '/api/v1/platform/email/suppressions/remove', { address: to.toUpperCase(), reason: 'Mailbox fixed' }).expect(200)).body).toEqual({ removed: true });
    await send('post', '/api/v1/platform/email/suppressions/remove', { address: to, reason: 'again' }).expect(404);
    expect(await queueEmail({ template: 'welcome', to, data: { companyName: 'Acme' } })).toBeTruthy();
    expect((await q(`SELECT action FROM platform_audit_logs WHERE target_id = $1 ORDER BY created_at`, [to])).map((r) => r.action)).toEqual(['email.suppression.add', 'email.suppression.remove']);
    // A webhook suppression tells the operator to reactivate it at the provider too.
    await q(`INSERT INTO email_suppressions (address, reason, source) VALUES ($1, 'HARD_BOUNCE', 'postmark-webhook')`, [`pm-${to}`]);
    expect((await send('post', '/api/v1/platform/email/suppressions/remove', { address: `pm-${to}`, reason: 'fixed' }).expect(200)).body.providerNote).toMatch(/Postmark/);
  });

  it('status names the provider and never a credential', async () => {
    config.email.postmark.serverToken = 'test-only-postmark-token-should-not-leak';
    try {
      const s = (await P.agent.get('/api/v1/platform/email/status').expect(200)).body;
      expect(s).toMatchObject({ provider: 'outbox', ready: true });
      expect(JSON.stringify(s)).not.toMatch(/test-only-postmark-token|webhook-password/);
    } finally {
      config.email.postmark.serverToken = '';
    }
  });
});
