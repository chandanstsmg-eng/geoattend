'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Mail, Monitor, Smartphone } from 'lucide-react';
import { get, post } from '@/lib/api';
import { ago, fmtDateTime } from '@/lib/format';
import { normalizeMobile, looksLikeEmail, passwordProblem, sessionLabel, sortSessions, type Challenge, type SessionRow } from '@/lib/auth-flow';
import { useMe } from '@/lib/me';
import { NewPasswordFields, OtpStep } from '@/components/otp';
import { Badge, Button, Callout, Card, ConfirmButton, EmptyState, Field, InlineError, Input, Modal, PageHeader, QueryState, Textarea } from '@/components/ui';

/** GET /auth/account (API-CONTRACT-AUTH.md). */
interface Account {
  email: string;
  emailVerifiedAt: string | null;
  phone: string | null;
  phoneVerifiedAt: string | null;
  pendingEmailChange: { newEmail: string; expiresAt: string } | null;
  pendingPhoneChange: { phone: string; expiresAt: string } | null;
  deletionRequest: DeletionRequest | null;
  smsAvailable: boolean;
}
interface DeletionRequest {
  id: string;
  status: 'REQUESTED' | 'ACKNOWLEDGED' | 'COMPLETED' | 'REJECTED' | 'CANCELLED';
  reason: string | null;
  requestedAt: string;
  resolvedAt: string | null;
  resolutionNote: string | null;
}
interface Session extends SessionRow {
  expiresAt: string;
}

const ACCOUNT_KEY = ['auth', 'account'];

function Verified({ at }: { at: string | null }) {
  return at ? (
    <Badge tone="green" title={`Verified ${fmtDateTime(at)}`}>
      <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> Verified
    </Badge>
  ) : (
    <Badge tone="amber">Not verified</Badge>
  );
}

export default function AccountPage() {
  const account = useQuery({ queryKey: ACCOUNT_KEY, queryFn: () => get<Account>('/auth/account') });
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title="Account & security" description="Your sign-in e-mail, mobile number, password and signed-in devices." />
      <QueryState query={account}>
        {(a) => (
          <>
            <ContactCard account={a} />
            <PasswordCard />
            <SessionsCard />
            <DeletionCard request={a.deletionRequest} />
          </>
        )}
      </QueryState>
    </div>
  );
}

// ── E-mail and mobile ──

type Dialog = null | 'verify-email' | 'change-email' | 'change-phone' | 'remove-phone';

function ContactCard({ account: a }: { account: Account }) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);
  return (
    <Card title="Sign-in details" description={a.smsAvailable ? 'Codes for signing in and for a forgotten password go to these.' : 'Codes for signing in and for a forgotten password go to this address.'}>
      <ul className="divide-y divide-gray-100">
        <li className="flex flex-wrap items-center gap-3 py-3 first:pt-0">
          <Mail className="h-4 w-4 shrink-0 text-gray-500" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-xs text-gray-500">E-mail</p>
            <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-gray-900">
              <span className="truncate">{a.email}</span> <Verified at={a.emailVerifiedAt} />
            </p>
            {a.pendingEmailChange && <p className="mt-0.5 text-xs text-gray-500">Change to {a.pendingEmailChange.newEmail} waiting for its code.</p>}
          </div>
          <div className="flex gap-2">
            {!a.emailVerifiedAt && (
              <Button size="sm" onClick={() => setDialog('verify-email')}>
                Verify
              </Button>
            )}
            <Button size="sm" onClick={() => setDialog('change-email')}>
              Change
            </Button>
          </div>
        </li>
        {/* Without SMS on the server, mobile features are hidden; a number already saved can still be removed. */}
        {(a.smsAvailable || a.phone) && (
        <li className="flex flex-wrap items-center gap-3 py-3 last:pb-0">
          <Smartphone className="h-4 w-4 shrink-0 text-gray-500" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-xs text-gray-500">Mobile number</p>
            {a.phone ? (
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-gray-900">
                <span className="tabular">{a.phone}</span> <Verified at={a.phoneVerifiedAt} />
              </p>
            ) : (
              <p className="text-sm text-gray-600">None. Add one to get codes by text message.</p>
            )}
          </div>
          <div className="flex gap-2">
            {a.smsAvailable && (
              <Button size="sm" onClick={() => setDialog('change-phone')}>
                {a.phone ? 'Change' : 'Add mobile'}
              </Button>
            )}
            {a.phone && (
              <Button size="sm" variant="ghost" onClick={() => setDialog('remove-phone')}>
                Remove
              </Button>
            )}
          </div>
        </li>
        )}
      </ul>
      <VerifyEmailDialog open={dialog === 'verify-email'} onClose={close} />
      <ChangeContactDialog kind="email" open={dialog === 'change-email'} onClose={close} />
      <ChangeContactDialog kind="phone" open={a.smsAvailable && dialog === 'change-phone'} onClose={close} replacing={!!a.phone} />
      <RemovePhoneDialog open={dialog === 'remove-phone'} onClose={close} />
    </Card>
  );
}

function VerifyEmailDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const send = useMutation({ mutationFn: () => post<Challenge>('/auth/account/email/request-verify'), onSuccess: setChallenge });
  const finish = () => {
    setChallenge(null);
    send.reset();
    onClose();
  };
  return (
    <Modal open={open} onOpenChange={(o) => !o && finish()} title="Verify your e-mail" description="We send a one-time code to your sign-in address.">
      {challenge ? (
        <OtpStep
          challenge={challenge}
          onChallenge={setChallenge}
          onVerify={async (code) => {
            await post('/auth/account/email/verify', { challengeToken: challenge.challengeToken, code });
            await qc.invalidateQueries({ queryKey: ACCOUNT_KEY });
            finish();
          }}
        />
      ) : (
        <div className="space-y-4">
          <InlineError error={send.error} />
          <div className="flex justify-end gap-2">
            <Button onClick={finish}>Cancel</Button>
            <Button variant="primary" loading={send.isPending} onClick={() => send.mutate()}>
              Send code
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** New e-mail (code to the new address) or new mobile (code by SMS to the new number), confirmed with the current password. */
function ChangeContactDialog({ kind, open, onClose, replacing }: { kind: 'email' | 'phone'; open: boolean; onClose: () => void; replacing?: boolean }) {
  const qc = useQueryClient();
  const [value, setValue] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const isEmail = kind === 'email';

  const finish = () => {
    setValue('');
    setPassword('');
    setError(null);
    setChallenge(null);
    setDone(null);
    onClose();
  };

  async function request(e: React.FormEvent) {
    e.preventDefault();
    const target = isEmail ? (looksLikeEmail(value) ? value.trim() : null) : normalizeMobile(value);
    if (!target) return setError(new Error(isEmail ? 'Enter a valid e-mail address.' : 'Enter a 10-digit mobile number, or the full number with its country code.'));
    setBusy(true);
    setError(null);
    try {
      const body = isEmail ? { newEmail: target, currentPassword: password } : { phone: target, currentPassword: password };
      setChallenge(await post<Challenge>(`/auth/account/${kind}/request-change`, body));
      setPassword('');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const title = isEmail ? 'Change sign-in e-mail' : replacing ? 'Change mobile number' : 'Add a mobile number';
  return (
    <Modal open={open} onOpenChange={(o) => !o && finish()} title={title} description={isEmail ? 'You will sign in with the new address. We send a code to it to make sure it is yours.' : 'We send a code by text message to the new number.'}>
      {done ? (
        <div className="space-y-4">
          <Callout tone="success">{isEmail ? `Your sign-in e-mail is now ${done}. Your old address has been told about the change.` : `Your mobile number is now ${done}.`}</Callout>
          <div className="flex justify-end">
            <Button variant="primary" onClick={finish}>
              Done
            </Button>
          </div>
        </div>
      ) : challenge ? (
        <OtpStep
          challenge={challenge}
          onChallenge={setChallenge}
          intro={
            isEmail ? (
              <>
                We sent a {challenge.codeLength ?? 6}-digit code to <strong className="font-semibold text-gray-900">{value.trim()}</strong>. It works for 5 minutes. If that address is already used by another account, no code is sent.
              </>
            ) : undefined
          }
          onVerify={async (code) => {
            const r = await post<{ ok: true; email?: string; phone?: string }>(`/auth/account/${kind}/confirm-change`, { challengeToken: challenge.challengeToken, code });
            await qc.invalidateQueries({ queryKey: ACCOUNT_KEY });
            if (isEmail) await qc.invalidateQueries({ queryKey: ['me'] });
            setDone((isEmail ? r.email : r.phone) ?? value.trim());
          }}
          onBack={() => setChallenge(null)}
          backLabel={isEmail ? 'Use a different address' : 'Use a different number'}
        />
      ) : (
        <form onSubmit={request} className="space-y-4">
          {isEmail ? (
            <Field label="New e-mail address">
              <Input type="email" autoComplete="email" required value={value} onChange={(e) => setValue(e.target.value)} />
            </Field>
          ) : (
            <Field label="Mobile number" hint="Indian numbers can be typed without +91.">
              <Input type="tel" inputMode="tel" autoComplete="tel" required value={value} onChange={(e) => setValue(e.target.value)} placeholder="98765 43210" />
            </Field>
          )}
          <Field label="Current password" hint="To make sure it is you.">
            <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <InlineError error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={finish}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              Send code
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function RemovePhoneDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [password, setPassword] = useState('');
  const remove = useMutation({
    meta: { success: 'Mobile number removed' },
    mutationFn: () => post('/auth/account/phone/remove', { currentPassword: password }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ACCOUNT_KEY });
      finish();
    },
  });
  const finish = () => {
    setPassword('');
    remove.reset();
    onClose();
  };
  return (
    <Modal open={open} onOpenChange={(o) => !o && finish()} title="Remove mobile number" description="You will no longer be able to reset your password or get sign-in codes by text message.">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          remove.mutate();
        }}
      >
        <Field label="Current password">
          <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <InlineError error={remove.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={finish}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" loading={remove.isPending}>
            Remove
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ── Password ──

function PasswordCard() {
  const qc = useQueryClient();
  const [current, setCurrent] = useState('');
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const change = useMutation({
    meta: { success: 'Password changed' },
    mutationFn: () => post('/auth/change-password', { currentPassword: current, newPassword: pw }),
    onSuccess: () => {
      setCurrent('');
      setPw('');
      setAgain('');
      qc.invalidateQueries({ queryKey: ['auth', 'sessions'] });
    },
  });
  return (
    <Card title="Password" description="Changing it signs you out on every other device. This browser stays signed in.">
      <form
        className="max-w-md space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          const p = passwordProblem(pw, again);
          setProblem(p);
          if (!p) change.mutate();
        }}
      >
        <Field label="Current password">
          <Input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <NewPasswordFields value={pw} again={again} onChange={setPw} onAgain={setAgain} />
        <InlineError error={problem ? new Error(problem) : change.error} />
        {change.isSuccess && <Callout tone="success">Password changed. Your other devices have been signed out.</Callout>}
        <Button type="submit" variant="primary" loading={change.isPending}>
          Change password
        </Button>
      </form>
    </Card>
  );
}

// ── Sessions ──

function SessionsCard() {
  const qc = useQueryClient();
  const sessions = useQuery({ queryKey: ['auth', 'sessions'], queryFn: () => get<Session[]>('/auth/sessions') });
  const refresh = () => qc.invalidateQueries({ queryKey: ['auth', 'sessions'] });
  const revoke = useMutation({ meta: { success: 'Signed out' }, mutationFn: (id: string) => post(`/auth/sessions/${id}/revoke`), onSuccess: refresh });
  const others = useMutation({ meta: { success: 'Signed out everywhere else' }, mutationFn: () => post('/auth/sessions/revoke-others'), onSuccess: refresh });
  const all = useMutation({
    mutationFn: () => post('/auth/sessions/revoke-all', { confirm: true }),
    // This browser is signed out too: a full page load, so nothing cached stays on screen.
    onSuccess: () => window.location.replace('/login'),
  });
  return (
    <Card title="Signed-in devices" description="Browsers and phones signed in to your account. Signing one out takes effect within a few minutes.">
      <div id="devices" />
      <QueryState query={sessions} isEmpty={(d) => d.length === 0} empty={<EmptyState title="No active sign-ins" />}>
        {(rows) => (
          <div className="space-y-4">
            <ul className="divide-y divide-gray-100 rounded-md border border-gray-200">
              {sortSessions(rows).map((s) => {
                const l = sessionLabel(s);
                return (
                  <li key={s.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                    {s.client === 'mobile' ? <Smartphone className="h-4 w-4 shrink-0 text-gray-500" aria-hidden /> : <Monitor className="h-4 w-4 shrink-0 text-gray-500" aria-hidden />}
                    <div className="min-w-0 flex-1 text-sm">
                      <p className="flex flex-wrap items-center gap-2 font-medium text-gray-900">
                        {l.title} {s.current && <Badge tone="green">This device</Badge>}
                      </p>
                      <p className="text-xs text-gray-500">
                        {l.platform} · last used {ago(s.lastActiveAt)} · signed in {fmtDateTime(s.signedInAt)}
                      </p>
                    </div>
                    {!s.current && (
                      <Button size="sm" loading={revoke.isPending && revoke.variables === s.id} onClick={() => revoke.mutate(s.id)}>
                        Sign out
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            <InlineError error={revoke.error ?? others.error ?? all.error} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button loading={others.isPending} disabled={!rows.some((s) => !s.current)} onClick={() => others.mutate()}>
                Sign out everywhere else
              </Button>
              <ConfirmButton
                variant="danger"
                title="Sign out of all devices?"
                description="Every browser and phone signed in to your account is signed out, including this one. You then sign in again here."
                confirmLabel="Sign out all devices"
                danger
                loading={all.isPending}
                onConfirm={() => all.mutate()}
              >
                Sign out all devices
              </ConfirmButton>
            </div>
          </div>
        )}
      </QueryState>
    </Card>
  );
}

// ── Account deletion ──

const STATUS: Record<DeletionRequest['status'], { label: string; tone: 'amber' | 'blue' | 'green' | 'red' | 'gray' }> = {
  REQUESTED: { label: 'Requested', tone: 'amber' },
  ACKNOWLEDGED: { label: 'Being handled', tone: 'blue' },
  COMPLETED: { label: 'Completed', tone: 'green' },
  REJECTED: { label: 'Declined', tone: 'red' },
  CANCELLED: { label: 'Cancelled', tone: 'gray' },
};

function DeletionCard({ request }: { request: DeletionRequest | null }) {
  const qc = useQueryClient();
  const owner = useMe().isOwner;
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const isOpen = request && (request.status === 'REQUESTED' || request.status === 'ACKNOWLEDGED');
  const refresh = () => qc.invalidateQueries({ queryKey: ACCOUNT_KEY });
  const ask = useMutation({
    meta: { success: 'Deletion request sent' },
    mutationFn: () => post<DeletionRequest>('/auth/account/deletion-request', { currentPassword: password, reason: reason.trim() || undefined }),
    onSuccess: () => {
      setOpen(false);
      setPassword('');
      setReason('');
      refresh();
    },
  });
  const cancel = useMutation({ meta: { success: 'Deletion request cancelled' }, mutationFn: () => post('/auth/account/deletion-request/cancel'), onSuccess: refresh });

  return (
    <Card title="Delete my account" description="Ask for your sign-in and personal details to be removed.">
      <div className="space-y-3 text-sm text-gray-700">
        <p>
          Your request goes to {owner ? 'TimeSync support (you are the company owner)' : 'your company’s owner'}, who closes your sign-in and removes or anonymises the personal details that no longer need to be kept.
        </p>
        <div className="rounded-md border border-gray-200 bg-gray-50 px-3.5 py-3">
          <p className="font-medium text-gray-900">What is kept</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            <li>Attendance, hours, leave and payroll records, payslips and tax details, for as long as labour and tax law require.</li>
            <li>The audit log of changes made with your account.</li>
            <li>Everything belonging to your company: it is the company’s record, not yours.</li>
          </ul>
          {owner && <p className="mt-2">Deleting your own sign-in does not close the company account. To close the company, contact TimeSync support.</p>}
        </div>
        {request && (
          <p className="flex flex-wrap items-center gap-2">
            Latest request: <Badge tone={STATUS[request.status].tone}>{STATUS[request.status].label}</Badge>
            <span className="text-gray-500">sent {fmtDateTime(request.requestedAt)}</span>
            {request.resolutionNote && <span className="text-gray-600">· “{request.resolutionNote}”</span>}
          </p>
        )}
        <InlineError error={cancel.error} />
        {isOpen ? (
          <Button loading={cancel.isPending} onClick={() => cancel.mutate()}>
            Cancel my request
          </Button>
        ) : (
          <Button variant="danger" onClick={() => setOpen(true)}>
            Request account deletion
          </Button>
        )}
      </div>
      <Modal open={open} onOpenChange={setOpen} title="Request account deletion" description="Nothing is deleted straight away. You stay signed in until your request is handled.">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            ask.mutate();
          }}
        >
          <Field label="Reason (optional)">
            <Textarea rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Field label="Current password" hint="To make sure it is you.">
            <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <InlineError error={ask.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" loading={ask.isPending}>
              Send request
            </Button>
          </div>
        </form>
      </Modal>
    </Card>
  );
}
