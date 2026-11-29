/**
 * Building blocks of every TimeSync mail: escaping, checked values (money, dates, links) and a table layout with
 * inline CSS that renders the same in Gmail, Outlook (desktop: Word engine), Apple Mail and phones.
 *
 * Every value that comes from data goes through `esc` (HTML) or is used as plain text; the only HTML strings are the
 * fixed ones written here. Each block yields its HTML and its plain-text form together, so the two parts never differ.
 *
 * Dark mode: every surface has an explicit background (attribute and style), the header is navy with a white logo,
 * and clients that honour prefers-color-scheme (Apple Mail, iOS, Outlook.com) get a matching dark palette. Clients
 * that force-invert (Gmail apps, Outlook desktop) invert all surfaces consistently; images are never inverted.
 */
import { DateTime } from 'luxon';

export class EmailDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmailDataError';
  }
}

export const esc = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** One line of plain text: control characters (header injection, odd breaks) become spaces. */
export const oneLine = (v: unknown, max = 300) =>
  String(v ?? '')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export interface RenderContext {
  /** <img src> of the logo: "cid:…" for real mail, a data: URI for previews, or EMAIL_LOGO_URL. */
  logoSrc: string;
  supportEmail?: string;
  supportPhone?: string;
  /** Plain http:// links are accepted only outside production. */
  production: boolean;
}

// ── Checked values ──

export class Data {
  constructor(
    private readonly d: Record<string, unknown>,
    private readonly template: string,
    private readonly ctx: RenderContext,
  ) {}

  private fail(field: string, why: string): never {
    // The field name only: never the value (it may be a code or a link).
    throw new EmailDataError(`${this.template}: ${field} ${why}`);
  }
  has(field: string) {
    const v = this.d[field];
    return v !== undefined && v !== null && v !== '';
  }
  text(field: string, max = 200): string {
    if (!this.has(field)) this.fail(field, 'is required');
    const v = this.d[field];
    if (typeof v !== 'string' && typeof v !== 'number') this.fail(field, 'must be text');
    const s = oneLine(v, max);
    if (!s) this.fail(field, 'is required');
    return s;
  }
  optText(field: string, max = 200): string | null {
    return this.has(field) ? this.text(field, max) : null;
  }
  int(field: string): number {
    const v = this.d[field];
    if (typeof v !== 'number' || !Number.isSafeInteger(v)) this.fail(field, 'must be a whole number');
    return v;
  }
  optInt(field: string): number | null {
    return this.has(field) ? this.int(field) : null;
  }
  /** Money: integer paise, never negative. */
  paise(field: string): number {
    const v = this.int(field);
    if (v < 0) this.fail(field, 'must not be negative');
    return v;
  }
  optPaise(field: string): number | null {
    return this.has(field) ? this.paise(field) : null;
  }
  /** A calendar date (YYYY-MM-DD, shown as is) or a timestamp (shown in India time). */
  date(field: string, withTime = false): string {
    const v = this.d[field];
    let dt: DateTime;
    if (v instanceof Date) dt = DateTime.fromJSDate(v);
    else if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) dt = DateTime.fromISO(v, { zone: 'Asia/Kolkata' });
    else if (typeof v === 'string') dt = DateTime.fromISO(v);
    else this.fail(field, 'must be a date');
    if (!dt.isValid) this.fail(field, 'must be a date');
    const ist = dt.setZone('Asia/Kolkata');
    return withTime ? `${ist.toFormat('d LLL yyyy, h:mm a')} IST` : ist.toFormat('d LLL yyyy');
  }
  optDate(field: string, withTime = false): string | null {
    return this.has(field) ? this.date(field, withTime) : null;
  }
  /** A link: https:// (http:// outside production only), no user:password part. */
  url(field: string): string {
    const raw = this.text(field, 2000);
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      this.fail(field, 'must be a link');
    }
    const ok = u.protocol === 'https:' || (u.protocol === 'http:' && !this.ctx.production);
    if (!ok || u.username || u.password) this.fail(field, 'must be an https:// link');
    return u.toString();
  }
  optUrl(field: string): string | null {
    return this.has(field) ? this.url(field) : null;
  }
  email(field: string): string {
    const v = this.text(field, 320);
    if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(v)) this.fail(field, 'must be an e-mail address');
    return v;
  }
  code(field: string): string {
    const v = this.text(field, 12);
    if (!/^\d{4,8}$/.test(v)) this.fail(field, 'must be 4–8 digits');
    return v;
  }
}

