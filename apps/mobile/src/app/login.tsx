import { useEffect, useState } from 'react';
import { router } from 'expo-router';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowRight, Lock, Mail, ShieldCheck } from 'lucide-react-native';
import { Text } from '../components/text';
import { ApiError } from '../lib/api/client';
import type { Challenge } from '../lib/auth-flow';
import { OtpStep } from '../components/otp';
import { useAuth } from '../lib/auth';
import { API_URL, API_URL_CONFIGURED } from '../lib/config';
import { haptic } from '../lib/feedback';
import { useTrackingSnapshot } from '../lib/hooks';
import { reloadOutbox } from '../lib/sync/outbox';
import { reloadSnapshot } from '../lib/tracking/store';
import { colors, GUTTER, radius, space, type } from '../lib/theme';
import { Logo } from '../components/brand';
import { FadeIn } from '../components/motion';
import { Banner, Button, Field } from '../components/ui';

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
  const insets = useSafeAreaInsets();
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
      haptic.warning();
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
      haptic.error();
      setError(loginMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={st.root}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled" bounces={false} showsVerticalScrollIndicator={false}>
          <View style={[st.hero, { paddingTop: insets.top + space.xxl }]}>
            <FadeIn>
              <Logo width={168} onDark />
            </FadeIn>
            <FadeIn index={1} style={{ gap: space.sm }}>
              <Text style={st.title} accessibilityRole="header">
                {challenge ? 'One more step' : 'Welcome back'}
              </Text>
              <Text style={st.lede}>{challenge ? 'Enter the code we just sent you.' : 'Sign in with the work email your company gave you.'}</Text>
            </FadeIn>
          </View>

          <FadeIn index={2} from={28} style={[st.sheet, { paddingBottom: Math.max(insets.bottom, space.lg) + space.md }]}>
            <View style={{ gap: space.md }}>
              {notice ? <Banner tone="warning" title={notice} /> : null}
              {saved ? <Banner tone="info" title={`${saved} saved item${saved === 1 ? ' is' : 's are'} waiting on this phone`} message="They are sent after you sign in." /> : null}
              {!API_URL_CONFIGURED ? <Banner tone="danger" title="Server address not configured" message="Set EXPO_PUBLIC_API_URL in apps/mobile/.env to your API (LAN IP for development) and restart Metro." /> : null}
            </View>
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
              <View>
                <Field
                  label="Work email"
                  icon={Mail}
                  value={email}
                  onChangeText={(v) => {
                    setEmail(v);
                    if (error) setError(null);
                  }}
                  autoCapitalize="none"
                  autoComplete="email"
                  keyboardType="email-address"
                  textContentType="username"
                  placeholder="name@company.com"
                  returnKeyType="next"
                />
                <Field
                  label="Password"
                  icon={Lock}
                  value={password}
                  onChangeText={(v) => {
                    setPassword(v);
                    if (error) setError(null);
                  }}
                  secureTextEntry
                  autoComplete="password"
                  textContentType="password"
                  onSubmitEditing={submit}
                  returnKeyType="go"
                  placeholder="Your password"
                />
                {error ? (
                  <View style={st.errorBox} accessibilityLiveRegion="polite">
                    <Text style={st.error}>{error}</Text>
                  </View>
                ) : null}
                <Button title="Sign in" icon={ArrowRight} iconEnd onPress={submit} loading={busy} style={{ marginTop: space.xs }} />
                <Text style={st.forgot} onPress={() => !busy && router.push('/forgot-password')} accessibilityRole="button" accessibilityHint="Get a code by e-mail or text message to choose a new password" suppressHighlighting>
                  Forgot password?
                </Text>
              </View>
            )}
            <View style={{ flex: 1 }} />
            <View style={st.footer}>
              <ShieldCheck size={16} color={colors.textMuted} strokeWidth={2} />
              <Text style={st.footerText}>Location is only collected during a shift you start. Administrators sign in on the web dashboard.</Text>
            </View>
          </FadeIn>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.navy },
  hero: { paddingHorizontal: GUTTER + 4, paddingBottom: space.xxl, gap: space.xxl },
  title: { ...type.display, color: colors.white },
  lede: { ...type.body, fontSize: 16, lineHeight: 24, color: colors.onNavyMuted },
  sheet: { flexGrow: 1, backgroundColor: colors.bg, borderTopLeftRadius: radius.xl + 4, borderTopRightRadius: radius.xl + 4, paddingHorizontal: GUTTER, paddingTop: space.xl + 4, gap: space.md },
  errorBox: { backgroundColor: colors.dangerSoft, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: space.sm + 2, marginBottom: space.md },
  error: { ...type.small, color: colors.danger },
  forgot: { ...type.bodyStrong, color: colors.navy, textAlign: 'center', paddingVertical: space.lg, marginTop: space.xs },
  footer: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start', paddingTop: space.lg },
  footerText: { ...type.small, color: colors.textMuted, flex: 1 },
});
