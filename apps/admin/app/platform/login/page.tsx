'use client';
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, ppost, type LoginResult } from '@/lib/platform-api';
import { secondFactorInput } from '@/lib/platform-status';
import { safeNext } from '@/lib/safe-next';
import { Button, Callout, Field, InlineError, Input } from '@/components/ui';
import { AuthShell } from '@/components/auth-shell';
import { ProductOfDhishaai } from '@/components/dhishaai';
import { CodeInput } from '@/components/platform-two-factor';

function Form() {
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Second step: the ticket from the password step, and whether a recovery code is typed instead of the app's code.
  const [challenge, setChallenge] = useState<string | null>(null);
  const [mode, setMode] = useState<'code' | 'recovery'>('code');
  const [code, setCode] = useState('');

  const done = () => {
    qc.clear(); // nothing cached for an earlier sign-in in this tab may show
    router.replace(safeNext(params.get('next'), '/platform', '/platform'));
  };
  /** The ticket is gone (expired, used up, or the account locked): start again from the password. */
  const backToPassword = (message: string | null) => {
    setChallenge(null);
    setCode('');
    setMode('code');
    setPassword('');
    setError(null);
    setNotice(message);
  };

  async function submitPassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await ppost<LoginResult>('/auth/login', { email, password });
      if (r.twoFactorRequired) {
        setChallenge(r.challenge);
        setCode('');
      } else done();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e: React.FormEvent) {
    e.preventDefault();
    const input = secondFactorInput(code, mode);
    if (!input) {
      setError(new Error(mode === 'code' ? 'Enter the 6-digit code from your authenticator app.' : 'Enter one of your recovery codes as written (10 to 20 characters).'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await ppost('/auth/login/verify', { challenge, ...input });
      done();
    } catch (err) {
      const left = err instanceof ApiError ? (err.details as { attemptsLeft?: number } | undefined)?.attemptsLeft : undefined;
      if (err instanceof ApiError && (err.code === 'CHALLENGE_EXPIRED' || err.code === 'ACCOUNT_LOCKED')) backToPassword(err.message);
      else if (left === 0) backToPassword('Too many wrong codes. Sign in again with your password.');
      else {
        setError(left !== undefined && err instanceof Error ? new Error(`${err.message} ${left} attempt${left === 1 ? '' : 's'} left.`) : err);
        setCode('');
      }
    } finally {
      setBusy(false);
    }
  }

  if (challenge) {
    return (
      <form onSubmit={submitCode} className="space-y-4" aria-label="Two-step sign-in">
        <p className="text-sm text-gray-600">
          {mode === 'code' ? 'Open your authenticator app and enter the 6-digit code for TimeSync platform.' : 'Enter one of the recovery codes you saved when you set up two-step sign-in. Each code works once.'}
        </p>
        {mode === 'code' ? (
          <Field label="Authenticator code">
            <CodeInput value={code} onChange={setCode} autoFocus />
          </Field>
        ) : (
          <Field label="Recovery code">
            <Input autoComplete="off" autoCapitalize="none" spellCheck={false} required minLength={10} maxLength={20} autoFocus className="font-mono" value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
        )}
        <InlineError error={error} />
        <Button type="submit" variant="primary" className="w-full" loading={busy}>
          Verify and sign in
        </Button>
        <div className="flex flex-wrap justify-between gap-2 text-sm">
          <button type="button" className="min-h-8 text-primary-700 underline-offset-2 hover:underline" onClick={() => { setMode(mode === 'code' ? 'recovery' : 'code'); setCode(''); setError(null); }}>
            {mode === 'code' ? 'Use a recovery code instead' : 'Use the authenticator code instead'}
          </button>
          <button type="button" className="min-h-8 text-gray-600 underline-offset-2 hover:underline" onClick={() => backToPassword(null)}>
            Back
          </button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={submitPassword} className="space-y-4">
      {notice && <Callout tone="warning">{notice}</Callout>}
      <Field label="Email">
        <Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label="Password">
        <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <InlineError error={error} />
      <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!ready}>
        Sign in
      </Button>
    </form>
  );
}

export default function PlatformLoginPage() {
  return (
    <AuthShell title="TimeSync platform" description="For TimeSync’s own administrators. Company owners and supervisors sign in on the main sign-in page.">
      <Suspense>
        <Form />
      </Suspense>
      <ProductOfDhishaai className="mt-6 border-t border-gray-100 pt-5" />
    </AuthShell>
  );
}
