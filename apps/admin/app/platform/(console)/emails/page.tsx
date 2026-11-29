'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { pget, ppost } from '@/lib/platform-api';
import { BILLING_PATHS, type EmailMessage, type EmailStatus, type Suppression } from '@/lib/platform-billing-api';
import { EMAIL_STATUS, SUPPRESSION_REASON, templateLabel } from '@/lib/platform-billing';
import { useDebounced } from '@/lib/use-debounced';
import { fmtDateTime } from '@/lib/format';
import { Badge, Button, Callout, Card, Drawer, EmptyState, Field, InlineError, Input, KeyValue, Modal, PageHeader, Pagination, QueryState, SearchInput, Select, Table, Tabs, Td, Textarea, Th, Toolbar, rowKeys, rowLink } from '@/components/ui';
import { BillingBadge, NotAvailable, notAvailable } from '@/components/billing/platform-billing-ui';

const PAGE = 50;
const STATUSES = ['QUEUED', 'SENDING', 'SENT', 'FAILED', 'BOUNCED', 'COMPLAINED', 'SUPPRESSED'];
const CATEGORIES = ['billing', 'auth', 'system'];

export default function EmailsPage() {
  const [view, setView] = useState<'log' | 'suppressions'>('log');
  const status = useQuery({ queryKey: ['platform', 'email', 'status'], queryFn: () => pget<EmailStatus>(BILLING_PATHS.emailStatus), retry: (n, e) => !notAvailable(e) && n < 2 });
  if (status.error && notAvailable(status.error)) {
    return (
      <>
        <PageHeader title="E-mails" />
        <NotAvailable what="The e-mail delivery log" />
      </>
    );
  }
  return (
    <>
      <PageHeader title="E-mails" description="Every e-mail TimeSync sent or tried to send: invoices, reminders, receipts and sign-in codes (codes and links themselves are never stored)." />
      {status.data && <ProviderCard s={status.data} />}
      <Tabs label="E-mail views" value={view} onChange={setView} tabs={[{ value: 'log', label: 'Delivery log' }, { value: 'suppressions', label: 'Suppressed addresses' }]} className="mb-5" />
      {view === 'log' ? <DeliveryLog /> : <Suppressions />}
    </>
  );
}

function ProviderCard({ s }: { s: EmailStatus }) {
  const counts = Object.entries(s.last24h).filter(([, n]) => n > 0);
  return (
    <div className="mb-5 space-y-3">
      {!s.ready && <Callout tone="warning">E-mail is not ready on this server (provider: {s.provider}). Messages are kept in the outbox and are not delivered.</Callout>}
      {s.provider === 'outbox' && <Callout tone="neutral">Development outbox: messages are stored here and not delivered to anyone.</Callout>}
      <Card>
        <KeyValue
          items={[
            ['Provider', s.provider],
            ['Sign-in mail from', s.fromAuth],
            ['Billing mail from', s.fromBilling],
            ['Bounce webhook', s.webhook.configured ? 'Configured' : 'Not configured'],
            ['Last 24 hours', counts.length ? counts.map(([k, n]) => `${n} ${(EMAIL_STATUS[k]?.label ?? k).toLowerCase()}`).join(' · ') : 'Nothing sent'],
          ]}
        />
      </Card>
    </div>
  );
}

