'use client';
/**
 * "Pay now" for one invoice. The API starts (or reuses) an order for the invoice's outstanding balance,
 * Razorpay Checkout collects the payment (card data never touches TimeSync), and POST /payments/verify
 * checks the signature AND fetches the payment from Razorpay before applying it. The page shows
 * "Verifying payment…" until the API answers and says Paid only when it answers PAID.
 * checkout.js is added on the first Pay click on the billing page, nowhere else.
 *
 * With PAYMENT_GATEWAY=mock (local testing only; the API refuses it in production) the API answers
 * gateway MOCK: checkout.js is not loaded, a clearly labelled test window stands in for Checkout, and
 * POST /payments/mock/complete returns the same three fields Razorpay's handler would receive, which go
 * through the same verify call.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FlaskConical } from 'lucide-react';
import { errorMessage } from '@/lib/api';
import { checkoutBusy, checkoutReducer, formatPaise, type CheckoutState } from '@/lib/billing';
import { billingApi, billingKeys, type CheckoutResponse, type PayStart } from '@/lib/billing-api';
import { Button, Modal } from '@/components/ui';

const CHECKOUT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';

interface RazorpayInstance {
  open(): void;
  on(event: 'payment.failed', cb: (r: { error?: { description?: string; reason?: string } }) => void): void;
}
declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayInstance;
  }
}

let loading: Promise<void> | null = null;
function loadCheckout(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No browser'));
  if (window.Razorpay) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = CHECKOUT_SRC;
    s.async = true;
    s.onload = () => (window.Razorpay ? resolve() : reject(new Error('The payment window did not load. Try again.')));
    s.onerror = () => {
      s.remove();
      reject(new Error('The payment window could not be loaded. Check your connection (or an ad blocker) and try again.'));
    };
    document.head.appendChild(s);
  }).finally(() => {
    if (!window.Razorpay) loading = null;
  });
  return loading;
}

export function useCompanyCheckout() {
  const [state, dispatch] = useReducer(checkoutReducer, { s: 'idle' } as CheckoutState);
  const [mock, setMock] = useState<PayStart | null>(null);
  const qc = useQueryClient();
  const busy = checkoutBusy(state);
  const stateRef = useRef(state);
  stateRef.current = state;

  // Leaving or reloading while Checkout is open or the payment is being verified asks first.
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  /** Balance, schedule, invoices, receipts and the banner come from the API again. */
  const refresh = useCallback(async () => {
    await qc.invalidateQueries({ queryKey: billingKeys.all });
    await qc.invalidateQueries({ queryKey: ['me'] });
  }, [qc]);

  const verify = useCallback(
    async (r: CheckoutResponse) => {
      dispatch({ t: 'success', paymentId: r.razorpay_payment_id });
      try {
        const v = await billingApi.verify(r);
        dispatch({ t: 'verified', status: v.status });
      } catch (err) {
        dispatch({ t: 'verifyFailed', message: errorMessage(err) });
      } finally {
        await refresh();
      }
    },
    [refresh],
  );

  const cancelled = useCallback((orderId: string, failure: string | null) => {
    if (failure) dispatch({ t: 'gatewayFailed', message: failure });
    else dispatch({ t: 'dismissed' });
    // Tells the API the window was closed; the order stays reusable, so a failure here changes nothing.
    billingApi.cancel(orderId).catch(() => undefined);
  }, []);

  const pay = useCallback(
    async (invoice: { id: string; number: string }) => {
      if (checkoutBusy(stateRef.current)) return;
      dispatch({ t: 'start', invoiceId: invoice.id });
      let start: PayStart;
      try {
        start = await billingApi.pay(invoice.id);
      } catch (err) {
        dispatch({ t: 'error', message: errorMessage(err) });
        void refresh(); // e.g. INVOICE_NOT_PAYABLE because it was just paid elsewhere: show the current balance
        return;
      }
      if (start.gateway === 'MOCK') {
        dispatch({ t: 'opened', orderId: start.orderId });
        setMock(start);
        return;
      }
      if (start.gateway !== 'RAZORPAY' || !start.keyId || !start.orderId) {
        dispatch({ t: 'error', message: 'Online payment is not available right now. Use the bank transfer details on this page, or try again later.' });
        return;
      }
      try {
        await loadCheckout();
      } catch (err) {
        dispatch({ t: 'error', message: errorMessage(err) });
        return;
      }
      let lastFailure: string | null = null;
      let settled = false;
      const rzp = new window.Razorpay!({
        key: start.keyId,
        order_id: start.orderId,
        amount: start.amountPaise,
        currency: start.currency ?? 'INR',
        name: start.name ?? 'TimeSync',
        description: start.description ?? `Invoice ${start.invoiceNumber ?? invoice.number}`,
        prefill: start.prefill ?? {},
        notes: { invoice: start.invoiceNumber ?? invoice.number },
        theme: { color: '#1e3a5f' },
        modal: {
          confirm_close: true,
          // Closed without paying. After a failed try the failure is what the owner is shown.
          ondismiss: () => {
            if (!settled) cancelled(start.orderId, lastFailure);
          },
        },
        handler: (r: CheckoutResponse) => {
          settled = true;
          void verify(r);
        },
      });
      // A failed attempt keeps Checkout open so the owner can retry (Razorpay allows several attempts per
      // order); it is reported when they close the window.
      rzp.on('payment.failed', (r) => {
        lastFailure = r.error?.description || r.error?.reason || 'The payment did not go through.';
      });
      dispatch({ t: 'opened', orderId: start.orderId });
      rzp.open();
    },
    [cancelled, refresh, verify],
  );

  const mockWindow = (
    <MockCheckout
      order={mock}
      onCancel={() => {
        const o = mock;
        setMock(null);
        if (o && stateRef.current.s === 'open') cancelled(o.orderId, null);
      }}
      onOutcome={async (outcome) => {
        const o = mock!;
        setMock(null);
        try {
          // Both outcomes go through verify, as the contract says: the API decides (a declined test
          // payment comes back FAILED, or is refused), never this window.
          const r = await billingApi.mockComplete(o.orderId, outcome);
          await verify(r);
        } catch (err) {
          dispatch({ t: 'error', message: errorMessage(err) });
        }
      }}
    />
  );

  return { state, busy, pay, reset: () => dispatch({ t: 'reset' }), mockWindow };
}

/** Stand-in for Razorpay Checkout when the API runs the mock gateway. No money moves. */
function MockCheckout({ order, onCancel, onOutcome }: { order: PayStart | null; onCancel: () => void; onOutcome: (o: 'success' | 'failure') => void }) {
  return (
    <Modal open={!!order} onOpenChange={(o) => !o && onCancel()} title="Test payment (mock gateway)" description="No money moves. This window replaces Razorpay Checkout because the server runs PAYMENT_GATEWAY=mock (development only).">
      {order && (
        <div className="space-y-4 text-sm">
          <p className="flex items-center gap-2 rounded-md border border-dashed border-violet-300 bg-violet-50 px-3 py-2 text-violet-900">
            <FlaskConical className="h-4 w-4 shrink-0" aria-hidden />
            <span>
              Invoice {order.invoiceNumber} · <span className="tabular font-semibold">{formatPaise(order.amountPaise)}</span> · order {order.orderId}
            </span>
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={onCancel}>Cancel</Button>
            <Button variant="danger" onClick={() => onOutcome('failure')}>Decline (test)</Button>
            <Button variant="primary" onClick={() => onOutcome('success')}>Pay {formatPaise(order.amountPaise)} (test)</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