const INR = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** ₹1,47,412.90 from 14741290 paise (integer arithmetic for the rupees, so no rounding drift). */
export const rupees = (paise: number) => {
  const r = Math.trunc(paise / 100);
  const p = Math.abs(paise % 100);
  return INR.format(r).replace(/\.00$/, `.${String(p).padStart(2, '0')}`);
};

// ── Blocks ──

export interface Block {
  html: string;
  text: string;
}

const C = {
  navy: '#083E5A',
  deep: '#04212F',
  orange: '#BA5700',
  ink: '#1B2733',
  muted: '#5B6B7A',
  line: '#DDE3EA',
  canvas: '#F4F7FA',
  white: '#FFFFFF',
  soft: '#EEF3F7',
  warnBg: '#FFF4E5',
  warnLine: '#F0C48A',
};
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export const greeting = (name: string | null): Block => {
  const t = name ? `Hello ${name},` : 'Hello,';
  return { html: `<p class="ts-text" style="margin:0 0 16px;font:16px/24px ${FONT};color:${C.ink};">${esc(t)}</p>`, text: t };
};

export const para = (t: string): Block => ({ html: `<p class="ts-text" style="margin:0 0 16px;font:16px/24px ${FONT};color:${C.ink};">${esc(t)}</p>`, text: t });

/** A paragraph with one part in bold (all parts escaped). */
export const paraBold = (before: string, bold: string, after = ''): Block => ({
  html: `<p class="ts-text" style="margin:0 0 16px;font:16px/24px ${FONT};color:${C.ink};">${esc(before)}<strong>${esc(bold)}</strong>${esc(after)}</p>`,
  text: `${before}${bold}${after}`,
});

export const small = (t: string): Block => ({ html: `<p class="ts-muted" style="margin:0 0 12px;font:13px/20px ${FONT};color:${C.muted};">${esc(t)}</p>`, text: t });

export const button = (label: string, href: string): Block => ({
  html: `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;"><tr>
<td bgcolor="${C.orange}" style="border-radius:6px;background:${C.orange};mso-padding-alt:12px 24px;">
<a href="${esc(href)}" target="_blank" rel="noopener" style="display:inline-block;padding:12px 24px;font:bold 16px/20px ${FONT};color:#FFFFFF;text-decoration:none;border-radius:6px;">${esc(label)}</a>
</td></tr></table>
<p class="ts-muted" style="margin:0 0 16px;font:12px/18px ${FONT};color:${C.muted};">If the button does not work, copy this link into your browser:<br><a href="${esc(href)}" style="color:${C.navy};word-break:break-all;">${esc(href)}</a></p>`,
  text: `${label}: ${href}`,
});

export interface Fact {
  label: string;
  value: string;
  strong?: boolean;
}

/** Label / value rows (invoice summary, sign-in details). */
export const facts = (rows: Fact[]): Block => {
  const html = rows
    .map(
      (r, i) =>
        `<tr><td class="ts-muted" style="padding:10px 12px;${i ? `border-top:1px solid ${C.line};` : ''}font:14px/20px ${FONT};color:${C.muted};">${esc(r.label)}</td>` +
        `<td class="ts-text" align="right" style="padding:10px 12px;${i ? `border-top:1px solid ${C.line};` : ''}font:${r.strong ? 'bold ' : ''}14px/20px ${FONT};color:${C.ink};text-align:right;">${esc(r.value)}</td></tr>`,
    )
    .join('\n');
  const width = Math.max(...rows.map((r) => r.label.length));
  return {
    html: `<table role="presentation" class="ts-box" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.soft}" style="margin:0 0 20px;background:${C.soft};border:1px solid ${C.line};border-radius:6px;border-collapse:separate;">\n${html}\n</table>`,
    text: rows.map((r) => `${(r.label + ':').padEnd(width + 2)}${r.value}`).join('\n'),
  };
};

/** The one-time code, large and easy to copy. */
export const codeBox = (code: string): Block => ({
  html: `<table role="presentation" class="ts-box" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.soft}" style="margin:0 0 20px;background:${C.soft};border:1px solid ${C.line};border-radius:6px;"><tr>
<td align="center" class="ts-text" style="padding:20px 12px;font:bold 34px/40px 'Courier New',Courier,monospace;letter-spacing:8px;color:${C.navy};">${esc(code)}</td></tr></table>`,
  text: `    ${code}`,
});

