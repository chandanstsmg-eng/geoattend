/**
 * The 17 TimeSync mails (docs/billing/DESIGN.md › Email; data fields in docs/billing/API-CONTRACT-MAIL.md).
 * `renderEmail` checks the data, escapes every value and returns the subject, HTML and plain text.
 * Subjects never carry a code or a link: they are stored for the delivery history even for secret mails.
 */
import type { EmailTemplate } from '../index.js';
import { Data, EmailDataError, button, codeBox, facts, greeting, layout, notice, para, paraBold, rupees, small, type Block, type Fact, type RenderContext } from './layout.js';

export { EmailDataError, esc, rupees, type RenderContext } from './layout.js';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

type Def = (d: Data) => { subject: string; preheader: string; heading: string; blocks: Block[]; footer: Footer };
type Footer = 'auth' | 'billing' | 'welcome';

const FOOTERS: Record<Footer, string> = {
  auth: 'You receive this message to keep your TimeSync account secure. It is sent for every such event and cannot be switched off.',
  billing: "This is a billing message about your company's TimeSync subscription, sent to its billing contact.",
  welcome: 'You receive this message because a TimeSync account was created with this e-mail address.',
};

const OTP_PURPOSE: Record<string, string> = {
  SIGNUP: 'finish creating your TimeSync account',
  EMAIL_VERIFY: 'verify your e-mail address',
  PHONE_VERIFY: 'verify your phone number',
  LOGIN: 'sign in to TimeSync',
  PASSWORD_RESET: 'reset your TimeSync password',
  SENSITIVE_CHANGE: 'confirm a change to your TimeSync account',
};

/** Invoice summary rows shared by invoice, reminder and overdue mails. */
function invoiceFacts(d: Data): { rows: Fact[]; outstanding: number } {
  const total = d.paise('totalPaise');
  const paid = d.optPaise('paidPaise') ?? 0;
  const outstanding = d.optPaise('outstandingPaise') ?? Math.max(0, total - paid);
  const rows: Fact[] = [
    { label: 'Company', value: d.text('companyName') },
    { label: 'Plan', value: d.text('planName') },
    { label: 'Invoice number', value: d.text('invoiceNumber', 60) },
    { label: 'Invoice date', value: d.date('issueDate') },
  ];
  const from = d.optDate('periodFrom');
  const to = d.optDate('periodTo');
  if (from && to) rows.push({ label: 'Period', value: `${from} – ${to}` });
  rows.push(
    { label: 'Invoice amount', value: rupees(total) },
    { label: 'Already paid', value: rupees(paid) },
    { label: 'Outstanding', value: rupees(outstanding), strong: true },
    { label: 'Due date', value: d.date('dueDate'), strong: true },
  );
  return { rows, outstanding };
}

function payBlocks(d: Data, outstanding: number): Block[] {
  const b: Block[] = [];
  const pay = d.optUrl('payUrl');
  const inv = d.optUrl('invoiceUrl');
  if (pay && outstanding > 0) b.push(button(`Pay ${rupees(outstanding)} now`, pay));
  if (inv) b.push(button('View or download the invoice', inv));
  if (!pay && outstanding > 0) b.push(small('To pay, sign in to the TimeSync dashboard and open Billing, or use the payment details on the invoice.'));
  return b;
}

const name = (d: Data) => d.optText('recipientName', 120);

