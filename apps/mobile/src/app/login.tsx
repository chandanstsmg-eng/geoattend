import { useEffect, useState } from 'react';
import { router } from 'expo-router';
import { Image, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApiError } from '../lib/api/client';
import type { Challenge } from '../lib/auth-flow';
import { OtpStep } from '../components/otp';
import { useAuth } from '../lib/auth';
import { API_URL, API_URL_CONFIGURED } from '../lib/config';
import { useTrackingSnapshot } from '../lib/hooks';
import { reloadOutbox } from '../lib/sync/outbox';
import { reloadSnapshot } from '../lib/tracking/store';
import { colors, font, space } from '../lib/theme';
import { Banner, Button, Card, Field, Gap, Muted } from '../components/ui';

function loginMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.isNetwork) return `${err.message}\n(Server: ${API_URL || 'not configured'})`;
    if (err.code === 'WRONG_APP') return err.message;
    if (err.code === 'ACCOUNT_LOCKED' || err.code === 'RATE_LIMITED' || err.code.startsWith('DEVICE_')) return err.message;
    if (err.code === 'VALIDATION_FAILED' || err.status === 400) return 'Enter a valid email address and your password.';
    return err.message;
  }
  return 'Sign-in failed. Please try again.';
}

export default function LoginScreen() {
  const { signIn, verifyLoginOtp, notice } = useAuth();
  const snap = useTrackingSnapshot();
  useEffect(() => {
    void reloadSnapshot();
    void reloadOutbox();
  }, []);
  const saved = snap.queueLength + snap.events.filter((e) => e.status === 'PENDING').length;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The company asks for a code after the password: nothing is signed in until it is verified.
  const [challenge, setChallenge] = useState<Challenge | null>(null);

  const submit = async () => {
    if (!email.trim() || !password) {
      setError('Enter your work email and password.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await signIn(email, password);
      if (r?.otp) {
        setChallenge(r.otp);
        setPassword('');
      }
    } catch (e) {
      setError(loginMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy }} edges={['top', 'bottom']}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.wrap} keyboardShouldPersistTaps="handled">
          <View style={s.brand}>
            {/* The white TimeSync logo (brand/png/timesync-logo-white@4x.png) on the navy screen. */}
            <Image source={require('../../assets/logo-white.png')} style={s.logo} resizeMode="contain" accessible accessibilityRole="header" accessibilityLabel="TimeSync" />
            <Text style={s.subtitle}>Employee attendance</Text>
          </View>
          <Card>
            {notice ? <Banner tone="warning" title={notice} /> : null}
            {saved ? <Banner tone="info" title={`${saved} saved item${saved === 1 ? ' is' : 's are'} waiting on this phone`} message="They are sent after you sign in." /> : null}
            {!API_URL_CONFIGURED ? (
              <Banner tone="danger" title="Server address not configured" message="Set EXPO_PUBLIC_API_URL in apps/mobile/.env to your API (LAN IP for development) and restart Metro." />
            ) : null}
            {challenge ? (
              <OtpStep
                auth={false}
                challenge={challenge}
                onChallenge={setChallenge}
                submitLabel="Sign in"
                intro={`Your company asks for a code at every sign-in. We sent a ${challenge.codeLength ?? 6}-digit code by ${challenge.channel === 'SMS' ? 'text message' : 'e-mail'} to ${challenge.destination}. It works for 5 minutes.`}
                onVerify={(code) => verifyLoginOtp(challenge.challengeToken, code)}
                onBack={() => setChallenge(null)}
                backLabel="Start again"
              />
            ) : (
              <>
                <Field label="Work email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="username" placeholder="name@company.com" />
                <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" textContentType="password" onSubmitEditing={submit} returnKeyType="go" />
                {error ? <Text style={s.error} accessibilityLiveRegion="polite">{error}</Text> : null}
                <Button title="Sign in" onPress={submit} loading={busy} />
                <Gap size={space.sm} />
                <Button title="Forgot password?" variant="ghost" onPress={() => router.push('/forgot-password')} disabled={busy} accessibilityHint="Get a code by e-mail or text message to choose a new password" />
                <Muted center>Administrators sign in to the web dashboard.</Muted>
              </>
            )}
          </Card>
          <Text style={s.footer}>Location is only collected during a shift you start.</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  wrap: { flexGrow: 1, justifyContent: 'center', padding: space.lg, gap: space.lg },
  brand: { alignItems: 'center', gap: 4, marginBottom: space.md },
  logo: { width: 224, height: 56, marginBottom: space.xs },
  subtitle: { color: '#C7CCE0', fontSize: font.md },
  error: { color: colors.danger, fontSize: font.sm, marginBottom: space.sm },
  footer: { color: '#C7CCE0', textAlign: 'center', fontSize: font.sm },
});
