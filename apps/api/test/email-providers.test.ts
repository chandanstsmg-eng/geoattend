/**
 * E-mail providers and their configuration, against local fake HTTP servers (no real mail, no credentials):
 * SigV4 against AWS's published example, the SES API v2 request (raw MIME with the logo and PDF, tags, signed),
 * Postmark's request, error classification, and the production configuration rules.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config, productionConfigErrors } from '../src/config.js';
import { signV4 } from '../src/lib/email/providers/sigv4.js';
import { classifySes, sesProvider } from '../src/lib/email/providers/ses.js';
import { classifyPostmark, postmarkProvider } from '../src/lib/email/providers/postmark.js';
import { classifySmtpError } from '../src/lib/email/providers/smtp.js';
import type { OutgoingEmail } from '../src/lib/email/providers/index.js';
import { inlineParts, renderContext, renderEmail } from '../src/lib/email/index.js';
import { SAMPLE_DATA } from '../src/lib/email/templates/samples.js';

let server: http.Server;
let base: string;
const seen: Array<{ url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
let reply: { status: number; body: unknown; headers?: Record<string, string> } = { status: 200, body: {} };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ url: req.url!, headers: req.headers, body });
      res.writeHead(reply.status, { 'content-type': 'application/json', ...(reply.headers ?? {}) });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

function mail(): OutgoingEmail {
  const r = renderEmail('invoice_generated', SAMPLE_DATA.invoice_generated, renderContext('send'));
  return {
    id: '6f1c0f4e-6a59-4c3c-9a43-0e1f6b1b2a10', template: 'invoice_generated', category: 'billing', from: 'TimeSync Billing <billing@mail.timesync.test>', to: 'owner@acme.test', replyTo: 'support@timesync.test',
    subject: r.subject, html: r.html, text: r.text,
    attachments: [...inlineParts(r.html), { filename: 'TS-2026-27-000123.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1.7 sample') }],
  };
}

describe('SigV4', () => {
  it('matches AWS’s published example signature (IAM ListUsers, 2015-08-30)', () => {
    const h = signV4({
      method: 'GET', url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08', headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' }, body: '',
      region: 'us-east-1', service: 'iam', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', now: new Date('2015-08-30T12:36:00Z'),
    });
    expect(h.Authorization).toBe('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7');
  });
});

describe('Amazon SES provider', () => {
  it('sends one signed SendEmail with raw MIME (logo inline, PDF attached), the configuration set and id tags only', async () => {
    Object.assign(config.email.ses, { apiUrl: base, accessKeyId: 'AKIDTEST', secretAccessKey: 'test-only-secret', configurationSet: 'timesync-transactional', region: 'ap-south-1' });
    reply = { status: 200, body: { MessageId: '0109019a-ses-id' } };
    seen.length = 0;
    const m = mail();
    expect(await sesProvider.send(m)).toEqual({ providerMessageId: '0109019a-ses-id' });
    const req = seen[0]!;
    expect(req.url).toBe('/v2/email/outbound-emails');
    expect(req.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDTEST\/\d{8}\/ap-south-1\/ses\/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=[0-9a-f]{64}$/);
    const body = JSON.parse(req.body);
    expect(body).toMatchObject({ FromEmailAddress: m.from, Destination: { ToAddresses: ['owner@acme.test'] }, ReplyToAddresses: ['support@timesync.test'], ConfigurationSetName: 'timesync-transactional' });
    expect(body.EmailTags).toEqual([{ Name: 'timesync_message', Value: m.id }, { Name: 'template', Value: 'invoice_generated' }]);
    const mime = Buffer.from(body.Content.Raw.Data, 'base64').toString('utf8');
    expect(mime).toMatch(/^Content-Type: multipart\/mixed/m);
    expect(mime).toContain('Content-ID: <timesync-logo>');
    expect(mime).toMatch(/filename=TS-2026-27-000123\.pdf/);
    expect(mime.toLowerCase()).toContain('x-timesync-message: 6f1c0f4e-6a59-4c3c-9a43-0e1f6b1b2a10');
    expect(req.body).not.toContain('test-only-secret');
  });

  it('classifies SES errors: rejected content is permanent, throttling and account problems are temporary', async () => {
    reply = { status: 400, body: { message: 'Email address is not verified: owner@acme.test' }, headers: { 'x-amzn-errortype': 'MessageRejected:http://internal.amazon.com/' } };
    const e = await sesProvider.send(mail()).catch((x) => x);
    expect(e).toMatchObject({ permanent: true });
    expect(e.message).toMatch(/SES HTTP 400 MessageRejected/);
    expect(e.message).not.toContain('owner@acme.test');
    expect(classifySes(429, 'TooManyRequestsException', '').permanent).toBe(false);
    expect(classifySes(400, 'SendingPausedException', '').permanent).toBe(false);
    expect(classifySes(400, 'MailFromDomainNotVerifiedException', '').permanent).toBe(false);
    expect(classifySes(503, '', '').permanent).toBe(false);
    expect(classifySes(403, 'SignatureDoesNotMatch', '').permanent).toBe(false);
    expect(classifySes(400, 'BadRequestException', '').permanent).toBe(true);
  });
});

describe('Postmark provider', () => {
  it('sends with the server token, tracking off, our id in metadata, base64 attachments', async () => {
    Object.assign(config.email.postmark, { apiUrl: base, serverToken: 'test-only-token' });
    reply = { status: 200, body: { ErrorCode: 0, Message: 'OK', MessageID: 'pm-123' } };
    seen.length = 0;
    expect(await postmarkProvider.send(mail())).toEqual({ providerMessageId: 'pm-123' });
    const req = seen[0]!;
    expect(req.url).toBe('/email');
    expect(req.headers['x-postmark-server-token']).toBe('test-only-token');
    const b = JSON.parse(req.body);
    expect(b).toMatchObject({ TrackOpens: false, TrackLinks: 'None', Tag: 'invoice_generated', Metadata: { timesync_message: '6f1c0f4e-6a59-4c3c-9a43-0e1f6b1b2a10' }, MessageStream: 'outbound' });
    expect(b.Attachments.map((a: any) => [a.Name, a.ContentID ?? null])).toEqual([['timesync-logo.png', 'cid:timesync-logo'], ['TS-2026-27-000123.pdf', null]]);
    expect(Buffer.from(b.Attachments[1].Content, 'base64').toString()).toBe('%PDF-1.7 sample');
  });

  it('classifies Postmark errors', () => {
    expect(classifyPostmark(422, { ErrorCode: 406, Message: 'You tried to send to recipient(s) that have been marked as inactive. a@b.test' })).toMatchObject({ permanent: true, suppress: 'PROVIDER_INACTIVE' });
    expect(classifyPostmark(422, { ErrorCode: 406, Message: 'inactive a@b.test' }).message).not.toContain('a@b.test');
    expect(classifyPostmark(422, { ErrorCode: 300 }).permanent).toBe(true);
    expect(classifyPostmark(422, { ErrorCode: 412 }).permanent).toBe(false);
    expect(classifyPostmark(401, { ErrorCode: 10 }).permanent).toBe(false);
    expect(classifyPostmark(429, {}).permanent).toBe(false);
    expect(classifyPostmark(500, {}).permanent).toBe(false);
  });
});

describe('SMTP errors', () => {
  it('5xx is permanent (550 suppresses), 4xx and connection problems are temporary; addresses are redacted', () => {
    expect(classifySmtpError({ responseCode: 550, message: '550 5.1.1 <x@y.test>: user unknown' })).toMatchObject({ permanent: true, suppress: 'HARD_BOUNCE' });
    expect(classifySmtpError({ responseCode: 550, message: '550 <x@y.test>' }).message).not.toContain('x@y.test');
    expect(classifySmtpError({ responseCode: 554, message: 'policy' })).toMatchObject({ permanent: true, suppress: null });
    expect(classifySmtpError({ responseCode: 421, message: 'busy' }).permanent).toBe(false);
    expect(classifySmtpError({ code: 'ECONNECTION', message: 'refused' }).permanent).toBe(false);
    expect(classifySmtpError({ code: 'EAUTH', message: 'Invalid login' }).permanent).toBe(false);
    expect(classifySmtpError({ code: 'EENVELOPE', message: 'No recipients' }).permanent).toBe(true);
    expect(classifySmtpError({ message: 'smtps://user:secret-pass@smtp.test failed' }).message).not.toContain('secret-pass');
  });
});

describe('production configuration', () => {
  const errs = (env: Record<string, string>) => productionConfigErrors(env).filter((e) => /EMAIL|SMTP|POSTMARK|SES_|AWS_|WEBHOOK/.test(e));
  const ses = { EMAIL_PROVIDER: 'ses', EMAIL_FROM: 'TimeSync <no-reply@mail.timesync.in>', EMAIL_FROM_BILLING: 'TimeSync Billing <billing@mail.timesync.in>', AWS_ACCESS_KEY_ID: 'AKIA0000000000000000', AWS_SECRET_ACCESS_KEY: 'k'.repeat(40), SES_CONFIGURATION_SET: 'timesync-transactional', EMAIL_WEBHOOK_SNS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:123456789012:timesync-ses-events' };

  it('production refuses to start without a provider that sends (sign-up codes, resets and billing mail need one)', () => {
    expect(errs({}).join()).toMatch(/EMAIL_PROVIDER is required in production/);
    // An explicit "none" is a deliberate mail-off and is allowed; an unknown name is not.
    expect(errs({ EMAIL_PROVIDER: 'none' })).toEqual([]);
    expect(errs({ EMAIL_PROVIDER: 'gmail' }).join()).toMatch(/must be ses, smtp, postmark or none/);
    expect(errs({ EMAIL_PROVIDER: 'outbox' }).join()).toMatch(/outbox never sends/);
    // Older deployments: SMTP_URL alone still selects smtp.
    expect(errs({ SMTP_URL: 'smtps://u:p@smtp.timesync.in:465' })).toEqual([]);
  });
  it('a complete SES setup passes', () => expect(errs(ses)).toEqual([]));
  it('SES needs keys, the configuration set and the SNS topic; never the test API address', () => {
    expect(errs({ ...ses, AWS_SECRET_ACCESS_KEY: '' }).join()).toMatch(/AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY/);
    expect(errs({ ...ses, EMAIL_WEBHOOK_SNS_TOPIC_ARN: 'topic' }).join()).toMatch(/EMAIL_WEBHOOK_SNS_TOPIC_ARN/);
    expect(errs({ ...ses, SES_CONFIGURATION_SET: '' }).join()).toMatch(/SES_CONFIGURATION_SET/);
    expect(errs({ ...ses, SES_API_URL: 'http://localhost' }).join()).toMatch(/tests only/);
  });
  it('outbox and unknown providers are refused; smtp needs SMTP_URL', () => {
    expect(errs({ EMAIL_PROVIDER: 'outbox' }).join()).toMatch(/outbox never sends/);
    expect(errs({ EMAIL_PROVIDER: 'sendmail' }).join()).toMatch(/must be ses, smtp, postmark or none/);
    expect(errs({ EMAIL_PROVIDER: 'smtp', EMAIL_FROM: 'TimeSync <no-reply@timesync.in>' }).join()).toMatch(/SMTP_URL is required/);
  });
  it('postmark needs its token and webhook credentials of 24+ URL-safe characters', () => {
    const pm = { EMAIL_PROVIDER: 'postmark', EMAIL_FROM: 'TimeSync <no-reply@timesync.in>', POSTMARK_SERVER_TOKEN: 'b1f0c1d2-0000-4000-8000-123456789abc', EMAIL_WEBHOOK_USER: 'postmark', EMAIL_WEBHOOK_PASSWORD: 'a'.repeat(32) };
    expect(errs(pm)).toEqual([]);
    expect(errs({ ...pm, POSTMARK_SERVER_TOKEN: 'POSTMARK_API_TEST' }).join()).toMatch(/test token/);
    expect(errs({ ...pm, EMAIL_WEBHOOK_PASSWORD: 'short' }).join()).toMatch(/at least 24/);
    expect(errs({ ...pm, EMAIL_WEBHOOK_PASSWORD: `${'a'.repeat(30)}@:/` }).join()).toMatch(/letters, digits/);
    expect(errs({ ...pm, EMAIL_WEBHOOK_USER: '' }).join()).toMatch(/EMAIL_WEBHOOK_USER and EMAIL_WEBHOOK_PASSWORD are required/);
  });
  it('sender addresses must be real addresses on the sending domain', () => {
    expect(errs({ ...ses, EMAIL_FROM: 'TimeSync <no-reply@example.com>' }).join()).toMatch(/EMAIL_FROM must be a real address/);
    expect(errs({ ...ses, EMAIL_FROM_BILLING: 'billing' }).join()).toMatch(/EMAIL_FROM_BILLING must be a real address/);
    expect(errs({ ...ses, EMAIL_LOGO_URL: 'http://cdn.timesync.in/logo.png' }).join()).toMatch(/EMAIL_LOGO_URL/);
  });
});