const DEFS: Record<EmailTemplate, Def> = {
  welcome: (d) => {
    const company = d.text('companyName');
    const blocks: Block[] = [greeting(name(d)), paraBold('Your TimeSync account for ', company, ' is ready.')];
    const plan = d.optText('planName');
    const trial = d.optDate('trialEndsOn');
    if (plan || trial) blocks.push(facts([...(plan ? [{ label: 'Plan', value: plan }] : []), ...(trial ? [{ label: 'Trial ends', value: trial }] : [])]));
    blocks.push(para('Next steps: add your workplaces and shifts, invite your team, and ask employees to install the TimeSync app.'));
    const url = d.optUrl('dashboardUrl');
    if (url) blocks.push(button('Open the TimeSync dashboard', url));
    return { subject: `Welcome to TimeSync, ${company}`, preheader: 'Your account is ready. Here is how to get started.', heading: 'Welcome to TimeSync', blocks, footer: 'welcome' };
  },

  otp: (d) => {
    const code = d.code('code');
    const minutes = d.int('expiresInMinutes');
    const purposeKey = d.optText('purpose', 30);
    const purpose = (purposeKey && OTP_PURPOSE[purposeKey]) || 'continue in TimeSync';
    return {
      subject: 'Your TimeSync verification code',
      preheader: `Your code expires in ${minutes} minutes.`,
      heading: 'Your verification code',
      blocks: [
        greeting(name(d)),
        para(`Use this code to ${purpose}:`),
        codeBox(code),
        paraBold('The code expires in ', `${minutes} minutes`, ' and works once.'),
        notice('We will never ask for this code. Do not share it with anyone, including anyone who says they are from TimeSync.'),
        small('If you did not ask for a code, you can ignore this e-mail. Someone may have typed your address by mistake.'),
      ],
      footer: 'auth',
    };
  },

  password_reset: (d) => {
    const url = d.url('resetUrl');
    const minutes = d.int('expiresInMinutes');
    return {
      subject: 'Reset your TimeSync password',
      preheader: `This link works once and expires in ${minutes} minutes.`,
      heading: 'Reset your password',
      blocks: [
        greeting(name(d)),
        para('Someone asked to reset the password of your TimeSync account. Choose a new password here:'),
        button('Choose a new password', url),
        paraBold('This link works once and expires in ', `${minutes} minutes`, '.'),
        notice('Never forward this e-mail. TimeSync will never ask you for this link or your password.'),
        small('If you did not ask for this, ignore this e-mail: your password stays as it is.'),
      ],
      footer: 'auth',
    };
  },

  password_changed: (d) => {
    const rows: Fact[] = [{ label: 'When', value: d.date('changedAt', true) }];
    const ip = d.optText('ip', 60);
    const device = d.optText('device', 120);
    if (device) rows.push({ label: 'Device', value: device });
    if (ip) rows.push({ label: 'IP address', value: ip });
    const url = d.optUrl('secureAccountUrl');
    return {
      subject: 'Your TimeSync password was changed',
      preheader: 'If this was not you, secure your account now.',
      heading: 'Your password was changed',
      blocks: [
        greeting(name(d)),
        para('The password of your TimeSync account was just changed, and other sign-ins were ended.'),
        facts(rows),
        para('If this was you, there is nothing else to do.'),
        notice('If you did not change it, reset your password at once and tell your company owner or TimeSync support.'),
        ...(url ? [button('Secure my account', url)] : []),
      ],
      footer: 'auth',
    };
  },

  email_change_verify: (d) => {
    const newEmail = d.email('newEmail');
    const minutes = d.int('expiresInMinutes');
    const url = d.optUrl('verifyUrl');
    const code = d.has('code') ? d.code('code') : null;
    if (!url && !code) throw new EmailDataError('email_change_verify: verifyUrl or code is required');
    return {
      subject: 'Confirm your new TimeSync e-mail address',
      preheader: `Confirm within ${minutes} minutes.`,
      heading: 'Confirm your new e-mail address',
      blocks: [
        greeting(name(d)),
        paraBold('You asked to use ', newEmail, ' for your TimeSync account.'),
        ...(code ? [para('Enter this code to confirm:'), codeBox(code)] : []),
        ...(url ? [button('Confirm this address', url)] : []),
        paraBold('This expires in ', `${minutes} minutes`, '. Until you confirm, your old address stays in use.'),
        notice('We will never ask for this code or link. If you did not ask for this change, ignore this e-mail and change your password.'),
      ],
      footer: 'auth',
    };
  },

  account_security_notice: (d) => {
    const event = d.text('event', 200);
    const rows: Fact[] = [{ label: 'When', value: d.date('occurredAt', true) }];
    for (const [k, label] of [['device', 'Device'], ['location', 'Location'], ['ip', 'IP address']] as const) {
      const v = d.optText(k, 120);
      if (v) rows.push({ label, value: v });
    }
    const url = d.optUrl('actionUrl');
    return {
      subject: `TimeSync security notice: ${event}`.slice(0, 200),
      preheader: 'Review this activity on your account.',
      heading: 'Security notice',
      blocks: [
        greeting(name(d)),
        para(`${event}.`.replace(/\.\.$/, '.')),
        facts(rows),
        para('If this was you, there is nothing to do.'),
        notice('If you do not recognise it, change your password now and contact your company owner or TimeSync support.'),
        ...(url ? [button('Review account activity', url)] : []),
      ],
      footer: 'auth',
    };
  },

  subscription_activated: (d) => {
    const company = d.text('companyName');
    const plan = d.text('planName');
    const rows: Fact[] = [
      { label: 'Company', value: company },
      { label: 'Plan', value: plan },
      { label: 'Starts', value: d.date('startsOn') },
      { label: 'Ends', value: d.date('endsOn') },
    ];
    const freq = d.optText('billingFrequency', 60);
    if (freq) rows.push({ label: 'Billing', value: freq });
    const inst = d.optInt('instalments');
    if (inst && inst > 1) rows.push({ label: 'Instalments', value: String(inst) });
    const value = d.optPaise('commitmentPaise');
    if (value !== null) rows.push({ label: 'Subscription value', value: rupees(value), strong: true });
    const url = d.optUrl('dashboardUrl');
    return {
      subject: `${plan} is now active for ${company}`,
      preheader: `Your TimeSync subscription is active until ${d.date('endsOn')}.`,
      heading: 'Subscription activated',
      blocks: [greeting(name(d)), paraBold('Your TimeSync subscription for ', company, ' is now active.'), facts(rows), ...(url ? [button('Open the dashboard', url)] : [])],
      footer: 'billing',
    };
  },

  subscription_renewed: (d) => {
    const company = d.text('companyName');
    const plan = d.text('planName');
    const rows: Fact[] = [
      { label: 'Company', value: company },
      { label: 'Plan', value: plan },
      { label: 'New period', value: `${d.date('startsOn')} – ${d.date('endsOn')}` },
    ];
    const value = d.optPaise('commitmentPaise');
    if (value !== null) rows.push({ label: 'Subscription value', value: rupees(value), strong: true });
    const url = d.optUrl('dashboardUrl');
    return {
      subject: `Your TimeSync subscription is renewed until ${d.date('endsOn')}`,
      preheader: `${plan} for ${company} continues without interruption.`,
      heading: 'Subscription renewed',
      blocks: [greeting(name(d)), paraBold('Thank you. The TimeSync subscription for ', company, ' has been renewed.'), facts(rows), ...(url ? [button('Open the dashboard', url)] : [])],
      footer: 'billing',
    };
  },

  invoice_generated: (d) => {
    const { rows, outstanding } = invoiceFacts(d);
    const number = d.text('invoiceNumber', 60);
    return {
      subject: `Invoice ${number} from TimeSync: ${rupees(outstanding)} due ${d.date('dueDate')}`,
      preheader: `${rupees(outstanding)} due on ${d.date('dueDate')} for ${d.text('companyName')}.`,
      heading: 'Your TimeSync invoice',
      blocks: [greeting(name(d)), paraBold('A new invoice has been issued for ', d.text('companyName'), '. The PDF is attached when available.'), facts(rows), ...payBlocks(d, outstanding)],
      footer: 'billing',
    };
  },

  payment_reminder: (d) => {
    const { rows, outstanding } = invoiceFacts(d);
    const days = d.int('daysUntilDue');
    const due = d.date('dueDate');
    const when = days > 1 ? `is due in ${days} days, on ${due}` : days === 1 ? `is due tomorrow, ${due}` : days === 0 ? `is due today, ${due}` : `was due on ${due} (${-days} day${days === -1 ? '' : 's'} ago)`;
    return {
      subject: days < 0 ? `Payment overdue: invoice ${d.text('invoiceNumber', 60)}` : `Reminder: ${rupees(outstanding)} ${days === 0 ? 'due today' : `due ${due}`}`,
      preheader: `Invoice ${d.text('invoiceNumber', 60)}: ${rupees(outstanding)} outstanding.`,
      heading: days < 0 ? 'Payment overdue' : 'Payment reminder',
      blocks: [greeting(name(d)), para(`The payment for invoice ${d.text('invoiceNumber', 60)} ${when}.`), facts(rows), ...payBlocks(d, outstanding), small('Already paid? Thank you. It can take a little while to show here; you can ignore this reminder.')],
      footer: 'billing',
    };
  },

  payment_successful: (d) => {
    const amount = d.paise('amountPaise');
    const rows: Fact[] = [
      { label: 'Company', value: d.text('companyName') },
      ...(d.has('planName') ? [{ label: 'Plan', value: d.text('planName') }] : []),
      { label: 'Invoice number', value: d.text('invoiceNumber', 60) },
      ...(d.has('receiptNumber') ? [{ label: 'Receipt number', value: d.text('receiptNumber', 60) }] : []),
      { label: 'Amount received', value: rupees(amount), strong: true },
      { label: 'Paid on', value: d.date('paidAt', true) },
    ];
    const method = d.optText('method', 60);
    if (method) rows.push({ label: 'Method', value: method });
    const ref = d.optText('reference', 100);
    if (ref) rows.push({ label: 'Reference', value: ref });
    const total = d.optPaise('totalPaise');
    const paid = d.optPaise('paidPaise');
    if (total !== null) rows.push({ label: 'Invoice amount', value: rupees(total) });
    if (paid !== null) rows.push({ label: 'Paid so far', value: rupees(paid) });
    const outstanding = d.optPaise('outstandingPaise') ?? (total !== null && paid !== null ? Math.max(0, total - paid) : null);
    if (outstanding !== null) rows.push({ label: 'Outstanding', value: rupees(outstanding), strong: true });
    const inv = d.optUrl('invoiceUrl');
    return {
      subject: `Payment received: ${rupees(amount)} for invoice ${d.text('invoiceNumber', 60)}`,
      preheader: `Thank you. ${rupees(amount)} received for ${d.text('companyName')}.`,
      heading: 'Payment received',
      blocks: [greeting(name(d)), para('Thank you. We have received your payment. The receipt is attached when available.'), facts(rows), ...(inv ? [button('View the invoice', inv)] : [])],
      footer: 'billing',
    };
  },

  payment_failed: (d) => {
    const amount = d.paise('amountPaise');
    const rows: Fact[] = [
      { label: 'Company', value: d.text('companyName') },
      ...(d.has('planName') ? [{ label: 'Plan', value: d.text('planName') }] : []),
      { label: 'Invoice number', value: d.text('invoiceNumber', 60) },
      { label: 'Amount', value: rupees(amount) },
    ];
    const reason = d.optText('reason', 200);
    if (reason) rows.push({ label: 'Reason', value: reason });
    const outstanding = d.optPaise('outstandingPaise');
    if (outstanding !== null) rows.push({ label: 'Outstanding', value: rupees(outstanding), strong: true });
    const due = d.optDate('dueDate');
    if (due) rows.push({ label: 'Due date', value: due, strong: true });
    const pay = d.optUrl('payUrl');
    return {
      subject: `Payment failed for invoice ${d.text('invoiceNumber', 60)}`,
      preheader: 'No money was taken. Please try again.',
      heading: 'Your payment did not go through',
      blocks: [
        greeting(name(d)),
        para('A payment for your TimeSync invoice did not succeed. If any amount was debited, it is normally returned by your bank automatically.'),
        facts(rows),
        ...(pay ? [button('Try the payment again', pay)] : [small('Sign in to the TimeSync dashboard and open Billing to try again.')]),
      ],
      footer: 'billing',
    };
  },

  payment_overdue: (d) => {
    const { rows, outstanding } = invoiceFacts(d);
    const days = d.int('daysOverdue');
    const grace = d.optDate('graceEndsOn');
    return {
      subject: `Overdue: ${rupees(outstanding)} for invoice ${d.text('invoiceNumber', 60)}`,
      preheader: `Payment is ${days} day${days === 1 ? '' : 's'} overdue.`,
      heading: 'Payment overdue',
      blocks: [
        greeting(name(d)),
        para(`The payment for invoice ${d.text('invoiceNumber', 60)} is ${days} day${days === 1 ? '' : 's'} overdue.`),
        ...(grace ? [notice(`Please pay by ${grace}. After that the dashboard becomes read-only until payment is received. Employees can still record attendance and no data is deleted.`)] : []),
        facts(rows),
        ...payBlocks(d, outstanding),
      ],
      footer: 'billing',
    };
  },

  subscription_expiring: (d) => {
    const end = d.date('endsOn');
    const days = d.int('daysLeft');
    const url = d.optUrl('renewUrl');
    return {
      subject: `Your TimeSync subscription ends ${days <= 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`}`,
      preheader: `${d.text('planName')} for ${d.text('companyName')} ends on ${end}.`,
      heading: 'Your subscription is ending soon',
      blocks: [
        greeting(name(d)),
        paraBold(`The ${d.text('planName')} subscription for ${d.text('companyName')} ends on `, end, '.'),
        para('Renew before then to keep using TimeSync without interruption. Your data is kept either way.'),
        facts([
          { label: 'Company', value: d.text('companyName') },
          { label: 'Plan', value: d.text('planName') },
          { label: 'Ends on', value: end, strong: true },
        ]),
        ...(url ? [button('Renew the subscription', url)] : []),
      ],
      footer: 'billing',
    };
  },

  subscription_suspended: (d) => {
    const reason = d.optText('reason', 200);
    const outstanding = d.optPaise('outstandingPaise');
    const pay = d.optUrl('payUrl');
    const rows: Fact[] = [
      { label: 'Company', value: d.text('companyName') },
      { label: 'Plan', value: d.text('planName') },
    ];
    if (reason) rows.push({ label: 'Reason', value: reason });
    if (outstanding !== null) rows.push({ label: 'Outstanding', value: rupees(outstanding), strong: true });
    return {
      subject: `TimeSync access for ${d.text('companyName')} is limited`,
      preheader: 'Your data is safe. Pay or contact us to restore full access.',
      heading: 'Subscription suspended',
      blocks: [
        greeting(name(d)),
        paraBold('Full access to TimeSync for ', d.text('companyName'), ' has been suspended.'),
        notice('No data has been deleted. Pay the outstanding amount, or contact TimeSync support, to restore full access.'),
        facts(rows),
        ...(pay && (outstanding ?? 1) > 0 ? [button(outstanding ? `Pay ${rupees(outstanding)} now` : 'Pay now', pay)] : []),
      ],
      footer: 'billing',
    };
  },

  subscription_reactivated: (d) => {
    const end = d.optDate('endsOn');
    const url = d.optUrl('dashboardUrl');
    return {
      subject: `TimeSync is fully active again for ${d.text('companyName')}`,
      preheader: 'Thank you. Full access is restored.',
      heading: 'Subscription reactivated',
      blocks: [
        greeting(name(d)),
        paraBold('Thank you. Full access to TimeSync for ', d.text('companyName'), ' is restored.'),
        facts([{ label: 'Plan', value: d.text('planName') }, ...(end ? [{ label: 'Active until', value: end }] : [])]),
        ...(url ? [button('Open the dashboard', url)] : []),
      ],
      footer: 'billing',
    };
  },

  refund_processed: (d) => {
    const amount = d.paise('amountPaise');
    const rows: Fact[] = [
      { label: 'Company', value: d.text('companyName') },
      { label: 'Invoice number', value: d.text('invoiceNumber', 60) },
      ...(d.has('creditNoteNumber') ? [{ label: 'Credit note', value: d.text('creditNoteNumber', 60) }] : []),
      { label: 'Refund amount', value: rupees(amount), strong: true },
    ];
    const when = d.optDate('refundedAt', true);
    if (when) rows.push({ label: 'Processed on', value: when });
    const method = d.optText('method', 60);
    if (method) rows.push({ label: 'Refunded to', value: method });
    const reason = d.optText('reason', 200);
    if (reason) rows.push({ label: 'Reason', value: reason });
    return {
      subject: `Refund of ${rupees(amount)} processed`,
      preheader: 'Banks usually take 5–7 working days to show a refund.',
      heading: 'Refund processed',
      blocks: [greeting(name(d)), para('We have processed a refund. Banks usually take 5–7 working days to show it on your statement.'), facts(rows)],
      footer: 'billing',
    };
  },
};

export const TEMPLATE_NAMES = Object.keys(DEFS) as EmailTemplate[];

/** Renders a mail. Throws EmailDataError (naming the field, never its value) on missing or unsafe data. */
export function renderEmail(template: EmailTemplate, data: Record<string, unknown>, ctx: RenderContext): RenderedEmail {
  const def = DEFS[template];
  if (!def) throw new EmailDataError(`Unknown e-mail template ${String(template).slice(0, 40)}`);
  const d = new Data(data ?? {}, template, ctx);
  const supportEmail = d.has('supportEmail') ? d.email('supportEmail') : ctx.supportEmail;
  const supportPhone = d.optText('supportPhone', 40) ?? ctx.supportPhone;
  const r = def(d);
  const { html, text } = layout({ subject: r.subject, preheader: r.preheader, heading: r.heading, blocks: r.blocks, footerReason: FOOTERS[r.footer] }, { ...ctx, supportEmail, supportPhone });
  return { subject: r.subject.replace(/[\r\n]+/g, ' ').slice(0, 400), html, text };
}
