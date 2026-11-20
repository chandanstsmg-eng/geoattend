import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApiError, api } from '../lib/api/client';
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
  const { signIn, notice } = useAuth();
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
  // "Forgot password?": the same one-time e-mailed link as the web sign-in page (POST /auth/forgot-password).
  const [forgot, setForgot] = useState(false);
  const [sent, setSent] = useState<string | null>(null);

  const requestReset = async () => {
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError('Enter your work email address.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ message: string }>('/auth/forgot-password', { method: 'POST', body: { email: email.trim() }, auth: false });
      setSent(r.message);
    } catch (e) {
      setError(e instanceof ApiError && (e.isNetwork || e.code === 'RATE_LIMITED') ? loginMessage(e) : 'Could not ask for a reset link. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const showForgot = (on: boolean) => {
    setForgot(on);
    setSent(null);
    setError(null);
  };

  const submit = async () => {
    if (!email.trim() || !password) {
      setError('Enter your work email and password.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await signIn(email, password);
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
            <View style={s.logo}>
              <Text style={s.logoText}>GA</Text>
            </View>
            <Text style={s.title}>GeoAttend</Text>
            <Text style={s.subtitle}>Employee attendance</Text>
          </View>
          <Card>
            {notice ? <Banner tone="warning" title={notice} /> : null}
            {saved ? <Banner tone="info" title={`${saved} saved item${saved === 1 ? ' is' : 's are'} waiting on this phone`} message="They are sent after you sign in." /> : null}
            {!API_URL_CONFIGURED ? (
              <Banner tone="danger" title="Server address not configured" message="Set EXPO_PUBLIC_API_URL in apps/mobile/.env to your API (LAN IP for development) and restart Metro." />
            ) : null}
            <Field label="Work email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="username" placeholder="name@company.com" />
            {forgot ? (
              <>
                {sent ? (
                  <Banner tone="success" title="Check your e-mail" message={`${sent} Open the link on this phone or any computer, choose a new password, then come back here and sign in.`} />
                ) : (
                  <Muted>We will e-mail you a one-time link to choose a new password.</Muted>
                )}
                <Gap size={space.sm} />
                {error ? <Text style={s.error} accessibilityLiveRegion="polite">{error}</Text> : null}
                {sent ? null : <Button title="Send reset link" onPress={requestReset} loading={busy} />}
                <Gap size={space.sm} />
                <Button title="Back to sign in" variant="ghost" onPress={() => showForgot(false)} disabled={busy} />
              </>
            ) : (
              <>
                <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" textContentType="password" onSubmitEditing={submit} returnKeyType="go" />
                {error ? <Text style={s.error} accessibilityLiveRegion="polite">{error}</Text> : null}
                <Button title="Sign in" onPress={submit} loading={busy} />
                <Gap size={space.sm} />
                <Button title="Forgot password?" variant="ghost" onPress={() => showForgot(true)} disabled={busy} accessibilityHint="E-mails you a link to choose a new password" />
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
  logo: { width: 64, height: 64, borderRadius: 16, backgroundColor: colors.orange, alignItems: 'center', justifyContent: 'center', marginBottom: space.sm },
  logoText: { color: colors.white, fontSize: 24, fontWeight: '800' },
  title: { color: colors.white, fontSize: font.xxl, fontWeight: '800' },
  subtitle: { color: '#C7CCE0', fontSize: font.md },
  error: { color: colors.danger, fontSize: font.sm, marginBottom: space.sm },
  footer: { color: '#C7CCE0', textAlign: 'center', fontSize: font.sm },
});
