/**
 * Account e-mails that carry no secret: the password-changed confirmation and security notices. Sent through the
 * shared queue (lib/email, mail agent) with category 'auth'. Failures are logged without the address and never fail
 * the request that caused them (the change itself already happened).
 */
import { config } from '../../config.js';
import { queueEmail } from '../../lib/email/index.js';
import { logger } from '../../lib/logger.js';

export type NoticeKind =
  | 'EMAIL_CHANGED'
  | 'PHONE_CHANGED'
  | 'PHONE_REMOVED'
  | 'SIGNUP_ATTEMPT_EXISTING'
  | 'EMAIL_CHANGE_ATTEMPT_EXISTING'
  | 'DELETION_REQUESTED'
  | 'OWNER_DELETION_REQUESTED';

/** What was "sent" while tests run (no secrets in these messages). */
export const accountMailTestOutbox: Array<{ template: string; to: string; data: Record<string, unknown> }> = [];

async function send(template: 'password_changed' | 'account_security_notice', to: string, data: Record<string, unknown>, orgId?: string | null) {
  if (config.isTest) accountMailTestOutbox.push({ template, to, data });
  try {
    await queueEmail({ template, to, data, orgId: orgId ?? null, category: 'auth' });
  } catch (err) {
    logger.error({ err: (err as Error).message, template }, 'account e-mail could not be queued');
  }
}

export function sendPasswordChanged(u: { email: string; full_name?: string | null; org_id?: string | null }, how: 'RESET_LINK' | 'RESET_CODE' | 'CHANGED') {
  const when = new Date().toUTCString();
  const text = `Hello ${u.full_name ?? ''},\n\nThe password of your iamin365 account was ${how === 'CHANGED' ? 'changed' : 'reset'} on ${when}. Every device signed in to it has been signed out.\n\nIf this was not you, reset your password now with "Forgot password" and tell your company's administrator.\n`;
  // changedAt / recipientName: the template's fields (API-CONTRACT-MAIL.md); subject and text are the plain fallback.
  return send('password_changed', u.email, { subject: 'Your iamin365 password was changed', text, fullName: u.full_name ?? null, recipientName: u.full_name || null, when, changedAt: new Date().toISOString(), how }, u.org_id);
}

const NOTICE_TEXT: Record<NoticeKind, (d: Record<string, any>) => { subject: string; body: string }> = {
  EMAIL_CHANGED: (d) => ({ subject: 'The e-mail address of your iamin365 account was changed', body: `The sign-in e-mail of your iamin365 account was changed to ${d.newEmail}. This address no longer signs in.` }),
  PHONE_CHANGED: (d) => ({ subject: 'The mobile number of your iamin365 account was changed', body: `The verified mobile number of your iamin365 account is now the one ending in ${d.phoneLast4}.` }),
  PHONE_REMOVED: () => ({ subject: 'The mobile number was removed from your iamin365 account', body: 'Your iamin365 account no longer has a verified mobile number; password reset by text message is off.' }),
  SIGNUP_ATTEMPT_EXISTING: () => ({ subject: 'Someone tried to register a company with your e-mail', body: 'Someone tried to register a new company on iamin365 with this e-mail address, which already has an account. No code was sent. To sign in, use your existing account (or "Forgot password").' }),
  EMAIL_CHANGE_ATTEMPT_EXISTING: () => ({ subject: 'Someone tried to move a iamin365 account to your e-mail', body: 'A iamin365 user asked to change their sign-in e-mail to this address, which already has an account. Nothing was changed.' }),
  OWNER_DELETION_REQUESTED: (d) => ({ subject: `Owner account deletion request: ${d.company}`, body: `${d.requesterName} (${d.requesterEmail}), an owner of ${d.company}, asked for their iamin365 account to be deleted. Owners cannot decide their own request: iamin365 support handles it.` }),
  DELETION_REQUESTED: (d) => ({ subject: 'Account deletion request on iamin365', body: `${d.requesterName} (${d.requesterEmail}) asked for their iamin365 account to be deleted. Review it in the dashboard (Settings › Account requests). Attendance and payroll records are kept as the law requires.` }),
};

export function sendSecurityNotice(to: string, kind: NoticeKind, data: Record<string, unknown> = {}, orgId?: string | null) {
  const { subject, body } = NOTICE_TEXT[kind](data);
  const hello = data.fullName ? `Hello ${data.fullName},\n\n` : 'Hello,\n\n';
  const text = `${hello}${body}\n\nIf you did not expect this, contact your company's administrator.\n`;
  // event / occurredAt: the template's required fields (a plain sentence of at most 200 characters, and when it happened).
  return send('account_security_notice', to, { subject, text, kind, ...data, event: body.length <= 200 ? body : subject, occurredAt: new Date().toISOString(), recipientName: (data.fullName as string | undefined) || null }, orgId);
}