/** A highlighted warning (overdue, suspended, "never share this code"). */
export const notice = (t: string): Block => ({
  html: `<table role="presentation" class="ts-warnbox" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.warnBg}" style="margin:0 0 20px;background:${C.warnBg};border:1px solid ${C.warnLine};border-radius:6px;"><tr>
<td class="ts-warn" style="padding:12px 14px;font:14px/21px ${FONT};color:#5A3300;">${esc(t)}</td></tr></table>`,
  text: `! ${t}`,
});

export interface Layout {
  subject: string;
  /** Hidden preview line shown by inboxes after the subject. */
  preheader: string;
  heading: string;
  blocks: Block[];
  /** The reason this mail was sent, shown in the footer. */
  footerReason: string;
}

export function layout(l: Layout, ctx: RenderContext): { html: string; text: string } {
  const support: Block[] = [];
  if (ctx.supportEmail || ctx.supportPhone) {
    const parts = [ctx.supportEmail, ctx.supportPhone].filter(Boolean) as string[];
    const html = [
      ctx.supportEmail ? `<a href="mailto:${esc(ctx.supportEmail)}" style="color:${C.navy};">${esc(ctx.supportEmail)}</a>` : '',
      ctx.supportPhone ? esc(ctx.supportPhone) : '',
    ]
      .filter(Boolean)
      .join(' · ');
    support.push({ html: `Questions? Contact TimeSync support: ${html}`, text: `Questions? Contact TimeSync support: ${parts.join(' · ')}` });
  }
  const html = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${esc(l.subject)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
<style>
  body { margin:0; padding:0; width:100% !important; -webkit-text-size-adjust:100%; }
  table { border-collapse:collapse; }
  img { border:0; outline:none; text-decoration:none; }
  a { color:${C.navy}; }
  @media only screen and (max-width:620px) {
    .ts-container { width:100% !important; }
    .ts-pad { padding-left:20px !important; padding-right:20px !important; }
  }
  @media (prefers-color-scheme: dark) {
    .ts-canvas { background:#0B1620 !important; }
    .ts-card { background:#13212D !important; }
    .ts-box { background:#1A2C3B !important; border-color:#2A4053 !important; }
    .ts-text { color:#E6EDF3 !important; }
    .ts-muted { color:#A9B7C4 !important; }
    .ts-warnbox { background:#3A2A12 !important; border-color:#7A5A2A !important; }
    .ts-warn { color:#FFD9A8 !important; }
    a { color:#8CC8EA !important; }
  }
</style>
</head>
<body class="ts-canvas" style="margin:0;padding:0;background:${C.canvas};">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${C.canvas};">${esc(l.preheader)}&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" class="ts-canvas" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.canvas}" style="background:${C.canvas};">
<tr><td align="center" style="padding:24px 8px;">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" class="ts-container" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;">
<tr><td bgcolor="${C.navy}" style="background:${C.navy};padding:18px 32px;border-radius:8px 8px 0 0;" class="ts-pad">
<img src="${esc(ctx.logoSrc)}" width="160" height="40" alt="TimeSync" style="display:block;width:160px;height:40px;color:#FFFFFF;font:bold 20px ${FONT};">
</td></tr>
<tr><td class="ts-card ts-pad" bgcolor="${C.white}" style="background:${C.white};padding:32px;border-radius:0 0 8px 8px;">
<h1 class="ts-text" style="margin:0 0 20px;font:bold 22px/30px ${FONT};color:${C.navy};">${esc(l.heading)}</h1>
${l.blocks.map((b) => b.html).join('\n')}
</td></tr>
<tr><td class="ts-pad" style="padding:20px 32px;">
${support.map((s) => `<p class="ts-muted" style="margin:0 0 8px;font:12px/18px ${FONT};color:${C.muted};">${s.html}</p>`).join('\n')}
<p class="ts-muted" style="margin:0 0 8px;font:12px/18px ${FONT};color:${C.muted};">${esc(l.footerReason)}</p>
<p class="ts-muted" style="margin:0;font:12px/18px ${FONT};color:${C.muted};">TimeSync never asks for your password or a sign-in code by e-mail, phone or chat.</p>
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>
`;
  const text = [
    'TimeSync',
    '',
    l.heading,
    '='.repeat(Math.min(60, l.heading.length)),
    '',
    l.blocks.map((b) => b.text).join('\n\n'),
    '',
    '--',
    ...support.map((s) => s.text),
    l.footerReason,
    'TimeSync never asks for your password or a sign-in code by e-mail, phone or chat.',
    '',
  ].join('\n');
  return { html, text };
}
