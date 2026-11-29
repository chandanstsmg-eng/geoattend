'use client';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import { ApiError, post } from '@/lib/api';
import {
  cleanOtp,
  codeLengthOf,
  cooldownUntil,
  formatCountdown,
  needsNewCode,
  otpComplete,
  otpMessage,
  otpProblem,
  passwordRules,
  passwordStrength,
  resendBlocked,
  resendAt,
  retryAfterSec,
  secondsLeft,
  type Challenge,
} from '@/lib/auth-flow';
import { Button, cx, Field, Input } from './ui';

/** Re-renders every second until `until` (epoch ms) has passed; returns the seconds left. */
export function useCountdown(until: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!until || until <= Date.now()) return;
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n >= until) clearInterval(t);
    }, 1000);
    return () => clearInterval(t);
  }, [until]);
  return secondsLeft(until, now);
}

/**
 * One field for the six-digit code. Browsers and phones offer the code from the message
 * (autocomplete="one-time-code"); pasting "123 456" or the whole message works too.
 */
export function OtpInput({ value, onChange, invalid, autoFocus = true, disabled, length = 6, label }: { value: string; onChange: (v: string) => void; invalid?: boolean; autoFocus?: boolean; disabled?: boolean; length?: number; label?: string }) {
  return (
    <Field label={label ?? `${length}-digit code`}>
      <Input
        name="one-time-code"
        autoComplete="one-time-code"
        inputMode="numeric"
        pattern={`[0-9]{${length}}`}
        maxLength={length * 2}
        autoFocus={autoFocus}
        disabled={disabled}
        value={value}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(cleanOtp(e.target.value, length))}
        onPaste={(e) => {
          e.preventDefault();
          onChange(cleanOtp(e.clipboardData.getData('text'), length));
        }}
        placeholder={'•'.repeat(length)}
        className="h-12 text-center font-mono text-2xl tracking-[0.5em] sm:h-12 sm:text-2xl"
      />
    </Field>
  );
}

/**
 * The "enter the code" step shared by sign-up, sign-in, password reset and the account changes.
 * `onVerify` gets the code; when it throws an ApiError the matching OTP message is shown (expired / locked /
 * wrong with attempts left). Resend asks POST /otp/resend and replaces the challenge.
 */
