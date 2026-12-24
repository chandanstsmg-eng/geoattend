'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { pget, pput, type Edition, type PlatformAdmin, type PlatformSettings } from '@/lib/platform-api';
import { Button, Callout, Card, Field, InlineError, Input, PageHeader, QueryState, Select } from '@/components/ui';
import { BillingSettingsCards } from './_billing/billing-settings';

export default function PlatformSettingsPage() {
  const q = useQuery({ queryKey: ['platform', 'settings'], queryFn: () => pget<PlatformSettings>('/settings') });
  return (
    <>
      <PageHeader title="Platform settings" description="Rules that apply to every company." />
      <QueryState query={q}>
        {(s) => (
          <div className="grid max-w-3xl gap-5">
            {s.security && <SecurityCard settings={s} />}
            <SettingsForm settings={s} />
            <h2 className="mt-4 text-lg font-semibold text-navy-900">Billing</h2>
            <BillingSettingsCards />
          </div>
        )}
      </QueryState>
    </>
  );
}

/** Saved on its own: switching it on is refused until your own two-step sign-in is set up. */
function SecurityCard({ settings }: { settings: PlatformSettings }) {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['platform', 'me'], queryFn: () => pget<{ admin: PlatformAdmin }>('/auth/me') });
  const current = !!settings.security?.requireTwoFactor;
  const [on, setOn] = useState(current);
  useEffect(() => setOn(current), [current]);
  const mine = me.data?.admin.twoFactor?.enabled;
  const save = useMutation({
    meta: { success: on ? 'Two-step sign-in is now required for every platform administrator' : 'Two-step sign-in is no longer required' },
    mutationFn: () => pput<PlatformSettings>('/settings', { security: { requireTwoFactor: on } }),
    onSuccess: (s) => {
      qc.setQueryData(['platform', 'settings'], s);
      qc.invalidateQueries({ queryKey: ['platform', 'me'] });
    },
  });
  return (
    <Card title="Security" description="Applies to every iamin365 platform administrator.">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={on} onChange={(e) => setOn(e.target.checked)} />
          <span>
            <span className="font-medium text-gray-900">Require two-step sign-in for all platform administrators</span>
            <span className="block text-gray-500">Anyone without an authenticator app set up must set one up at their next visit before they can use the console.</span>
          </span>
        </label>
        {on && !current && mine === false && (
          <Callout tone="warning">Set up two-step sign-in for your own account first (<Link href="/platform/account" className="underline">Account</Link>), then require it for everyone.</Callout>
        )}
        <InlineError error={save.error} />
        <div className="flex justify-end"><Button type="submit" variant="primary" loading={save.isPending} disabled={on === current}>Save security</Button></div>
      </form>
    </Card>
  );
}

function SettingsForm({ settings }: { settings: PlatformSettings }) {
  const qc = useQueryClient();
  const editions = useQuery({ queryKey: ['platform', 'editions'], queryFn: () => pget<Edition[]>('/editions') });
  const init = () => ({
    signupEnabled: settings.signup.enabled,
    editionCode: settings.signup.editionCode,
    trialDays: String(settings.signup.trialDays),
    graceDays: String(settings.subscriptions.graceDays),
    warningDays: String(settings.subscriptions.warningDays),
    email: settings.support.email ?? '',
    phone: settings.support.phone ?? '',
  });
  const [f, setF] = useState(init);
  useEffect(() => setF(init()), [settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    meta: { success: 'Platform settings saved' },
    mutationFn: () =>
      pput<PlatformSettings>('/settings', {
        signup: { enabled: f.signupEnabled, editionCode: f.editionCode, trialDays: Number(f.trialDays) },
        subscriptions: { graceDays: Number(f.graceDays), warningDays: Number(f.warningDays) },
        support: { email: f.email.trim() || null, phone: f.phone.trim() || null },
      }),
    onSuccess: (s) => qc.setQueryData(['platform', 'settings'], s),
  });
  return (
    <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <Card title="Self sign-up" description="Whether businesses can create a company themselves from the sign-up page.">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Self sign-up">
            <Select value={f.signupEnabled ? 'on' : 'off'} onChange={(e) => setF({ ...f, signupEnabled: e.target.value === 'on' })}>
              <option value="on">Open</option>
              <option value="off">Closed (companies are created here)</option>
            </Select>
          </Field>
          <Field label="Edition for new sign-ups">
            <Select value={f.editionCode} onChange={(e) => setF({ ...f, editionCode: e.target.value })}>
              {editions.data?.map((e) => <option key={e.code} value={e.code}>{e.name}</option>)}
            </Select>
          </Field>
          <Field label="Trial length (days)"><Input type="number" min={1} max={365} required value={f.trialDays} onChange={(e) => setF({ ...f, trialDays: e.target.value })} /></Field>
        </div>
      </Card>
      <Card title="Subscriptions" description="After the renewal date and the grace period, a company becomes view and export only for its administrators. Data is never removed, and employees keep recording attendance.">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Grace period (days)"><Input type="number" min={0} max={90} required value={f.graceDays} onChange={(e) => setF({ ...f, graceDays: e.target.value })} /></Field>
          <Field label="Warn owners this many days before" hint="Owners see a notice in their dashboard."><Input type="number" min={0} max={120} required value={f.warningDays} onChange={(e) => setF({ ...f, warningDays: e.target.value })} /></Field>
        </div>
      </Card>
      <Card title="Support contact">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Support e-mail"><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Support phone"><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        </div>
      </Card>
      <InlineError error={save.error} />
      <div className="flex justify-end"><Button type="submit" variant="primary" loading={save.isPending}>Save settings</Button></div>
    </form>
  );
}
