'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { Lockup } from '@/components/brand';
import { post } from '@/lib/api';
import { looksLikeEmail, passwordProblem, type Challenge } from '@/lib/auth-flow';
import { NewPasswordFields, OtpStep } from '@/components/otp';
import { Button, Field, InlineError, Input } from '@/components/ui';

const POINTS = ['Attendance only at your workplace, verified by GPS', 'Works on your staff’s own phones', 'Live map, alerts, leave and monthly reports'];

export default function SignupPage() {
  const router = useRouter();
  const qc = useQueryClient();
  // Until the page has loaded its script, a tap would reload the form and lose what was typed.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [f, setF] = useState({ companyName: '', fullName: '', email: '', phone: '', password: '' });
  const [again, setAgain] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // Step 2: the code e-mailed to the owner's address. The company is created only once it is verified.
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  async function requestCode(e: React.FormEvent) {
    e.preventDefault();
    if (!looksLikeEmail(f.email)) return setError(new Error('Enter a valid e-mail address.'));
    const problem = passwordProblem(f.password, again);
    if (problem) return setError(new Error(problem));
    setBusy(true);
    setError(null);
    try {
      setChallenge(await post<Challenge>('/auth/signup/request-otp', { email: f.email.trim() }));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function create(code: string) {
    await post('/auth/signup', { ...f, email: f.email.trim(), phone: f.phone || undefined, otp: { challengeToken: challenge!.challengeToken, code } });
    qc.clear(); // the new company must not see anything cached for an earlier sign-in in this tab
    router.replace('/?welcome=1');
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-navy-900 px-4 py-8">
      <div className="grid w-full max-w-4xl overflow-hidden rounded-xl bg-white shadow-2xl md:grid-cols-[1fr_1.1fr]">
        <div className="hidden flex-col justify-between bg-navy-800 p-8 text-white md:flex">
          <div>
            <Lockup inverse size="lg" />
            <h2 className="mt-6 text-2xl font-bold leading-snug">Set up attendance for your business in a few minutes.</h2>
            <ul className="mt-6 space-y-3 text-sm text-navy-100">
              {POINTS.map((p) => (
                <li key={p} className="flex gap-2">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent-200" aria-hidden /> {p}
                </li>
              ))}
            </ul>
          </div>
          <p className="text-xs text-navy-100/70">Your company’s data is kept separate from every other company’s.</p>
        </div>

        <div className="p-6 sm:p-8">
          {challenge ? (
            <>
              <h1 className="text-xl font-semibold text-gray-900">Confirm your e-mail address</h1>
              <p className="mt-1 text-sm text-gray-600">Step 2 of 2. Your company account is created once the address is confirmed.</p>
              <div className="mt-6">
                <OtpStep
                  challenge={challenge}
                  onChallenge={setChallenge}
                  onVerify={create}
                  submitLabel="Confirm and create account"
                  intro={
                    <>
                      We sent a {challenge.codeLength ?? 6}-digit code to <strong className="font-semibold text-gray-900">{f.email.trim()}</strong>. It works for 5 minutes. If this address already has an iamin365 account, we sent it a note instead: sign in, or reset your password.
                    </>
                  }
                  onBack={() => setChallenge(null)}
                  backLabel="Change details"
                />
              </div>
            </>
          ) : (
            <>
              <h1 className="text-xl font-semibold text-gray-900">Create your company account</h1>
              <p className="mt-1 text-sm text-gray-600">You will be the administrator. We will e-mail you a code to confirm your address.</p>
              <form onSubmit={requestCode} className="mt-6 space-y-4">
                <Field label="Business name"><Input required minLength={2} autoComplete="organization" value={f.companyName} onChange={set('companyName')} placeholder="e.g. Sri Lakshmi Textiles" /></Field>
                <Field label="Your name"><Input required autoComplete="name" value={f.fullName} onChange={set('fullName')} /></Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Email (you sign in with this)"><Input required type="email" autoComplete="email" value={f.email} onChange={set('email')} /></Field>
                  <Field label="Mobile (optional)"><Input type="tel" autoComplete="tel" value={f.phone} onChange={set('phone')} /></Field>
                </div>
                <NewPasswordFields label="Password" value={f.password} again={again} onChange={(v) => setF({ ...f, password: v })} onAgain={setAgain} />
                <InlineError error={error} />
                <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!ready}>Continue</Button>
              </form>
            </>
          )}
          <p className="mt-6 text-center text-sm text-gray-600">
            Already have an account? <Link href="/login" className="font-medium text-primary-700 underline">Sign in</Link>
          </p>
        </div>
      </div>
    </main>
  );
}
