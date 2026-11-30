/** Forgotten password, by a one-time code sent to the work e-mail or the verified mobile. Ends with "sign in again". */
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../components/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { ApiError, api } from '../lib/api/client';
import { looksLikeEmail, normalizeMobile, otpMessage, passwordProblem, recoveryChannels, type Challenge } from '../lib/auth-flow';
import { colors, font, radius, space } from '../lib/theme';
import { Banner, Body, Button, Card, Field, Gap, H2, Muted } from '../components/ui';
import { NewPassword, OtpStep } from '../components/otp';

type Via = 'email' | 'phone';

export default function ForgotPasswordScreen() {
  const [via, setVia] = useState<Via>('email');
  // Codes by text message only when the server can send them (GET /auth/options); until it answers, e-mail only.
  const [channels, setChannels] = useState<Via[]>(['email']);
  useEffect(() => {
    api<{ smsAvailable: boolean }>('/auth/options', { auth: false }).then((o) => setChannels(recoveryChannels(o)), () => setChannels(['email']));
  }, []);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const back = () => (router.canGoBack() ? router.back() : router.replace('/login'));

  const requestCode = async () => {
    const body = via === 'email' ? (looksLikeEmail(email) ? { email: email.trim() } : null) : normalizeMobile(phone) ? { phone: normalizeMobile(phone) } : null;
    if (!body) return setError(via === 'email' ? 'Enter your work e-mail address.' : 'Enter your 10-digit mobile number.');
    setBusy(true);
    setError(null);
    try {
      setChallenge(await api<Challenge>('/auth/password-reset/request-otp', { method: 'POST', body, auth: false }));
    } catch (e) {
      setError(e instanceof ApiError ? (e.isNetwork ? e.message : otpMessage(e)) : 'Could not send a code. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (code: string) => {
    const problem = passwordProblem(pw, again);
    if (problem) throw new Error(problem);
    await api('/auth/password-reset/confirm-otp', { method: 'POST', body: { challengeToken: challenge!.challengeToken, code, newPassword: pw }, auth: false });
    setDone(true);
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy }} edges={['top', 'bottom']}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.wrap} keyboardShouldPersistTaps="handled">
          <Text style={s.title} accessibilityRole="header">
            {done ? 'Password changed' : challenge ? 'Enter the code' : 'Forgot your password?'}
          </Text>
          <Card>
            {done ? (
              <>
                <Banner tone="success" title="Your new password is saved" message="Every phone and browser that was signed in has been signed out. Sign in again with the new password." />
                <Gap size={space.sm} />
                <Button title="Back to sign in" onPress={() => router.replace('/login')} />
              </>
            ) : challenge ? (
              <OtpStep
                generic
                auth={false}
                challenge={challenge}
                onChallenge={setChallenge}
                onVerify={confirm}
                submitLabel="Save new password"
                extra={<NewPassword value={pw} again={again} onChange={setPw} onAgain={setAgain} />}
                onBack={() => setChallenge(null)}
                backLabel={via === 'email' ? 'Use a different address' : 'Use a different number'}
              />
            ) : (
              <>
                {channels.length > 1 ? (
                <>
                <H2>Send the code to</H2>
                <View style={s.segment} accessibilityRole="radiogroup">
                  {channels.map((v) => (
                    <Text
                      key={v}
                      onPress={() => {
                        setVia(v);
                        setError(null);
                      }}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: via === v }}
                      style={[s.segItem, via === v && s.segOn]}
                    >
                      {v === 'email' ? 'E-mail' : 'Mobile number'}
                    </Text>
                  ))}
                </View>
                <Gap size={space.md} />
                </>
                ) : null}
                {via === 'email' ? (
                  <Field label="Work email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="username" placeholder="name@company.com" />
                ) : (
                  <>
                    <Field label="Mobile number" value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" placeholder="98765 43210" />
                    <Muted>Only a mobile number verified in your account works. Add one under Account → Sign-in & security.</Muted>
                    <Gap size={space.sm} />
                  </>
                )}
                {error ? (
                  <Text style={s.error} accessibilityLiveRegion="polite">
                    {error}
                  </Text>
                ) : null}
                <Body>We send a one-time code to choose a new password.</Body>
                <Gap size={space.sm} />
                <Button title="Send code" onPress={requestCode} loading={busy} />
              </>
            )}
            {!done ? (
              <>
                <Gap size={space.sm} />
                <Button title="Back to sign in" variant="ghost" onPress={back} disabled={busy} />
              </>
            ) : null}
          </Card>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  wrap: { flexGrow: 1, justifyContent: 'center', padding: space.lg, gap: space.lg },
  title: { color: colors.white, fontSize: font.xl, fontWeight: '700', textAlign: 'center' },
  error: { color: colors.danger, fontSize: font.sm, marginBottom: space.sm },
  segment: { flexDirection: 'row', borderWidth: 1, borderColor: colors.navy, borderRadius: radius.md, overflow: 'hidden', marginTop: space.sm },
  segItem: { flex: 1, textAlign: 'center', paddingVertical: 12, fontSize: font.md, color: colors.navy, fontWeight: '600' },
  segOn: { backgroundColor: colors.navy, color: colors.white },
});
