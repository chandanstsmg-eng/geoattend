'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, ShieldOff } from 'lucide-react';
import { pget, ppost, type PlatformAdmin } from '@/lib/platform-api';
import { secondFactorInput } from '@/lib/platform-status';
import { fmtDateTime } from '@/lib/format';
import { Badge, Button, Callout, Card, Field, InlineError, Input, KeyValue, Modal, PageHeader, QueryState } from '@/components/ui';
import { CodeInput, RecoveryCodes, TwoFactorEnrol } from '@/components/platform-two-factor';

export default function PlatformAccountPage() {
  const me = useQuery({ queryKey: ['platform', 'me'], queryFn: () => pget<{ admin: PlatformAdmin }>('/auth/me'), staleTime: 0 });
  return (
    <>
      <PageHeader title="Your account" description="Your platform sign-in: password and two-step sign-in." />
      <QueryState query={me}>
        {({ admin }) => (
          <div className="grid max-w-3xl gap-5">
            <Card title="Profile">
              <KeyValue items={[['Name', admin.fullName], ['E-mail', admin.email], ['Last sign-in', admin.lastLoginAt ? fmtDateTime(admin.lastLoginAt) : '—']]} />
            </Card>
            <TwoFactorCard admin={admin} />
            <PasswordCard />
          </div>
        )}
      </QueryState>
    </>
  );
}

function TwoFactorCard({ admin }: { admin: PlatformAdmin }) {
  const qc = useQueryClient();
  const tf = admin.twoFactor;
  const [enrolling, setEnrolling] = useState(false);
  const [dialog, setDialog] = useState<'codes' | 'disable' | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['platform', 'me'] });

  if (!tf) {
    return (
      <Card title="Two-step sign-in">
        <Callout tone="neutral">This server does not offer two-step sign-in yet.</Callout>
      </Card>
    );
  }

  return (
    <Card
      title="Two-step sign-in"
      description="A code from an authenticator app on your phone, asked for after your password."
      actions={tf.enabled ? <Badge tone="green" dot>On</Badge> : <Badge tone="amber" dot>Off</Badge>}
    >
      {enrolling ? (
        <TwoFactorEnrol
          email={admin.email}
          replacing={tf.enabled}
          onCancel={() => setEnrolling(false)}
          onFinished={() => {
            setEnrolling(false);
            refresh();
          }}
        />
      ) : tf.enabled ? (
        <div className="space-y-4">
          <KeyValue
            items={[
              ['Turned on', tf.enabledAt ? fmtDateTime(tf.enabledAt) : '—'],
              ['Recovery codes left', <span key="r" className={tf.recoveryCodesLeft <= 2 ? 'font-semibold text-red-700' : ''}>{tf.recoveryCodesLeft} of 10</span>],
            ]}
          />
          {tf.recoveryCodesLeft <= 2 && <Callout tone="warning">Only {tf.recoveryCodesLeft} recovery code{tf.recoveryCodesLeft === 1 ? '' : 's'} left. Create new ones so you are not locked out if you lose your phone.</Callout>}
          {tf.required && <Callout tone="info">The platform requires two-step sign-in for every administrator, so it cannot be turned off. To move to a new phone, set the authenticator up again.</Callout>}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setEnrolling(true)}>Set up on a new phone…</Button>
            <Button onClick={() => setDialog('codes')}>New recovery codes…</Button>
            {!tf.required && (
              <Button variant="danger" onClick={() => setDialog('disable')}>
                <ShieldOff className="h-4 w-4" aria-hidden /> Turn off…
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <Callout tone="warning">Your platform account can manage every company. Protect it with a second step.</Callout>
          <Button variant="primary" onClick={() => setEnrolling(true)}>
            <ShieldCheck className="h-4 w-4" aria-hidden /> Set up two-step sign-in
          </Button>
        </div>
      )}
      <ConfirmWithCode
        open={dialog === 'codes'}
        onOpenChange={(o) => !o && setDialog(null)}
        title="Create new recovery codes"
        description="The old recovery codes stop working. Enter your password and a current code from your authenticator app."
        confirmLabel="Create new codes"
        path="/auth/two-factor/recovery-codes"
        email={admin.email}
        onDone={refresh}
      />
      <ConfirmWithCode
        open={dialog === 'disable'}
        onOpenChange={(o) => !o && setDialog(null)}
        title="Turn off two-step sign-in?"
        description="Signing in will need only your password. Enter your password and a current code from your authenticator app."
        confirmLabel="Turn off"
        danger
        path="/auth/two-factor/disable"
        email={admin.email}
        onDone={() => {
          setDialog(null);
          refresh();
        }}
      />
    </Card>
  );
}

