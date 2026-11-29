/**
 * Mail templates (lib/email/templates): every template renders HTML and text, escapes every value, refuses unsafe
 * links and bad money, and secret templates keep the code out of the subject.
 */
import { describe, expect, it } from 'vitest';
import { EmailDataError, renderEmail, TEMPLATE_NAMES, type EmailTemplate } from '../src/lib/email/index.js';
import { rupees } from '../src/lib/email/templates/index.js';
import { SAMPLE_DATA } from '../src/lib/email/templates/samples.js';

const ctx = { logoSrc: 'cid:timesync-logo', supportEmail: 'support@timesync.test', supportPhone: '+91 80 0000 0000', production: true };

describe('templates', () => {
  it('has exactly the 17 names fixed in DESIGN.md', () => {
    expect([...TEMPLATE_NAMES].sort()).toEqual(
      ['welcome', 'otp', 'password_reset', 'password_changed', 'subscription_activated', 'subscription_renewed', 'invoice_generated', 'payment_reminder',
        'payment_successful', 'payment_failed', 'payment_overdue', 'subscription_expiring', 'subscription_suspended', 'subscription_reactivated',
        'refund_processed', 'email_change_verify', 'account_security_notice'].sort(),
    );
  });

  it.each(TEMPLATE_NAMES)('%s renders HTML (table layout, logo, footer with support) and plain text', (t) => {
    const r = renderEmail(t, SAMPLE_DATA[t], ctx);
    expect(r.subject.length).toBeGreaterThan(5);
    expect(r.html).toMatch(/^<!DOCTYPE html>/);
    expect(r.html).toContain('role="presentation"');
    expect(r.html).toContain('src="cid:timesync-logo"');
    expect(r.html).toContain('prefers-color-scheme: dark');
    expect(r.html).toContain('mailto:support@timesync.test');
    expect(r.html).not.toMatch(/<script|javascript:/i);
    expect(r.text).toContain('support@timesync.test');
    expect(r.text).not.toMatch(/<[a-z]/i);
  });

  it('OTP shows the code, its expiry and the warning, and never puts the code in the subject', () => {
    const r = renderEmail('otp', { code: '482913', expiresInMinutes: 5, purpose: 'LOGIN' }, ctx);
    expect(r.html).toContain('482913');
    expect(r.text).toContain('482913');
    expect(r.text).toContain('5 minutes');
    expect(r.text).toContain('We will never ask for this code');
    expect(r.subject).not.toContain('482913');
    expect(() => renderEmail('otp', { code: '12ab', expiresInMinutes: 5 }, ctx)).toThrow(EmailDataError);
  });

  it('password reset keeps the link out of the subject and needs https in production', () => {
    const r = renderEmail('password_reset', { resetUrl: 'https://app.timesync.test/reset-password#token=SECRET', expiresInMinutes: 60 }, ctx);
    expect(r.html).toContain('https://app.timesync.test/reset-password#token=SECRET');
    expect(r.subject).not.toContain('SECRET');
    expect(() => renderEmail('password_reset', { resetUrl: 'http://app.timesync.test/x', expiresInMinutes: 60 }, ctx)).toThrow(/https/);
    expect(() => renderEmail('password_reset', { resetUrl: 'http://localhost:3400/x', expiresInMinutes: 60 }, { ...ctx, production: false })).not.toThrow();
    for (const bad of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'https://user:pw@evil.test/', 'not a link']) {
      expect(() => renderEmail('password_reset', { resetUrl: bad, expiresInMinutes: 60 }, ctx), bad).toThrow(EmailDataError);
    }
  });

  it('billing mail shows company, plan, invoice number, amount due, due date, already paid, outstanding, pay link and support', () => {
    const r = renderEmail('invoice_generated', SAMPLE_DATA.invoice_generated, ctx);
    for (const s of ['Acme Field Services Pvt Ltd', 'Business Annual (monthly instalments)', 'TS/2026-27/000123', '₹2,360.00', '₹0.00', '15 Dec 2026', 'https://pay.timesync.test/i/abc', 'support@timesync.test']) {
      expect(r.html, s).toContain(s);
      expect(r.text, s).toContain(s);
    }
    const partly = renderEmail('payment_reminder', { ...SAMPLE_DATA.payment_reminder, totalPaise: 14741290, paidPaise: 4741290 }, ctx);
    expect(partly.text).toContain('₹1,47,412.90');
    expect(partly.text).toContain('₹47,412.90');
    expect(partly.text).toMatch(/Outstanding:\s+₹1,00,000\.00/);
  });

  it('money is integer paise, never negative or fractional', () => {
    expect(rupees(14741290)).toBe('₹1,47,412.90');
    expect(rupees(5)).toBe('₹0.05');
    expect(rupees(100)).toBe('₹1.00');
    expect(() => renderEmail('invoice_generated', { ...SAMPLE_DATA.invoice_generated, totalPaise: 12.5 }, ctx)).toThrow(/totalPaise/);
    expect(() => renderEmail('invoice_generated', { ...SAMPLE_DATA.invoice_generated, totalPaise: -1 }, ctx)).toThrow(/totalPaise/);
    expect(() => renderEmail('invoice_generated', { ...SAMPLE_DATA.invoice_generated, totalPaise: '100' }, ctx)).toThrow(/totalPaise/);
  });

  it('a missing required field names the field, never a value', () => {
    const { code: _c, ...noCode } = { code: '123456', expiresInMinutes: 5 };
    expect(() => renderEmail('otp', noCode, ctx)).toThrow('otp: code is required');
    try {
      renderEmail('password_reset', { resetUrl: 'ftp://x.test/SECRET-TOKEN', expiresInMinutes: 5 }, ctx);
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('SECRET-TOKEN');
    }
  });
});

describe('HTML injection', () => {
  const evil = `<script>alert(1)</script><img src=x onerror=alert(2)>"'&`;
  const escaped = '&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(2)&gt;&quot;&#39;&amp;';

  it.each(TEMPLATE_NAMES)('%s escapes every text value', (t) => {
    const data: Record<string, unknown> = { ...SAMPLE_DATA[t] };
    for (const [k, v] of Object.entries(data)) if (typeof v === 'string' && !/Url$|At$|On$|Date$|^code$|Email$|^period|^purpose$/.test(k)) data[k] = `${v}${evil}`;
    data.recipientName = `Ravi${evil}`;
    const r = renderEmail(t as EmailTemplate, data, ctx);
    expect(r.html).not.toContain('<script>');
    expect(r.html).not.toMatch(/<img src=x/);
    expect(r.html).not.toContain('onerror=alert(2)>');
    expect(r.html).toContain(escaped);
  });

  it('a link cannot break out of its attribute', () => {
    const r = renderEmail('password_reset', { resetUrl: 'https://app.timesync.test/r?a="><script>x</script>', expiresInMinutes: 60 }, ctx);
    expect(r.html).not.toContain('"><script>');
    expect(r.html).not.toContain('<script>');
  });

  it('a subject cannot carry header-breaking new lines', () => {
    const r = renderEmail('welcome', { companyName: 'Acme\r\nBcc: victim@evil.test' }, ctx);
    expect(r.subject).not.toMatch(/[\r\n]/);
  });

  it('the support address from data must be an address', () => {
    expect(() => renderEmail('welcome', { companyName: 'Acme', supportEmail: '"><script>@x' }, ctx)).toThrow(EmailDataError);
  });
});
