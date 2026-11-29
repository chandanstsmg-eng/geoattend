'use client';
/**
 * Small pieces shared by the platform console's billing screens: KPI tiles, status badges, rupee input,
 * download buttons that use the platform session, and the "billing API not available" notice.
 */
import { useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, errorMessage } from '@/lib/api';
import { pget } from '@/lib/platform-api';
import { BILLING_PATHS, platformDownload, type Plan } from '@/lib/platform-billing-api';
import { fmtINR, rupeesToPaise, statusLabel } from '@/lib/platform-billing';
import { toast } from '@/components/toast';
import { Badge, Button, Callout, cx, Input } from '@/components/ui';

/** A KPI tile in the look of the existing overview tiles. `tone` colours the value for money that needs attention. */
export function KpiTile({ label, value, hint, tone, href }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'red' | 'amber' | 'green'; href?: string }) {
  const body = (
    <>
      <p className="text-xs text-gray-500">{label}</p>
      <p className={cx('tabular mt-1 text-2xl font-semibold', tone === 'red' ? 'text-red-700' : tone === 'amber' ? 'text-amber-700' : tone === 'green' ? 'text-green-700' : 'text-navy-900')}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-gray-500">{hint}</p>}
    </>
  );
  const cls = 'block rounded-lg border border-gray-200 bg-white p-4 shadow-card';
  return href ? <a href={href} className={cx(cls, 'hover:bg-gray-50')}>{body}</a> : <div className={cls}>{body}</div>;
}

export function BillingBadge({ table, code, title }: { table: Parameters<typeof statusLabel>[0]; code: string | null | undefined; title?: string }) {
  const s = statusLabel(table, code);
  return <Badge tone={s.tone} dot title={title ?? s.hint}>{s.label}</Badge>;
}

export const Money = ({ paise, className, decimals }: { paise: number | null | undefined; className?: string; decimals?: 'auto' | 'always' | 'never' }) => (
  <span className={cx('tabular whitespace-nowrap', className)}>{fmtINR(paise, { decimals })}</span>
);

/** A rupee amount box: ₹ prefix, decimal keyboard, and the parsed value read back underneath. */
export function RupeeInput({ value, onChange, className, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & { value: string; onChange: (v: string) => void }) {
  const p = value.trim() ? rupeesToPaise(value) : null;
  return (
    <div>
      <div className="relative">
        <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-gray-500" aria-hidden>₹</span>
        <Input inputMode="decimal" autoComplete="off" className={cx('pl-7', className)} value={value} onChange={(e) => onChange(e.target.value)} {...rest} />
      </div>
      {value.trim() !== '' && p !== null && <p className="tabular mt-1 text-xs text-gray-500">{fmtINR(p, { decimals: 'always' })}</p>}
    </div>
  );
}

/** Downloads a platform file and says so in a toast. */
export function PlatformDownloadButton({ path, name, children, size = 'sm', variant = 'secondary', label }: { path: string; name: string; children: ReactNode; size?: 'sm' | 'md'; variant?: 'secondary' | 'primary' | 'ghost'; label?: string }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      toast(`Downloaded ${await platformDownload(path, name)}`);
    } catch (err) {
      toast(`${label ?? name} could not be downloaded. ${errorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size={size} variant={variant} onClick={run} aria-busy={busy || undefined} aria-label={label}>
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />}
      {busy ? 'Preparing…' : children}
    </Button>
  );
}

/** True when the API answered "no such route": the billing API is not deployed on this server yet. */
export const notAvailable = (err: unknown) => err instanceof ApiError && (err.status === 404 || err.status === 501) && /NOT_FOUND|HTTP_404|NOT_IMPLEMENTED|HTTP_501/.test(err.code);

export function NotAvailable({ what }: { what: string }) {
  return <Callout tone="neutral">{what} will appear here once this server runs the billing API (phase 17). Nothing to do on this page yet.</Callout>;
}

export const usePlans = (enabled = true) =>
  useQuery({ queryKey: ['platform', 'billing', 'plans'], queryFn: () => pget<Plan[]>(BILLING_PATHS.plans), enabled, retry: (n, e) => !notAvailable(e) && n < 2 });

/** Invalidate everything billing-related for a company (and the lists and overview). */
export function useBillingRefresh(orgId?: string) {
  const qc = useQueryClient();
  return () => {
    // Everything under ['platform', 'billing'] (company billing, payments, invoices, dashboard), and the company
    // itself: a plan or a suspension changes its edition, limits and standing.
    qc.invalidateQueries({ queryKey: ['platform', 'billing'] });
    if (orgId) qc.invalidateQueries({ queryKey: ['platform', 'company', orgId] });
    qc.invalidateQueries({ queryKey: ['platform', 'companies'] });
    qc.invalidateQueries({ queryKey: ['platform', 'overview'] });
  };
}

/** Field-level error text under an input (the UI kit's Field takes `error`). */
export const fieldError = (errors: Record<string, string | undefined>, shown: boolean, key: string) => (shown ? errors[key] : undefined);
