'use client';
/**
 * Platform settings → billing: payment reminder schedule, the seller billing profile printed on invoices
 * (all empty until configured — never invented), and invoice numbering. API: API-CONTRACT-CORE.md
 * GET /billing/settings, PUT /billing/settings/{seller,reminders,invoicing}.
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { pget, pput } from '@/lib/platform-api';
import { BILLING_PATHS, type BillingSettings, type SellerProfile } from '@/lib/platform-billing-api';
import { gstEnabled, hasErrors, invoiceNumberPreview, offsetLabel, offsetsText, parseOffsets, SELLER_FIELDS, sellerPayload, validateInvoicing, validateSeller, type InvoicingForm, type SellerForm } from '@/lib/platform-billing';
import { todayISO } from '@/lib/format';
import { Badge, Button, Callout, Card, Field, InlineError, Input, QueryState, Textarea } from '@/components/ui';
import { NotAvailable, notAvailable } from '@/components/billing/platform-billing-ui';

const KEY = ['platform', 'billing', 'settings'];

export function BillingSettingsCards() {
  const q = useQuery({ queryKey: KEY, queryFn: () => pget<BillingSettings>(BILLING_PATHS.settings), retry: (n, e) => !notAvailable(e) && n < 2 });
  if (q.error && notAvailable(q.error)) return <NotAvailable what="Billing settings (reminders, seller profile, invoice numbers)" />;
  return (
    <QueryState query={q}>
      {(s) => (
        <>
          <RemindersCard settings={s} />
          <SellerCard settings={s} />
          <InvoicingCard settings={s} />
        </>
      )}
    </QueryState>
  );
}

function RemindersCard({ settings }: { settings: BillingSettings }) {
  const qc = useQueryClient();
  const r = settings.reminders;
  const init = () => ({ enabled: r.enabled, text: offsetsText(r.offsets), notify: r.notifyPlatformAdmins });
  const [f, setF] = useState(init);
  useEffect(() => setF(init()), [settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const parsed = parseOffsets(f.text);
  const save = useMutation({
    meta: { success: 'Reminder schedule saved' },
    mutationFn: () => pput<BillingSettings>(BILLING_PATHS.settingsReminders, { enabled: f.enabled, offsets: parsed.offsets!, notifyPlatformAdmins: f.notify }),
    onSuccess: (s) => qc.setQueryData(KEY, s),
  });
  return (
    <Card title="Payment reminders" description="E-mails to the company's billing contact around each instalment's due date. Each reminder is sent once per instalment.">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (parsed.offsets) save.mutate(); }}>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Send payment reminders</label>
        <Field label="Days from the due date" hint="Negative: before; 0: on the due date; positive: after (sent as an overdue notice). Separate with commas, for example -7, -3, -1, 0, +1, +3, +7." error={parsed.error}>
          <Input value={f.text} disabled={!f.enabled} onChange={(e) => setF({ ...f, text: e.target.value })} />
        </Field>
        {parsed.offsets && f.enabled && (
          <ul className="flex flex-wrap gap-1.5" aria-label="Reminder schedule">
            {parsed.offsets.map((o) => <li key={o}><Badge tone={o < 0 ? 'blue' : o === 0 ? 'amber' : 'red'}>{offsetLabel(o)}</Badge></li>)}
          </ul>
        )}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={f.notify} onChange={(e) => setF({ ...f, notify: e.target.checked })} /> Also e-mail platform administrators when an instalment becomes overdue</label>
        <InlineError error={save.error} />
        <div className="flex justify-end"><Button type="submit" variant="primary" loading={save.isPending} disabled={!parsed.offsets}>Save reminders</Button></div>
      </form>
    </Card>
  );
}

const SELLER_LABEL: Record<(typeof SELLER_FIELDS)[number], string> = {
  legalName: 'Legal name (as registered)',
  tradeName: 'Trade name',
  address: 'Registered address',
  stateCode: 'GST state code',
  gstin: 'GSTIN',
  pan: 'PAN',
  email: 'Billing e-mail',
  phone: 'Billing phone',
  paymentInstructions: 'Payment instructions',
  bankDetails: 'Bank account details',
  supportEmail: 'Support e-mail',
  supportPhone: 'Support phone',
  signatory: 'Authorised signatory',
};
const LONG = new Set(['address', 'paymentInstructions', 'bankDetails']);

const sellerForm = (s: SellerProfile): SellerForm => Object.fromEntries(SELLER_FIELDS.map((k) => [k, s[k] ?? ''])) as SellerForm;

function SellerCard({ settings }: { settings: BillingSettings }) {
  const qc = useQueryClient();
  const [f, setF] = useState(() => sellerForm(settings.seller));
  const [tried, setTried] = useState(false);
  useEffect(() => setF(sellerForm(settings.seller)), [settings]);
  const errors = validateSeller(f);
  const save = useMutation({
    meta: { success: 'Seller profile saved' },
    mutationFn: () => pput<BillingSettings>(BILLING_PATHS.settingsSeller, sellerPayload(f)),
    onSuccess: (s) => qc.setQueryData(KEY, s),
  });
  const gstOn = gstEnabled(settings.seller);
  return (
    <Card title="Seller billing profile" description="Your business as it appears on every invoice, receipt and credit note. Everything is empty until you fill it in; nothing is invented.">
      {!gstOn ? (
        <Callout tone="warning" className="mb-4">No GSTIN is set: invoices will not show GST until a GSTIN is set here. They are titled “Invoice” (not “Tax invoice”) and charge the plan price only.</Callout>
      ) : (
        <Callout tone="success" className="mb-4">GST is charged on new invoices: CGST + SGST for companies in state {settings.seller.stateCode}, IGST for others. Invoices already issued are not changed.</Callout>
      )}
      {settings.missingSellerFields.length > 0 && <Callout tone="neutral" className="mb-4">Not filled in yet: {settings.missingSellerFields.map((k) => SELLER_LABEL[k as keyof typeof SELLER_LABEL] ?? k).join(', ')}.</Callout>}
      <form noValidate className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); setTried(true); if (!hasErrors(errors)) save.mutate(); }}>
        {SELLER_FIELDS.map((k) => (
          <div key={k} className={LONG.has(k) ? 'sm:col-span-2' : ''}>
            <Field label={SELLER_LABEL[k]} error={tried ? errors[k] : undefined} hint={k === 'gstin' ? 'Changing it affects invoices issued from now on only.' : k === 'stateCode' ? '2 digits, for example 29 (Karnataka), 27 (Maharashtra).' : undefined}>
              {LONG.has(k) ? (
                <Textarea value={f[k]} maxLength={1000} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
              ) : (
                <Input value={f[k]} className={k === 'gstin' || k === 'pan' ? 'font-mono uppercase' : undefined} maxLength={k === 'stateCode' ? 2 : k === 'gstin' ? 15 : k === 'pan' ? 10 : 200} type={k.toLowerCase().includes('email') ? 'email' : 'text'} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
              )}
            </Field>
          </div>
        ))}
        <div className="sm:col-span-2"><InlineError error={save.error} /></div>
        <div className="flex justify-end sm:col-span-2"><Button type="submit" variant="primary" loading={save.isPending}>Save seller profile</Button></div>
      </form>
    </Card>
  );
}

function InvoicingCard({ settings }: { settings: BillingSettings }) {
  const qc = useQueryClient();
  const i = settings.invoicing;
  const init = (): InvoicingForm => ({ invoicePrefix: i.invoicePrefix, creditNotePrefix: i.creditNotePrefix, receiptPrefix: i.receiptPrefix, issueAdvanceDays: String(i.issueAdvanceDays) });
  const [f, setF] = useState(init);
  useEffect(() => setF(init()), [settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const today = todayISO();
  const errors = validateInvoicing(f, today);
  const save = useMutation({
    meta: { success: 'Invoice numbering saved' },
    mutationFn: () => pput<BillingSettings>(BILLING_PATHS.settingsInvoicing, { invoicePrefix: f.invoicePrefix.trim().toUpperCase(), creditNotePrefix: f.creditNotePrefix.trim().toUpperCase(), receiptPrefix: f.receiptPrefix.trim().toUpperCase(), issueAdvanceDays: Number(f.issueAdvanceDays) }),
    onSuccess: (s) => qc.setQueryData(KEY, s),
  });
  const row = (k: keyof Omit<InvoicingForm, 'issueAdvanceDays'>, label: string) => (
    <Field label={label} error={errors[k]} hint={errors[k] ? undefined : `Next looks like ${invoiceNumberPreview(f[k].toUpperCase(), today)}`}>
      <Input className="font-mono uppercase" value={f[k]} maxLength={6} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
    </Field>
  );
  return (
    <Card title="Invoice numbers" description="Numbers run without gaps per financial year (April–March). A new prefix applies to documents issued from now on.">
      <form noValidate className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (!hasErrors(errors)) save.mutate(); }}>
        {row('invoicePrefix', 'Invoice prefix')}
        {row('creditNotePrefix', 'Credit note prefix')}
        {row('receiptPrefix', 'Receipt prefix')}
        <Field label="Issue invoices this many days before the due date" error={errors.issueAdvanceDays}><Input type="number" min={0} max={60} value={f.issueAdvanceDays} onChange={(e) => setF({ ...f, issueAdvanceDays: e.target.value })} /></Field>
        <div className="sm:col-span-2"><InlineError error={save.error} /></div>
        <div className="flex justify-end sm:col-span-2"><Button type="submit" variant="primary" loading={save.isPending} disabled={hasErrors(errors)}>Save numbering</Button></div>
      </form>
    </Card>
  );
}
