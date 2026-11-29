/**
 * The billing job (jobs/sweeper.ts JOBS 'billing', every hour; idempotent — running it twice in a day changes nothing
 * the second time). For each company with billing, in its own transaction holding the company's billing lock:
 *   1. auto-renews a subscription whose plan renews, `renewalAdvanceDays` before its end;
 *   2. issues the invoice of each instalment that is due within `issueAdvanceDays` (never the whole year up front:
 *      an issued tax invoice creates the GST liability, GST_INVOICE_RULES.md §1);
 *   3. re-derives instalment statuses (DUE → OVERDUE after the due date) and tells platform admins of new overdues;
 *   4. sends each reminder offset once (billing_reminders unique (instalment, offset)); a missed run sends only the
 *      latest offset due, never a burst of old ones;
 *   5. syncs the company standing: PAST_DUE, read-only after the grace days, back to ACTIVE once paid;
 *   6. warns once before a subscription that does not renew ends.
 * It runs on the owner login (billing tables are read-only to the company login) and visits every company with
 * billing, including read-only ones — they are the ones that need the reminders. Data is never deleted.
 */
import { asSystem, one, q, tx, type Queryable } from '../../db/pool.js';
import { eachRecord, throwIfAny } from '../jobs/runner.js';
import { addDays, billingToday, daysBetween, rupees } from './money.js';
import { billingLock, renewSubscription, syncStanding, refreshInstalments } from './subscriptions.js';
import { outstandingOf } from './invoices.js';
import { afterStandingChange, issueAndNotify } from './events.js';
import { getInvoicing, getReminderSettings } from './settings.js';
import { billingData, billingPage, billingRecipients, payLink, platformAdminEmails, sendBilling, supportContact } from './notify.js';
import { currentGateway } from '../payments/gateway.js';
import { startPayment } from '../payments/service.js';
import { logger } from '../../lib/logger.js';
import { audit } from '../../lib/audit.js';

/**
 * "Pay now" links for the reminders this run will send, made BEFORE the company's transaction: startPayment takes the
 * billing lock on its own connection and calls the gateway, so it must not run inside processCompany (which holds the
 * lock). Only when the configured gateway makes payment links; a link is reused while the amount is unchanged. Any
 * failure leaves that reminder with the dashboard link.
 */
export async function reminderPayLinks(orgId: string, today: string): Promise<Map<string, string>> {
  const links = new Map<string, string>();
  let gateway: ReturnType<typeof currentGateway> = null;
  try {
    gateway = currentGateway();
  } catch {
    return links; // not configured (e.g. live keys outside production): the dashboard link it is
  }
  if (typeof gateway?.createPaymentLink !== 'function') return links;
  const rs = await getReminderSettings();
  if (!rs.enabled || !rs.offsets.length) return links;
  const invoices = new Set((await asSystem(() => dueReminders(undefined, orgId, today, rs.offsets))).map((r) => r.invoice_id as string));
  for (const invoiceId of invoices) {
    try {
      const l = await startPayment(invoiceId, 'link', { kind: 'system' });
      if (l.mode === 'link' && l.shortUrl) links.set(invoiceId, l.shortUrl);
    } catch (err) {
      logger.warn({ err, orgId, invoiceId }, 'payment link for a reminder could not be made; the reminder links to the dashboard');
    }
  }
  return links;
}

/** Open instalments with a reminder offset due today that has not been sent yet (the largest such offset). */
async function dueReminders(db: Queryable | undefined, orgId: string, today: string, offsets: number[]) {
  const open = await q(
    `SELECT si.*, i.number, i.issue_date, i.period_from, i.period_to, i.total_paise, i.paid_paise AS inv_paid, i.credited_paise AS inv_credited, i.status AS inv_status, i.kind, s.plan_snapshot,
            (SELECT max(offset_days) FROM billing_reminders r WHERE r.instalment_id = si.id) AS last_offset
     FROM subscription_instalments si JOIN invoices i ON i.id = si.invoice_id JOIN subscriptions s ON s.id = si.subscription_id
     WHERE si.org_id = $1 AND si.status IN ('DUE', 'PARTIALLY_PAID', 'OVERDUE') AND i.status IN ('ISSUED', 'PARTIALLY_PAID')`,
    [orgId],
    db,
  );
  const out: Array<Record<string, any> & { offset: number; daysPastDue: number }> = [];
  for (const r of open) {
    const d = daysBetween(r.due_on, today);
    const eligible = offsets.filter((o) => o <= d && (r.last_offset === null || o > r.last_offset));
    if (eligible.length) out.push({ ...r, offset: Math.max(...eligible), daysPastDue: d });
  }
  return out;
}

