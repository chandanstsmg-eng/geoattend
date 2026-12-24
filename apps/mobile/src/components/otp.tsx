/** The "enter the code" step and the new-password rules, shared by sign-in, password reset and account changes. */
import { useEffect, useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Text } from './text';
import { ApiError, api } from '../lib/api/client';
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
  resendBlocked,
  resendAt,
  retryAfterSec,
  secondsLeft,
  type Challenge,
} from '../lib/auth-flow';
import { colors, font, radius, space } from '../lib/theme';
import { Banner, Body, Button, Field, Gap } from './ui';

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

/** One field for the code. iOS offers the code from Messages/Mail (oneTimeCode); Android offers it from the SMS (sms-otp). */
export function OtpField({ value, onChange, disabled, invalid, length = 6 }: { value: string; onChange: (v: string) => void; disabled?: boolean; invalid?: boolean; length?: number }) {
  return (
    <View style={{ marginBottom: space.md }}>
      <Text style={s.label}>{`${length}-digit code`}</Text>
      <TextInput
        value={value}
        onChangeText={(t) => onChange(cleanOtp(t, length))}
        editable={!disabled}
        autoFocus
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete={Platform.OS === 'android' ? 'sms-otp' : 'one-time-code'}
        maxLength={length * 2}
        accessibilityLabel={`${length}-digit code`}
        placeholder={'•'.repeat(length)}
        placeholderTextColor={colors.textFaint}
        style={[s.code, invalid ? { borderColor: colors.danger } : null, disabled ? { opacity: 0.5 } : null]}
      />
    </View>
  );
}

/**
 * Code entry with "Resend code" after a countdown. `onVerify` throws an ApiError on a bad code: the matching message is
 * shown (wrong with tries left, expired, locked → "Send a new code"). `generic` keeps public flows from confirming
 * that an account exists.
 */
export function OtpStep({
  challenge,
  onChallenge,
  onVerify,
  submitLabel = 'Verify',
  intro,
  extra,
  onBack,
  backLabel = 'Back',
  generic = false,
  auth = true,
}: {
  challenge: Challenge;
  onChallenge: (c: Challenge) => void;
  onVerify: (code: string) => Promise<void>;
  submitLabel?: string;
  intro?: string;
  extra?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
  generic?: boolean;
  /** false on the signed-out screens (the resend call is public). */
  auth?: boolean;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [until, setUntil] = useState(() => resendAt(challenge.resendAfter, Date.now()));
  const left = useCountdown(until);
  useEffect(() => setUntil(resendAt(challenge.resendAfter, Date.now())), [challenge.challengeToken, challenge.resendAfter]);
  const len = codeLengthOf(challenge);
  const stale = error instanceof ApiError && needsNewCode(error);
  const blocked = error instanceof ApiError && resendBlocked(error);

  const verify = async () => {
    if (!otpComplete(code, len)) return setError(new Error(`Enter the ${len} digits from the message.`));
    setBusy(true);
    setError(null);
    try {
      await onVerify(code);
    } catch (e) {
      setError(e);
      if (e instanceof ApiError && otpProblem(e) === 'wrong') setCode('');
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setResending(true);
    setError(null);
    setResent(false);
    try {
      const c = await api<Challenge>('/auth/otp/resend', { method: 'POST', body: { challengeToken: challenge.challengeToken }, auth });
      onChallenge(c);
      setCode('');
      setResent(true);
    } catch (e) {
      if (e instanceof ApiError && otpProblem(e) === 'cooldown') setUntil(cooldownUntil(retryAfterSec(e), Date.now()));
      setError(e);
    } finally {
      setResending(false);
    }
  };

  const how = challenge.channel === 'SMS' ? 'text message' : 'e-mail';
  const message = error instanceof ApiError ? (error.isNetwork ? error.message : otpMessage(error)) : error instanceof Error ? error.message : null;

  return (
    <View>
      <Body>
        {intro ??
          (generic
            ? `If an account uses ${challenge.destination}, we sent a ${len}-digit code to it by ${how}. It works for 5 minutes.`
            : `We sent a ${len}-digit code by ${how} to ${challenge.destination}. It works for 5 minutes.`)}
      </Body>
      <Gap size={space.sm} />
      <OtpField value={code} onChange={setCode} disabled={stale} invalid={!!message} length={len} />
      {extra}
      {message ? (
        <Text style={s.error} accessibilityLiveRegion="polite">
          {message}
        </Text>
      ) : null}
      {resent && !message ? <Banner tone="success" title="A new code is on its way" message="Earlier codes no longer work." /> : null}
      <Button title={submitLabel} onPress={verify} loading={busy} disabled={stale} />
      <Gap size={space.sm} />
      {blocked ? (
        <Text style={s.wait}>New codes can be sent again in an hour.</Text>
      ) : left > 0 ? (
        <Text style={s.wait} accessibilityLiveRegion="polite">
          Resend code in {formatCountdown(left)}
        </Text>
      ) : (
        <Button title={resending ? 'Sending…' : stale ? 'Send a new code' : 'Resend code'} variant="secondary" onPress={resend} loading={resending} />
      )}
      {onBack ? (
        <>
          <Gap size={space.sm} />
          <Button title={backLabel} variant="ghost" onPress={onBack} disabled={busy} />
        </>
      ) : null}
    </View>
  );
}

/** New password, its repeat, and the rules ticked off as they are met (the API's rule: 10+ characters, letters and numbers). */
export function NewPassword({ value, again, onChange, onAgain }: { value: string; again: string; onChange: (v: string) => void; onAgain: (v: string) => void }) {
  const rules = passwordRules(value);
  return (
    <View>
      <Field label="New password" value={value} onChangeText={onChange} secureTextEntry autoComplete="new-password" textContentType="newPassword" />
      <View style={{ marginTop: -space.sm, marginBottom: space.md }} accessible accessibilityLabel={rules.map((r) => `${r.label}: ${r.ok ? 'done' : 'not yet'}`).join('. ')}>
        {rules.map((r) => (
          <Text key={r.id} style={[s.rule, { color: r.ok ? colors.success : colors.textMuted }]}>
            {r.ok ? '✓' : '○'} {r.label}
          </Text>
        ))}
      </View>
      <Field label="New password again" value={again} onChangeText={onAgain} secureTextEntry autoComplete="new-password" textContentType="newPassword" error={again && again !== value ? 'The two passwords are not the same.' : null} />
    </View>
  );
}

/** A plain text link-style button. */
export function TextLink({ title, onPress }: { title: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={8}>
      <Text style={s.link}>{title}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  label: { fontSize: font.sm, fontWeight: '600', color: colors.text, marginBottom: 6 },
  code: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.white,
    paddingVertical: 12,
    fontSize: 28,
    letterSpacing: 10,
    textAlign: 'center',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  error: { color: colors.danger, fontSize: font.sm, marginBottom: space.sm },
  wait: { color: colors.textMuted, fontSize: font.sm, textAlign: 'center', paddingVertical: 10 },
  rule: { fontSize: font.sm, lineHeight: 20 },
  link: { color: colors.navy, fontSize: font.sm, fontWeight: '600', textDecorationLine: 'underline' },
});