/** Password plus a current code, for replacing recovery codes or turning two-step sign-in off. */
function ConfirmWithCode({ open, onOpenChange, title, description, confirmLabel, danger, path, email, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; description: string; confirmLabel: string; danger?: boolean; path: string; email: string; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const run = useMutation({
    meta: { success: danger ? 'Two-step sign-in turned off' : undefined },
    mutationFn: () => {
      const c = secondFactorInput(code, 'code');
      if (!c || !('code' in c)) return Promise.reject(new Error('Enter the 6-digit code from your authenticator app.'));
      return ppost<{ recoveryCodes?: string[]; ok?: boolean }>(path, { password, code: c.code });
    },
    onSuccess: (r) => {
      setPassword('');
      setCode('');
      if (r.recoveryCodes) setCodes(r.recoveryCodes);
      else onDone();
    },
  });
  const close = (o: boolean) => {
    if (!o) {
      setPassword('');
      setCode('');
      run.reset();
      if (codes) onDone();
      setCodes(null);
    }
    onOpenChange(o);
  };
  return (
    <Modal open={open} onOpenChange={close} title={codes ? 'Your new recovery codes' : title} description={codes ? 'The old ones no longer work.' : description}>
      {codes ? (
        <RecoveryCodes email={email} codes={codes} onDone={() => close(false)} />
      ) : (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
          <Field label="Your password"><Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <Field label="Authenticator code"><CodeInput value={code} onChange={setCode} /></Field>
          <InlineError error={run.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => close(false)}>Cancel</Button>
            <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={run.isPending}>{confirmLabel}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function PasswordCard() {
  const [f, setF] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [mismatch, setMismatch] = useState(false);
  const change = useMutation({
    meta: { success: 'Password changed. Your other sign-ins were ended.' },
    mutationFn: () => ppost('/auth/change-password', { currentPassword: f.currentPassword, newPassword: f.newPassword }),
    onSuccess: () => setF({ currentPassword: '', newPassword: '', confirm: '' }),
  });
  return (
    <Card title="Password" description="Changing it ends your other platform sign-ins; this one stays.">
      <form
        className="grid gap-3 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (f.newPassword !== f.confirm) return setMismatch(true);
          setMismatch(false);
          change.mutate();
        }}
      >
        <Field label="Current password"><Input type="password" autoComplete="current-password" required value={f.currentPassword} onChange={(e) => setF({ ...f, currentPassword: e.target.value })} /></Field>
        <Field label="New password" hint="At least 10 characters, with letters and numbers."><Input type="password" autoComplete="new-password" required minLength={10} value={f.newPassword} onChange={(e) => setF({ ...f, newPassword: e.target.value })} /></Field>
        <Field label="New password again" error={mismatch ? 'The two new passwords are different.' : undefined}><Input type="password" autoComplete="new-password" required value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
        <div className="sm:col-span-3"><InlineError error={change.error} /></div>
        <div className="flex justify-end sm:col-span-3"><Button type="submit" variant="primary" loading={change.isPending}>Change password</Button></div>
      </form>
    </Card>
  );
}