/**
 * One company's billing run, in the caller's transaction. `phase`: 'all' (platform changes), or the job's two
 * transactions — 'issue' (renewal, invoices, statuses) and then 'remind' (reminders, standing, expiry) — so the
 * reminders of invoices issued in this very run can carry a payment link made in between (reminderPayLinks).
 */
export async function processCompany(db: Queryable, orgId: string, today: string, links: Map<string, string> = new Map(), phase: 'all' | 'issue' | 'remind' = 'all') {
  await billingLock(db, orgId);
  const out = { renewed: 0, invoices: 0, reminders: 0, overdue: 0 };
  const company = (await one('SELECT name FROM organizations WHERE id = $1', [orgId], db))?.name ?? '';
  const support = await supportContact(db);
  const issue = phase !== 'remind';
  const rs = await getReminderSettings(db);

  // 1. Auto-renewal
  const cur = await one(`SELECT * FROM subscriptions WHERE org_id = $1 AND current`, [orgId], db);
  if (issue && cur && cur.auto_renew && !['SUSPENDED', 'CANCELLED'].includes(cur.status)) {
    const advance = Number(cur.plan_snapshot?.renewalAdvanceDays ?? 7);
    if (today >= addDays(cur.ends_on, -advance)) {
      const r = await renewSubscription(db, orgId, {}, null, today);
      out.renewed++;
      await audit({ actor: null, orgId, action: 'billing.subscription.auto_renew', resourceType: 'subscription', resourceId: r.subscription.id, after: { startsOn: r.subscription.starts_on, endsOn: r.subscription.ends_on, plan: r.plan.code } }, db);
      await sendBilling(db, {
        template: 'subscription_renewed',
        orgId,
        to: await billingRecipients(orgId, db),
        dedupeKey: `billing-renewed:${r.subscription.id}`,
        data: billingData({ company, plan: r.plan.name, support, subject: `Your TimeSync ${r.plan.name} subscription renews on ${r.subscription.starts_on}`, lines: [`Your subscription renews for ${r.subscription.starts_on} to ${r.subscription.ends_on}.`], extra: { startsOn: r.subscription.starts_on, endsOn: r.subscription.ends_on, commitmentPaise: Number(r.subscription.commitment_paise), dashboardUrl: billingPage() } }),
      });
    }
  }

  // 2. Invoices due soon (not while the subscription is suspended)
  const { issueAdvanceDays } = await getInvoicing(db);
  const toIssue = await q(
    `SELECT si.id FROM subscription_instalments si JOIN subscriptions s ON s.id = si.subscription_id
     WHERE si.org_id = $1 AND si.invoice_id IS NULL AND si.status = 'SCHEDULED' AND si.due_on <= $2::date AND s.status <> 'SUSPENDED' ORDER BY si.due_on, si.seq`,
    [orgId, addDays(today, issueAdvanceDays)],
    db,
  );
  if (issue) for (const i of toIssue) if ((await issueAndNotify(db, i.id, today, null)).created) out.invoices++;

  // 3. Statuses; platform admins hear about each newly overdue instalment once
  const nowOverdue = issue ? await refreshInstalments(db, orgId, today) : [];
  if (nowOverdue.length && rs.notifyPlatformAdmins) {
    const admins = await platformAdminEmails(db);
    for (const inst of nowOverdue) {
      const inv = await one(`SELECT * FROM invoices WHERE id = $1`, [inst.invoice_id], db);
      out.overdue++;
      await sendBilling(db, {
        template: 'payment_overdue',
        orgId,
        to: admins,
        dedupeKey: `billing-overdue-admin:${inst.id}`,
        data: billingData({
          company,
          plan: cur?.plan_snapshot?.name ?? null,
          invoiceNumber: inv?.number,
          amountDuePaise: inv ? outstandingOf(inv) : null,
          dueDate: inst.due_on,
          amountPaidPaise: inv ? Number(inv.paid_paise) : null,
          outstandingPaise: inv ? outstandingOf(inv) : null,
          support,
          subject: `Overdue: ${company}, invoice ${inv?.number}`,
          lines: [`${company} has not paid invoice ${inv?.number}, due ${inst.due_on}.`],
          extra: { forPlatform: true, orgId, totalPaise: inv ? Number(inv.total_paise) : null, issueDate: inv?.issue_date ?? null, daysOverdue: Math.max(0, daysBetween(inst.due_on, today)) },
        }),
      });
    }
  }

  if (phase === 'issue') return out;

  // 4. Reminders
  if (rs.enabled && rs.offsets.length) {
    const due = Number((await one(`SELECT billing_due_paise FROM organizations WHERE id = $1`, [orgId], db))?.billing_due_paise ?? 0);
    for (const r of await dueReminders(db, orgId, today, rs.offsets)) {
      const { offset, daysPastDue } = r;
      const logged = await one(`INSERT INTO billing_reminders (org_id, instalment_id, invoice_id, offset_days) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`, [orgId, r.id, r.invoice_id, offset], db);
      if (!logged) continue;
      const to = await billingRecipients(orgId, db);
      const outstanding = outstandingOf({ kind: r.kind, status: r.inv_status, total_paise: r.total_paise, paid_paise: r.inv_paid, credited_paise: r.inv_credited });
      const when = offset < 0 ? `due in ${-offset} day${offset === -1 ? '' : 's'}` : offset === 0 ? 'due today' : `${offset} day${offset === 1 ? '' : 's'} overdue`;
      const id = await sendBilling(db, {
        template: offset > 0 ? 'payment_overdue' : 'payment_reminder',
        orgId,
        to,
        dedupeKey: `billing-reminder:${r.id}:${offset}`,
        data: billingData({
          company,
          plan: r.plan_snapshot?.name ?? null,
          invoiceNumber: r.number,
          amountDuePaise: outstanding,
          dueDate: r.due_on,
          amountPaidPaise: Number(r.inv_paid),
          outstandingPaise: outstanding,
          // The gateway's payment link when one was made for this run (reminderPayLinks), else the dashboard.
          payLink: links.get(r.invoice_id) ?? payLink(r.invoice_id),
          support,
          subject: `TimeSync invoice ${r.number}: ${rupees(outstanding)} ${when}`,
          lines: [`Invoice ${r.number} for your TimeSync ${r.plan_snapshot?.name ?? ''} subscription is ${when}.`, ...(due > outstanding ? [`All open invoices together: ${rupees(due)}.`] : [])],
          extra: {
            offsetDays: offset,
            companyOutstandingPaise: due,
            totalPaise: Number(r.total_paise),
            issueDate: r.issue_date,
            periodFrom: r.period_from ?? null,
            periodTo: r.period_to ?? null,
            invoiceUrl: payLink(r.invoice_id),
            ...(offset > 0 ? { daysOverdue: daysPastDue } : { daysUntilDue: -daysPastDue }),
          },
        }),
      });
      await q(`UPDATE billing_reminders SET recipient = $2, email_message_id = $3 WHERE id = $1`, [logged.id, to.join(', ').slice(0, 200) || null, id], db);
      out.reminders++;
    }
  }

  // 5. Standing
  const change = await syncStanding(db, orgId, today);
  await afterStandingChange(db, change);

  // 6. Expiry warning, once, for a subscription that will not renew by itself
  const s = await one(`SELECT * FROM subscriptions WHERE org_id = $1 AND current`, [orgId], db);
  if (s && !s.auto_renew && !s.expiry_notice_sent_at && s.status !== 'SUSPENDED') {
    const warn = Number((await one(`SELECT value FROM platform_settings WHERE key = 'subscriptions'`, [], db))?.value?.warningDays ?? 14);
    if (today >= addDays(s.ends_on, -warn) && today <= s.ends_on) {
      await q(`UPDATE subscriptions SET expiry_notice_sent_at = now() WHERE id = $1`, [s.id], db);
      await sendBilling(db, {
        template: 'subscription_expiring',
        orgId,
        to: await billingRecipients(orgId, db),
        dedupeKey: `billing-expiring:${s.id}`,
        data: billingData({ company, plan: s.plan_snapshot?.name, support, subject: `Your TimeSync subscription ends on ${s.ends_on}`, lines: [`Your ${s.plan_snapshot?.name ?? ''} subscription ends on ${s.ends_on}. Contact us to renew; your data is kept either way.`], extra: { endsOn: s.ends_on, daysLeft: Math.max(0, daysBetween(today, s.ends_on)) } }),
      });
    }
  }
  return out;
}

/** Companies with billing: a subscription, or invoices still open. */
const billingCompanies = () =>
  asSystem(async () => (await q(`SELECT DISTINCT org_id FROM subscriptions UNION SELECT DISTINCT org_id FROM invoices WHERE status IN ('ISSUED', 'PARTIALLY_PAID')`)).map((r) => r.org_id as string));

export async function runBillingJob(now: Date = new Date()) {
  const today = billingToday(now);
  const totals = { companies: 0, renewed: 0, invoices: 0, reminders: 0, overdue: 0 };
  const failures = await asSystem(async () =>
    eachRecord(await billingCompanies(), async (orgId) => {
      // Issue first, make the reminders' payment links outside the billing lock, then remind (see processCompany).
      const a = await tx((db) => processCompany(db, orgId, today, new Map(), 'issue'));
      const links = await reminderPayLinks(orgId, today);
      const b = await tx((db) => processCompany(db, orgId, today, links, 'remind'));
      totals.companies++;
      for (const k of ['renewed', 'invoices', 'reminders', 'overdue'] as const) totals[k] += a[k] + b[k];
    }),
  );
  throwIfAny(failures);
  return totals;
}
