/**
 * Sample data for every template: used by the tests and to render docs/billing/email-previews. Fictional company,
 * no real person. Links point at a .test domain.
 */
import type { EmailTemplate } from '../index.js';

const invoice = {
  recipientName: 'Ravi Kumar',
  companyName: 'Acme Field Services Pvt Ltd',
  planName: 'Business Annual (monthly instalments)',
  invoiceNumber: 'TS/2026-27/000123',
  issueDate: '2026-12-01',
  dueDate: '2026-12-15',
  periodFrom: '2026-12-01',
  periodTo: '2026-12-31',
  totalPaise: 236000,
  paidPaise: 0,
  payUrl: 'https://pay.timesync.test/i/abc',
  invoiceUrl: 'https://app.timesync.test/billing/invoices/abc',
};

export const SAMPLE_DATA: Record<EmailTemplate, Record<string, unknown>> = {
  welcome: { recipientName: 'Ravi Kumar', companyName: 'Acme Field Services Pvt Ltd', planName: 'Starter (trial)', trialEndsOn: '2026-12-13', dashboardUrl: 'https://app.timesync.test/' },
  otp: { recipientName: 'Ravi Kumar', code: '482913', expiresInMinutes: 5, purpose: 'LOGIN' },
  password_reset: { recipientName: 'Ravi Kumar', resetUrl: 'https://app.timesync.test/reset-password#token=sample-token', expiresInMinutes: 60 },
  password_changed: { recipientName: 'Ravi Kumar', changedAt: '2026-11-29T09:15:00Z', device: 'Chrome on Windows', ip: '203.0.113.7', secureAccountUrl: 'https://app.timesync.test/forgot-password' },
  email_change_verify: { recipientName: 'Ravi Kumar', newEmail: 'ravi.k@acme.test', code: '731590', expiresInMinutes: 10 },
  account_security_notice: { recipientName: 'Ravi Kumar', event: 'A new device signed in to your account', occurredAt: '2026-11-29T09:15:00Z', device: 'TimeSync app on Android', location: 'Bengaluru, India (approximate)', ip: '203.0.113.7', actionUrl: 'https://app.timesync.test/account/sessions' },
  subscription_activated: { recipientName: 'Ravi Kumar', companyName: 'Acme Field Services Pvt Ltd', planName: 'Business Annual', startsOn: '2026-12-01', endsOn: '2027-11-30', billingFrequency: 'Annual, paid monthly', instalments: 12, commitmentPaise: 2832000, dashboardUrl: 'https://app.timesync.test/' },
  subscription_renewed: { recipientName: 'Ravi Kumar', companyName: 'Acme Field Services Pvt Ltd', planName: 'Business Annual', startsOn: '2027-12-01', endsOn: '2028-11-30', commitmentPaise: 2832000, dashboardUrl: 'https://app.timesync.test/' },
  invoice_generated: invoice,
  payment_reminder: { ...invoice, daysUntilDue: 3 },
  payment_successful: { recipientName: 'Ravi Kumar', companyName: 'Acme Field Services Pvt Ltd', planName: 'Business Annual', invoiceNumber: 'TS/2026-27/000123', receiptNumber: 'TSR/2026-27/000045', amountPaise: 236000, paidAt: '2026-12-10T06:42:00Z', method: 'UPI', reference: 'pay_SAMPLE123', totalPaise: 236000, paidPaise: 236000, outstandingPaise: 0, invoiceUrl: 'https://app.timesync.test/billing/invoices/abc' },
  payment_failed: { recipientName: 'Ravi Kumar', companyName: 'Acme Field Services Pvt Ltd', planName: 'Business Annual', invoiceNumber: 'TS/2026-27/000123', amountPaise: 236000, reason: 'The bank declined the payment', outstandingPaise: 236000, dueDate: '2026-12-15', payUrl: 'https://pay.timesync.test/i/abc' },
  payment_overdue: { ...invoice, daysOverdue: 4, graceEndsOn: '2026-12-22' },
  subscription_expiring: { recipientName: 'Ravi Kumar', companyName: 'Acme Field Services Pvt Ltd', planName: 'Business Annual', endsOn: '2027-11-30', daysLeft: 7, renewUrl: 'https://app.timesync.test/billing' },
  subscription_suspended: { recipientName: 'Ravi Kumar', companyName: 'Acme Field Services Pvt Ltd', planName: 'Business Annual', reason: 'Invoice TS/2026-27/000123 is unpaid past the grace period', outstandingPaise: 236000, payUrl: 'https://pay.timesync.test/i/abc' },
  subscription_reactivated: { recipientName: 'Ravi Kumar', companyName: 'Acme Field Services Pvt Ltd', planName: 'Business Annual', endsOn: '2027-11-30', dashboardUrl: 'https://app.timesync.test/' },
  refund_processed: { recipientName: 'Ravi Kumar', companyName: 'Acme Field Services Pvt Ltd', invoiceNumber: 'TS/2026-27/000123', creditNoteNumber: 'TSC/2026-27/000002', amountPaise: 50000, reason: 'Duplicate payment', refundedAt: '2026-12-12T10:00:00Z', method: 'Original payment method (UPI)' },
};