export function OtpStep({
  challenge,
  onChallenge,
  onVerify,
  submitLabel = 'Verify',
  intro,
  extra,
  onBack,
  backLabel = 'Use a different address',
  generic = false,
}: {
  challenge: Challenge;
  onChallenge: (c: Challenge) => void;
  onVerify: (code: string) => Promise<void>;
  submitLabel?: string;
  /** Replaces the default "We sent a code to …" line. */
  intro?: ReactNode;
  /** More fields shown above the button (the new password in a reset). */
  extra?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
  /** Public flows: say "If an account uses …" so the screen does not confirm the account. */
  generic?: boolean;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [until, setUntil] = useState(() => resendAt(challenge.resendAfter, Date.now()));
  const left = useCountdown(until);
  const msgId = useId();
  const len = codeLengthOf(challenge);
  const stale = error instanceof ApiError && needsNewCode(error);
  const blocked = error instanceof ApiError && resendBlocked(error);

  useEffect(() => setUntil(resendAt(challenge.resendAfter, Date.now())), [challenge.challengeToken, challenge.resendAfter]);

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (!otpComplete(code, len)) return setError(new Error(`Enter the ${len} digits from the message.`));
    setBusy(true);
    setError(null);
    try {
      await onVerify(code);
    } catch (err) {
      setError(err);
      if (err instanceof ApiError && otpProblem(err) === 'wrong') setCode('');
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setResending(true);
    setError(null);
    setResent(false);
    try {
      const c = await post<Challenge>('/auth/otp/resend', { challengeToken: challenge.challengeToken });
      onChallenge(c);
      setCode('');
      setResent(true);
    } catch (err) {
      if (err instanceof ApiError && otpProblem(err) === 'cooldown') setUntil(cooldownUntil(retryAfterSec(err), Date.now()));
      setError(err);
    } finally {
      setResending(false);
    }
  }

  const how = challenge.channel === 'SMS' ? 'text message' : 'e-mail';
  const message = error instanceof ApiError ? otpMessage(error) : error instanceof Error ? error.message : null;

  return (
    <form onSubmit={verify} className="space-y-4" noValidate>
      <div className="text-sm text-gray-700" id={msgId}>
        {intro ??
          (generic ? (
            <>If an account uses <strong className="font-semibold text-gray-900">{challenge.destination}</strong>, we sent a {len}-digit code to it by {how}. It works for 5 minutes.</>
          ) : (
            <>We sent a {len}-digit code by {how} to <strong className="font-semibold text-gray-900">{challenge.destination}</strong>. It works for 5 minutes.</>
          ))}
      </div>
      <OtpInput value={code} onChange={setCode} invalid={!!message} disabled={stale} length={len} />
      {extra}
      {message && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {message}
        </p>
      )}
      {resent && !message && (
        <p role="status" className="rounded-md border border-teal-200 bg-teal-50 px-3 py-2 text-sm text-teal-900">
          A new code is on its way. Earlier codes no longer work.
        </p>
      )}
      <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={stale}>
        {submitLabel}
      </Button>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span aria-live="polite">
          {blocked ? (
            <span className="text-gray-500">New codes can be sent again in an hour.</span>
          ) : left > 0 ? (
            <span className="text-gray-500">Resend code in {formatCountdown(left)}</span>
          ) : (
            <button type="button" onClick={resend} disabled={resending} className="font-medium text-primary-600 underline underline-offset-2 disabled:opacity-50">
              {resending ? 'Sending…' : stale ? 'Send a new code' : 'Resend code'}
            </button>
          )}
        </span>
        {onBack && (
          <button type="button" onClick={onBack} className="font-medium text-gray-600 underline underline-offset-2 hover:text-gray-900">
            {backLabel}
          </button>
        )}
      </div>
    </form>
  );
}

const STRENGTH = [
  { label: 'Too weak', cls: 'bg-red-500', w: 'w-1/4' },
  { label: 'Fair', cls: 'bg-amber-500', w: 'w-2/4' },
  { label: 'Good', cls: 'bg-teal-500', w: 'w-3/4' },
  { label: 'Strong', cls: 'bg-teal-600', w: 'w-full' },
];

/** A new password and its repeat, with the rules ticked off as they are met. */
export function NewPasswordFields({ value, again, onChange, onAgain, label = 'New password' }: { value: string; again: string; onChange: (v: string) => void; onAgain: (v: string) => void; label?: string }) {
  const rules = passwordRules(value);
  const s = STRENGTH[passwordStrength(value)]!;
  const mismatch = again.length > 0 && again !== value;
  return (
    <div className="space-y-3">
      <Field label={label}>
        <Input type="password" autoComplete="new-password" required minLength={10} value={value} onChange={(e) => onChange(e.target.value)} />
      </Field>
      <div aria-live="polite">
        <div className="flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-gray-100" aria-hidden>
            <div className={cx('h-full rounded-full transition-all', value ? s.cls : 'bg-transparent', value ? s.w : 'w-0')} />
          </div>
          {value && <span className="w-16 text-right text-xs text-gray-600">{s.label}</span>}
        </div>
        <ul className="mt-2 space-y-1 text-xs">
          {rules.map((r) => (
            <li key={r.id} className={cx('flex items-center gap-1.5', r.ok ? 'text-teal-800' : 'text-gray-600')}>
              {r.ok ? <Check className="h-3.5 w-3.5" aria-hidden /> : <X className="h-3.5 w-3.5 text-gray-400" aria-hidden />}
              {r.label}
              <span className="sr-only">{r.ok ? ' — done' : ' — not yet'}</span>
            </li>
          ))}
        </ul>
      </div>
      <Field label={`${label} again`} error={mismatch ? 'The two passwords are not the same.' : undefined}>
        <Input type="password" autoComplete="new-password" required value={again} onChange={(e) => onAgain(e.target.value)} />
      </Field>
    </div>
  );
}
