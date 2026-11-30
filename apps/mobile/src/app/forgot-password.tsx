/** Forgotten password, by a one-time code sent to the work e-mail or the verified mobile. Ends with "sign in again". */
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { ArrowLeft, CheckCircle2, Mail, Send, Smartphone } from 'lucide-react-native';
import { Text } from '../components/text';
import { ApiError, api } from '../lib/api/client';
import { looksLikeEmail, normalizeMobile, otpMessage, passwordProblem, recoveryChannels, type Challenge } from '../lib/auth-flow';
import { haptic } from '../lib/feedback';
import { colors, GUTTER, radius, space, type } from '../lib/theme';
import { FadeIn } from '../components/motion';
import { Banner, Button, Field, Gap, Muted } from '../components/ui';
import { NewPassword, OtpStep } from '../components/otp';

type Via = 'email' | 'phone';

export default function ForgotPasswordScreen() {
  const insets = useSafeAreaInsets();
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
    if (!body) {
      haptic.warning();
      return setError(via === 'email' ? 'Enter your work e-mail address.' : 'Enter your 10-digit mobile number.');
    }
    setBusy(true);
    setError(null);
    try {
      setChallenge(await api<Challenge>('/auth/password-reset/request-otp', { method: 'POST', body, auth: false }));
      haptic.success();
    } catch (e) {
      haptic.error();
      setError(e instanceof ApiError ? (e.isNetwork ? e.message : otpMessage(e)) : 'Could not send a code. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (code: string) => {
    const problem = passwordProblem(pw, again);
    if (problem) throw new Error(problem);
    await api('/auth/password-reset/confirm-otp', { method: 'POST', body: { challengeToken: challenge!.challengeToken, code, newPassword: pw }, auth: false });
    haptic.success();
    setDone(true);
  };

  const title = done ? 'Password changed' : challenge ? 'Enter the code' : 'Reset your password';
  const lede = done ? 'You are all set.' : challenge ? 'Check your messages for the one-time code.' : 'We send a one-time code so you can choose a new password.';

  return (
    <View style={s.root}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled" bounces={false} showsVerticalScrollIndicator={false}>
          <View style={[s.hero, { paddingTop: insets.top + space.md }]}>
            <Pressable onPress={back} disabled={busy} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back to sign in" style={s.back}>
              <ArrowLeft size={22} color={colors.white} strokeWidth={2.2} />
            </Pressable>
            <FadeIn style={{ gap: space.sm }}>
              <Text style={s.title} accessibilityRole="header">
                {title}
              </Text>
              <Text style={s.lede}>{lede}</Text>
            </FadeIn>
          </View>

          <FadeIn index={1} from={28} style={[s.sheet, { paddingBottom: Math.max(insets.bottom, space.lg) + space.md }]}>
            {done ? (
              <View style={{ gap: space.md }}>
                <View style={s.doneIcon}>
                  <CheckCircle2 size={36} color={colors.success} strokeWidth={2} />
                </View>
                <Banner tone="success" title="Your new password is saved" message="Every phone and browser that was signed in has been signed out. Sign in again with the new password." />
                <Button title="Back to sign in" onPress={() => router.replace('/login')} />
              </View>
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
              <View>
                {channels.length > 1 ? (
                  <>
                    <Text style={s.label}>Send the code to</Text>
                    <View style={s.segment} accessibilityRole="radiogroup">
                      {channels.map((v) => {
                        const on = via === v;
                        const I = v === 'email' ? Mail : Smartphone;
                        return (
                          <Pressable
                            key={v}
                            onPress={() => {
                              haptic.select();
                              setVia(v);
                              setError(null);
                            }}
                            accessibilityRole="radio"
                            accessibilityState={{ selected: on }}
                            style={[s.segItem, on && s.segOn]}
                          >
                            <I size={16} color={on ? colors.white : colors.navy} strokeWidth={2.2} />
                            <Text style={[s.segText, on && { color: colors.white }]}>{v === 'email' ? 'E-mail' : 'Mobile number'}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    <Gap size={space.lg} />
                  </>
                ) : null}
                {via === 'email' ? (
                  <Field label="Work email" icon={Mail} value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="username" placeholder="name@company.com" error={error} />
                ) : (
                  <>
                    <Field label="Mobile number" icon={Smartphone} value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" placeholder="98765 43210" error={error} />
                    <Muted>Only a mobile number verified in your account works. Add one under Account → Sign-in & security.</Muted>
                    <Gap size={space.md} />
                  </>
                )}
                <Button title="Send code" icon={Send} iconEnd onPress={requestCode} loading={busy} />
              </View>
            )}
          </FadeIn>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.navy },
  hero: { paddingHorizontal: GUTTER + 4, paddingBottom: space.xxl, gap: space.xl },
  back: { width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center', marginLeft: -4 },
  title: { ...type.display, color: colors.white },
  lede: { ...type.body, fontSize: 16, lineHeight: 24, color: colors.onNavyMuted },
  sheet: { flexGrow: 1, backgroundColor: colors.bg, borderTopLeftRadius: radius.xl + 4, borderTopRightRadius: radius.xl + 4, paddingHorizontal: GUTTER, paddingTop: space.xl + 4 },
  label: { ...type.smallStrong, color: colors.text, marginBottom: 8 },
  segment: { flexDirection: 'row', backgroundColor: colors.white, borderRadius: radius.md, padding: 4, gap: 4, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  segItem: { flex: 1, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', minHeight: 46, borderRadius: radius.sm },
  segOn: { backgroundColor: colors.navy },
  segText: { ...type.smallStrong, color: colors.navy },
  doneIcon: { width: 72, height: 72, borderRadius: 36, backgroundColor: colors.successSoft, alignItems: 'center', justifyContent: 'center', alignSelf: 'center' },
});
