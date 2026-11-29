'use client';
/**
 * Payment-pending banner under the dashboard header: grace, overdue and read-only states, each with a
 * plain message and a link to /billing. Nothing is blocked silently: when the company is read-only for
 * non-payment everyone sees why. Owners (and accountants, who can see billing) read the billing summary;
 * other roles only learn the read-only standing from /auth/me and are told to ask the owner.
 */
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AlertTriangle, CalendarClock, Lock } from 'lucide-react';
import { fmtDate, todayISO } from '@/lib/format';
import { bannerFor, type Banner } from '@/lib/billing';
import { useBillingSummary } from '@/lib/billing-api';
import type { Me } from '@/lib/me';
import type { AdminRole } from '@/lib/roles';
import { cx } from '@/components/ui';

const STYLE: Record<Banner['level'], { box: string; text: string; icon: typeof Lock }> = {
  due: { box: 'border-primary-200 bg-primary-50', text: 'text-primary-900', icon: CalendarClock },
  grace: { box: 'border-amber-200 bg-amber-50', text: 'text-amber-900', icon: AlertTriangle },
  overdue: { box: 'border-red-200 bg-red-50', text: 'text-red-800', icon: AlertTriangle },
  readonly: { box: 'border-red-300 bg-red-50', text: 'text-red-900', icon: Lock },
};

export function PaymentPendingBanner({ me, role }: { me: Me; role: AdminRole }) {
  const path = usePathname();
  const seesBilling = role === 'OWNER' || role === 'ACCOUNTANT';
  const summary = useBillingSummary(seesBilling);
  const today = todayISO();
  const sub = summary.data?.subscription;
  const f = sub?.figures;
  // Owners and accountants: the billing summary. Other roles (and an API without billing): the standing
  // in /auth/me (plan.subscription.billing). A term that simply ended is the subscription banner's message.
  const mine = me.plan?.subscription?.billing;
  const banner =
    sub && f
      ? bannerFor(
          {
            status: sub.status,
            readOnly: f.readOnly,
            overduePaise: f.overduePaise,
            oldestOverdueOn: f.pastDueSince,
            readOnlyFrom: f.readOnlyFrom,
            nextDueOn: f.nextPayment?.dueOn,
            nextDuePaise: f.nextPayment?.outstandingPaise || f.nextPayment?.amountPaise,
            renewalAwaitingPayment: sub.awaitingRenewalPayment,
            duePaise: f.outstandingPaise,
          },
          today,
          { isOwner: role === 'OWNER', fmtDate },
        )
      : !seesBilling && mine && (mine.paymentPending || mine.readOnly)
        ? bannerFor(
            { status: mine.readOnly ? 'SUSPENDED' : mine.pastDueSince ? 'PAST_DUE' : 'ACTIVE', readOnly: mine.readOnly, oldestOverdueOn: mine.pastDueSince, overduePaise: mine.pastDueSince ? mine.amountDuePaise : 0 },
            today,
            { isOwner: false, fmtDate },
          )
        : null;
  if (!banner) return null;
  const st = STYLE[banner.level];
  const Icon = st.icon;
  const onBilling = path === '/billing' || path.startsWith('/billing/');
  return (
    <div role={banner.level === 'readonly' || banner.level === 'overdue' ? 'alert' : 'status'} className={cx('border-b print:hidden', st.box)} data-testid="payment-banner" data-level={banner.level}>
      <div className={cx('mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-body-sm sm:px-6 lg:px-8', st.text)}>
        <Icon className="h-4 w-4 shrink-0" aria-hidden />
        <p className="min-w-0 flex-1">
          <strong className="font-semibold">{banner.title}.</strong> {banner.text}
        </p>
        {seesBilling && !onBilling && (
          <Link href="/billing" className="shrink-0 rounded-md bg-white/70 px-2.5 py-1 font-semibold underline-offset-2 ring-1 ring-black/10 hover:underline">
            {banner.action === 'pay' && role === 'OWNER' ? 'Pay now' : 'View billing'}
          </Link>
        )}
      </div>
    </div>
  );
}
