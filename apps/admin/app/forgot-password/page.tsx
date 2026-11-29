'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { get, post } from '@/lib/api';
import { looksLikeEmail, normalizeMobile, passwordProblem, recoveryChannels, type Challenge } from '@/lib/auth-flow';
import { Button, Callout, Field, InlineError, Input, Tabs } from '@/components/ui';
import { AuthShell } from '@/components/auth-shell';
import { NewPasswordFields, OtpStep } from '@/components/otp';

type Via = 'email' | 'phone';

/**
 * Forgotten password, by a one-time code sent to the sign-in e-mail or the verified mobile. Every answer is the
 * same whether or not an account exists; the new password is saved together with the code, and the person then
 * signs in again (nobody is signed in from here).
 */
export default function ForgotPasswordPage() {
  const [via, setVia] = useState<Via>('email');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [doneRole, setDoneRole] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // Codes by SMS only when the server can send them (GET /auth/options); until it answers, e-mail only.
  const [channels, setChannels] = useState<Array<'email' | 'phone'>>(['email']);
  useEffect(() => {
    get<{ smsAvailable: boolean }>('/auth/options').then((o) => setChannels(recoveryChannels(o)), () => setChannels(['email']));
  }, []);

  async function requestCode(e: React.FormEvent) {
    e.preventDefault();
    const body = via === 'email' ? (looksLikeEmail(email) ? { email: email.trim() } : null) : normalizeMobile(phone) ? { phone: normalizeMobile(phone) } : null;
    if (!body) return setError(new Error(via === 'email' ? 'Enter the e-mail address you sign in with.' : 'Enter a 10-digit mobile number, or the full number with its country code.'));
    setBusy(true);
    setError(null);
    try {
      setChallenge(await post<Challenge>('/auth/password-reset/request-otp', body));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function confirm(code: string) {
    const problem = passwordProblem(pw, again);
    if (problem) throw new Error(problem);
    const r = await post<{ ok: true; role: string }>('/auth/password-reset/confirm-otp', { challengeToken: challenge!.challengeToken, code, newPassword: pw });
    setDoneRole(r.role);
  }

  if (doneRole)
    return (
      <AuthShell title="Password changed">
        <div className="space-y-4">
          <Callout tone="success">Your new password is saved. Every device that was signed in has been signed out.</Callout>
          {doneRole === 'EMPLOYEE' ? (
            <p className="text-sm text-gray-700">Open the TimeSync mobile app and sign in with your e-mail address and the new password.</p>
          ) : (
            <Link href="/login" className="block w-full rounded-md bg-accent-600 px-3.5 py-2 text-center text-sm font-semibold text-white hover:bg-accent-700">
              Back to sign in
            </Link>
          )}
        </div>
      </AuthShell>
    );

  if (challenge)
    return (
      <AuthShell title="Enter the code and a new password">
        <OtpStep
          generic
          challenge={challenge}
          onChallenge={setChallenge}
          onVerify={confirm}
          submitLabel="Save new password"
          extra={<NewPasswordFields value={pw} again={again} onChange={setPw} onAgain={setAgain} />}
          onBack={() => {
            setChallenge(null);
            setError(null);
          }}
          backLabel={via === 'email' ? 'Use a different address' : 'Use a different number'}
        />
        <p className="mt-6 border-t border-gray-100 pt-5 text-sm text-gray-600">
          No code? Check spam, wait a minute and resend, or try the other way (e-mail or mobile).
        </p>
      </AuthShell>
    );

  return (
    <AuthShell title="Forgot your password?" description="We will send a one-time code to choose a new password.">
      <form onSubmit={requestCode} className="space-y-4">
        {channels.includes('phone') && (
        <Tabs
          variant="segmented"
          label="Send the code to"
          value={via}
          onChange={(v) => {
            setVia(v);
            setError(null);
          }}
          tabs={[
            { value: 'email', label: 'E-mail' },
            { value: 'phone', label: 'Mobile number' },
          ]}
        />
        )}
        {via === 'email' ? (
          <Field label="Email">
            <Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
        ) : (
          <Field label="Mobile number" hint="The mobile number verified in your account. Indian numbers can be typed without +91.">
            <Input type="tel" autoComplete="tel" inputMode="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210" />
          </Field>
        )}
        <InlineError error={error} />
        <Button type="submit" variant="primary" className="w-full" loading={busy}>
          Send code
        </Button>
      </form>
      <p className="mt-6 border-t border-gray-100 pt-5 text-sm text-gray-600">
        Employees: after choosing a new password, sign in to the TimeSync mobile app.{' '}
        <Link href="/login" className="font-medium text-primary-600 underline underline-offset-2">Back to sign in</Link>
      </p>
    </AuthShell>
  );
}