function DeliveryLog() {
  const [f, setF] = useState({ to: '', status: '', category: '', template: '', from: '', until: '' });
  const [offset, setOffset] = useState(0);
  const to = useDebounced(f.to.trim(), 400);
  const [open, setOpen] = useState<EmailMessage | null>(null);
  const q = useQuery({
    queryKey: ['platform', 'email', 'messages', to, f.status, f.category, f.template, f.from, f.until, offset],
    queryFn: () => pget<{ total: number; items: EmailMessage[] }>(BILLING_PATHS.emails({ to: /@/.test(to) ? to : undefined, status: f.status, category: f.category, template: f.template, from: f.from, until: f.until, limit: PAGE, offset })),
    placeholderData: (p) => p,
  });
  const set = (k: keyof typeof f) => (v: string) => {
    setF({ ...f, [k]: v });
    setOffset(0);
  };
  return (
    <Card padded={false}>
      <div className="border-b border-gray-200 p-3">
        <Toolbar>
          <SearchInput placeholder="Exact address, e.g. owner@acme.in" value={f.to} onChange={(e) => set('to')(e.target.value)} aria-label="Recipient address" className="w-full sm:w-72" />
          <Select value={f.status} onChange={(e) => set('status')(e.target.value)} aria-label="Status" className="w-auto">
            <option value="">Any status</option>
            {STATUSES.map((s) => <option key={s} value={s}>{EMAIL_STATUS[s]?.label ?? s}</option>)}
          </Select>
          <Select value={f.category} onChange={(e) => set('category')(e.target.value)} aria-label="Category" className="w-auto">
            <option value="">Any kind</option>
            {CATEGORIES.map((c) => <option key={c} value={c}>{templateLabel(c)}</option>)}
          </Select>
          <Input type="date" aria-label="From" value={f.from} onChange={(e) => set('from')(e.target.value)} className="w-auto" />
          <Input type="date" aria-label="Until" value={f.until} onChange={(e) => set('until')(e.target.value)} className="w-auto" />
        </Toolbar>
      </div>
      <QueryState query={q} isEmpty={(d) => d.items.length === 0} empty={<EmptyState title="No e-mails match" />}>
        {(d) => (
          <>
            <Table minWidth={880}>
              <thead><tr><Th>When</Th><Th>To</Th><Th>What</Th><Th>Company</Th><Th>Status</Th><Th>Attempts</Th></tr></thead>
              <tbody>
                {d.items.map((m) => {
                  const show = () => setOpen(m);
                  return (
                    <tr key={m.id} className={rowLink} tabIndex={0} onClick={show} onKeyDown={rowKeys(show)} aria-label={`Open e-mail to ${m.to}`}>
                      <Td>{fmtDateTime(m.sentAt ?? m.createdAt)}</Td>
                      <Td className="break-all">{m.to}</Td>
                      <Td>{templateLabel(m.template)}<span className="block max-w-xs truncate text-xs text-gray-500">{m.subject ?? (m.containsSecret ? 'Not stored (contains a code or link)' : '')}</span></Td>
                      <Td>{m.companyName ?? '—'}</Td>
                      <Td><BillingBadge table={EMAIL_STATUS} code={m.status} />{m.lastError && <span className="block max-w-xs truncate text-xs text-red-700" title={m.lastError}>{m.lastError}</span>}</Td>
                      <Td className="tabular">{m.attempts} / {m.maxAttempts}</Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
            <Pagination offset={offset} limit={PAGE} total={d.total} onChange={setOffset} noun="e-mail" />
          </>
        )}
      </QueryState>
      <MessageDrawer message={open} onClose={() => setOpen(null)} />
    </Card>
  );
}

function MessageDrawer({ message: m, onClose }: { message: EmailMessage | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  useEffect(() => setReason(''), [m]);
  const retry = useMutation({
    meta: { success: 'Queued to send again' },
    mutationFn: () => ppost(BILLING_PATHS.emailRetry(m!.id), { reason: reason.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['platform', 'email'] });
      onClose();
    },
  });
  return (
    <Drawer open={!!m} onOpenChange={(o) => !o && onClose()} title={m ? templateLabel(m.template) : ''} subtitle={m?.to}>
      {m && (
        <div className="space-y-4">
          <KeyValue
            cols={1}
            items={[
              ['Status', <BillingBadge key="s" table={EMAIL_STATUS} code={m.status} />],
              ['Subject', m.subject ?? '—'],
              ['From', m.from],
              ['Company', m.companyName ?? '—'],
              ['Queued', fmtDateTime(m.createdAt)],
              ['Sent', fmtDateTime(m.sentAt)],
              ['Attempts', `${m.attempts} of ${m.maxAttempts}${m.nextAttemptAt ? ` · next ${fmtDateTime(m.nextAttemptAt)}` : ''}`],
              ...(m.bouncedAt ? ([['Bounced', `${fmtDateTime(m.bouncedAt)}${m.bounceType ? ` (${m.bounceType})` : ''}`]] as Array<[string, string]>) : []),
              ['Last error', m.lastError ?? '—'],
              ['Provider id', m.providerMessageId ?? '—'],
              ['Attachments', m.attachments.length ? m.attachments.map((a) => `${a.filename} (${Math.round(a.sizeBytes / 1024)} KB${a.kept ? '' : ', purged'})`).join(', ') : 'None'],
            ]}
          />
          {m.hasBody ? (
            <iframe title={`Preview of ${m.subject ?? 'the e-mail'}`} sandbox="" src={`/api/v1/platform${BILLING_PATHS.emailPreview(m.id)}`} className="h-96 w-full rounded-md border border-gray-200 bg-white" />
          ) : (
            <Callout tone="neutral">{m.containsSecret ? 'This e-mail carried a sign-in code or link, so its content is never stored.' : 'No stored copy.'}</Callout>
          )}
          {m.status === 'FAILED' && (
            <form className="space-y-2 border-t border-gray-100 pt-3" onSubmit={(e) => { e.preventDefault(); retry.mutate(); }}>
              <Field label="Reason for sending again (required)"><Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></Field>
              <InlineError error={retry.error} />
              <Button type="submit" variant="primary" loading={retry.isPending} disabled={reason.trim().length < 3}>Send again</Button>
            </form>
          )}
        </div>
      )}
    </Drawer>
  );
}

function Suppressions() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const s = useDebounced(search.trim(), 300);
  const q = useQuery({ queryKey: ['platform', 'email', 'suppressions', s, offset], queryFn: () => pget<{ total: number; items: Suppression[] }>(BILLING_PATHS.suppressions({ q: s, limit: PAGE, offset })), placeholderData: (p) => p });
  const [removing, setRemoving] = useState<Suppression | null>(null);
  const [adding, setAdding] = useState(false);
  return (
    <Card padded={false} title="Suppressed addresses" description="Nothing is sent to these addresses: they bounced, complained of spam, or were added by hand." actions={<Button size="sm" onClick={() => setAdding(true)}>Suppress an address…</Button>}>
      <div className="border-b border-gray-200 p-3">
        <SearchInput placeholder="Part of an address" value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0); }} aria-label="Search suppressed addresses" className="w-full sm:w-72" />
      </div>
      <QueryState query={q} isEmpty={(d) => d.items.length === 0} empty={<EmptyState title="No suppressed addresses" />}>
        {(d) => (
          <>
            <Table minWidth={680}>
              <thead><tr><Th>Address</Th><Th>Why</Th><Th>Since</Th><Th label="Actions" /></tr></thead>
              <tbody>
                {d.items.map((x) => (
                  <tr key={x.address}>
                    <Td className="break-all font-medium text-gray-900">{x.address}</Td>
                    <Td><BillingBadge table={SUPPRESSION_REASON} code={x.reason} />{x.details && <span className="block text-xs text-gray-500">{x.details}</span>}<span className="block text-xs text-gray-500">{x.source === 'platform' ? 'By a platform administrator' : 'From the provider'}</span></Td>
                    <Td>{fmtDateTime(x.createdAt)}</Td>
                    <Td className="text-right"><Button size="sm" onClick={() => setRemoving(x)}>Remove…</Button></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pagination offset={offset} limit={PAGE} total={d.total} onChange={setOffset} noun="address" plural="addresses" />
          </>
        )}
      </QueryState>
      <RemoveDialog item={removing} onClose={() => setRemoving(null)} onDone={() => qc.invalidateQueries({ queryKey: ['platform', 'email'] })} />
      <AddDialog open={adding} onClose={() => setAdding(false)} onDone={() => qc.invalidateQueries({ queryKey: ['platform', 'email'] })} />
    </Card>
  );
}

function RemoveDialog({ item, onClose, onDone }: { item: Suppression | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    setReason('');
    setNote(null);
  }, [item]);
  const m = useMutation({
    meta: { success: 'Address can receive e-mail again' },
    mutationFn: () => ppost<{ removed: boolean; providerNote?: string }>(BILLING_PATHS.suppressionRemove, { address: item!.address, reason: reason.trim() }),
    onSuccess: (r) => {
      onDone();
      if (r.providerNote) setNote(r.providerNote);
      else onClose();
    },
  });
  return (
    <Modal open={!!item} onOpenChange={(o) => !o && onClose()} title={item ? `Send to ${item.address} again?` : ''} description="Only when the address is known to work again (for example the mailbox was full and has been cleared). Repeated bounces harm delivery for every customer.">
      {note ? (
        <div className="space-y-3">
          <Callout tone="warning">{note}</Callout>
          <div className="flex justify-end"><Button variant="primary" onClick={onClose}>Done</Button></div>
        </div>
      ) : (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
          <Field label="Reason (required)" hint="Recorded in the platform audit log."><Textarea minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <InlineError error={m.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" loading={m.isPending} disabled={reason.trim().length < 3}>Remove suppression</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function AddDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [address, setAddress] = useState('');
  const [details, setDetails] = useState('');
  useEffect(() => {
    setAddress('');
    setDetails('');
  }, [open]);
  const m = useMutation({
    meta: { success: 'Address suppressed' },
    mutationFn: () => ppost(BILLING_PATHS.suppressionAdd, { address: address.trim(), details: details.trim() || undefined }),
    onSuccess: () => {
      onDone();
      onClose();
    },
  });
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title="Suppress an address" description="No e-mail of any kind is sent to it until the suppression is removed — including sign-in codes.">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <Field label="Address"><Input type="email" required value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
        <Field label="Note (optional)"><Input value={details} maxLength={500} onChange={(e) => setDetails(e.target.value)} /></Field>
        <InlineError error={m.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="danger" loading={m.isPending}>Suppress</Button>
        </div>
      </form>
    </Modal>
  );
}
