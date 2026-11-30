/** Screen 19: account settings — profile, change password, report a technical issue, sign out. */
import { useEffect, useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Bell, Banknote, FileText, KeyRound, Landmark, LifeBuoy, LogOut, ShieldCheck, Smartphone } from 'lucide-react-native';
import { Text } from '../../../components/text';
import { FadeIn } from '../../../components/motion';
import { Banner, Button, DemoBadge, Field, H2, List, ListItem, Muted, ReasonModal, Row, Screen, SectionHeader, Sheet } from '../../../components/ui';
import { api, errorMessage } from '../../../lib/api/client';
import { useAuth } from '../../../lib/auth';
import { API_URL, APP_VARIANT, APP_VERSION } from '../../../lib/config';
import { deviceInfo } from '../../../lib/device';
import { haptic } from '../../../lib/feedback';
import { useAssignment, useStatus, useTrackingSnapshot } from '../../../lib/hooks';
import { colors, elevation, family, radius, space, type } from '../../../lib/theme';
import { PayDetailsCard } from '../../../components/pay-details-card';
import { Dialog } from '../../../lib/dialog';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');

export default function AccountScreen() {
  const { user, signOut, signIn } = useAuth();
  const params = useLocalSearchParams<{ report?: string }>();
  const assignment = useAssignment();
  const statusQ = useStatus();
  const snap = useTrackingSnapshot();
  const [reportOpen, setReportOpen] = useState(false);
  const [deviceId, setDeviceId] = useState('');

  const [pwOpen, setPwOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwDone, setPwDone] = useState(false);
  const [reminders, setReminders] = useState<boolean | null>(null);

  useEffect(() => {
    if (params.report) setReportOpen(true);
  }, [params.report]);
  useEffect(() => {
    deviceInfo().then((d) => setDeviceId(d.deviceId), () => undefined);
  }, []);

  useEffect(() => {
    api<{ shiftReminders: boolean }>('/me/preferences').then((p) => setReminders(p.shiftReminders), () => undefined);
  }, []);

  const changeReminders = async (on: boolean) => {
    const before = reminders;
    haptic.select();
    setReminders(on);
    try {
      await api('/me/preferences', { method: 'PUT', body: { shiftReminders: on } });
    } catch (e) {
      setReminders(before);
      Dialog.alert('Not saved', errorMessage(e));
    }
  };

  const emp = assignment.data?.employee;
  const openSession = statusQ.data ?? null;
  const name = user?.fullName ?? emp?.fullName ?? 'Profile';

  const changePassword = async () => {
    setPwError(null);
    setPwDone(false);
    if (!current || !next) return setPwError('Fill in both passwords.');
    if (next !== confirm) return setPwError('The new passwords do not match.');
    setPwBusy(true);
    try {
      await api('/auth/change-password', { method: 'POST', body: { currentPassword: current, newPassword: next } });
      // The server revokes every refresh token (including this phone's): sign in again with the new password.
      const email = user?.email ?? emp?.email;
      // A company that asks for a code at sign-in: this phone signs in again from the sign-in screen.
      const again = email ? await signIn(email, next).catch(() => undefined) : undefined;
      if (again?.otp) {
        Dialog.alert('Password changed', 'Sign in again with your new password and the code we send you.');
        await signOut();
        return;
      }
      haptic.success();
      setCurrent('');
      setNext('');
      setConfirm('');
      setPwDone(true);
      setPwOpen(false);
    } catch (e) {
      haptic.error();
      setPwError(errorMessage(e));
    } finally {
      setPwBusy(false);
    }
  };

  const saved = snap.queueLength + snap.events.filter((e) => e.status === 'PENDING').length;

  const confirmSignOut = () =>
    Dialog.alert(
      'Sign out?',
      `${
        openSession
          ? 'Signing out stops location tracking on this phone immediately. Your shift stays open on the server — end the shift first if you have finished work.'
          : 'You will need your password to sign in again.'
      }${saved ? ` ${saved} saved item${saved === 1 ? ' is' : 's are'} not sent yet: they stay on this phone and go when you sign in again.` : ''}`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign out', style: 'destructive', onPress: () => void signOut() },
      ],
    );

  return (
    <Screen contentStyle={{ paddingTop: space.sm }}>
      <FadeIn>
        <View style={[st.profile, elevation.rest]}>
          <View style={st.avatar}>
            <Text style={st.avatarText}>{initials(name)}</Text>
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              <Text style={st.name} numberOfLines={1}>
                {name}
              </Text>
              <DemoBadge show={user?.isDemo || emp?.isDemo} />
            </View>
            <Text style={st.meta} numberOfLines={1}>
              {[emp?.designation, emp?.employeeCode].filter(Boolean).join(' · ') || 'Employee'}
            </Text>
            <Text style={st.meta} numberOfLines={1} selectable>
              {user?.email ?? emp?.email ?? '—'}
            </Text>
          </View>
        </View>
        {emp?.department || assignment.data?.workplace ? (
          <View style={st.profileFacts}>
            {emp?.department ? <ProfileFact label="Department" value={emp.department} /> : null}
            {assignment.data?.workplace ? <ProfileFact label="Workplace" value={assignment.data.workplace.name} /> : null}
          </View>
        ) : null}
      </FadeIn>

      {user?.mustChangePassword ? <Banner tone="warning" title="Your administrator asked you to change your password" actionLabel="Change" onPress={() => setPwOpen(true)} /> : null}
      {pwDone ? <Banner tone="success" title="Password changed" message="Other devices have been signed out. This phone stays signed in." /> : null}

      <SectionHeader title="Pay & money" />
      <List>
        <ListItem icon={Banknote} iconTone="brand" title="My earnings" subtitle="This month so far and your payslips" onPress={() => router.push('/earnings')} />
        <ListItem icon={Landmark} iconTone="brand" title="Advances & loans" subtitle="Ask for an advance or loan, follow its approval and repayments" onPress={() => router.push('/loans')} />
        <ListItem icon={FileText} iconTone="brand" title="My documents" subtitle="Payslips and statements to download" onPress={() => router.push('/my-documents')} last />
      </List>

      <PayDetailsCard />

      <SectionHeader title="Security" />
      <List>
        <ListItem icon={KeyRound} title="Change password" subtitle="Other devices are signed out when you change it" onPress={() => setPwOpen(true)} />
        <ListItem icon={ShieldCheck} title="Sign-in & security" subtitle="Verified e-mail and mobile, devices, account deletion" onPress={() => router.push('/security')} last />
      </List>

      <SectionHeader title="Preferences" />
      <List>
        <ListItem
          icon={Bell}
          title="Shift reminders"
          subtitle="Before your shift, and if it has started and you have not"
          trailing={<Switch accessibilityLabel="Shift reminders" value={reminders ?? true} disabled={reminders === null} onValueChange={(on) => void changeReminders(on)} trackColor={{ true: colors.navy, false: colors.border }} thumbColor={colors.white} />}
          last
        />
      </List>

      <SectionHeader title="Help" />
      <List>
        <ListItem icon={LifeBuoy} title="Report a technical issue" subtitle={`GPS, tracking, camera or app problems${openSession ? ' — sent with your current shift' : ''}`} onPress={() => setReportOpen(true)} />
        <ListItem icon={Smartphone} title="Phone check" subtitle="Location, GPS, battery and notification settings" onPress={() => router.push('/phone-check')} last />
      </List>

      <SectionHeader title="This device" />
      <View style={[st.device, elevation.rest]}>
        <Row label="App version" value={`${APP_VERSION} (${APP_VARIANT})`} />
        <Row label="Server" value={API_URL || 'not configured'} />
        <Row label="Device ID" value={deviceId ? `${deviceId.slice(0, 8)}…` : '—'} />
        <Row label="Tracking on this phone" value={snap.meta.sessionId ? (snap.meta.mode === 'foreground' ? 'Only while app open' : 'Active') : 'Off'} />
        <Row label="Saved locations, not sent" value={String(snap.queueLength)} />
        <Row label="Saved check-ins and shift ends" value={String(snap.events.filter((e) => e.status === 'PENDING').length)} />
      </View>

      <Button title="Sign out" variant="danger" icon={LogOut} onPress={confirmSignOut} style={{ marginTop: space.sm }} />
      <Muted center>Signing out always stops location collection on this phone.</Muted>

      <Sheet visible={pwOpen} onClose={() => !pwBusy && setPwOpen(false)}>
        <H2>Change password</H2>
        <Muted>Other devices are signed out. This phone stays signed in.</Muted>
        <View style={{ height: space.sm }} />
        <Field label="Current password" icon={KeyRound} value={current} onChangeText={setCurrent} secureTextEntry autoComplete="current-password" />
        <Field label="New password" icon={KeyRound} value={next} onChangeText={setNext} secureTextEntry autoComplete="new-password" />
        <Field label="Repeat new password" icon={KeyRound} value={confirm} onChangeText={setConfirm} secureTextEntry autoComplete="new-password" error={pwError} />
        <Button title="Change password" onPress={changePassword} loading={pwBusy} />
        <Button title="Cancel" variant="ghost" onPress={() => setPwOpen(false)} disabled={pwBusy} />
      </Sheet>

      <ReasonModal
        visible={reportOpen}
        title="Report a technical issue"
        description="Describe what happened and when. Do not include passwords."
        submitLabel="Send report"
        onCancel={() => setReportOpen(false)}
        onSubmit={async (reason) => {
          await api('/me/issues', { method: 'POST', body: { kind: 'TECHNICAL_ISSUE', sessionId: openSession?.session.id ?? null, reason } });
          setReportOpen(false);
          Dialog.alert('Report sent', 'Your administrator has been notified.');
        }}
      />
    </Screen>
  );
}

function ProfileFact({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={st.factLabel}>{label.toUpperCase()}</Text>
      <Text style={st.factValue} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

const st = StyleSheet.create({
  profile: { flexDirection: 'row', alignItems: 'center', gap: space.lg, backgroundColor: colors.white, borderRadius: radius.lg, padding: space.lg + 2 },
  avatar: { width: 64, height: 64, borderRadius: 32, backgroundColor: colors.navy, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontFamily: family.extrabold, fontSize: 22, color: colors.white, letterSpacing: 0.5 },
  name: { ...type.title2, color: colors.navy, flexShrink: 1 },
  meta: { ...type.small, color: colors.textMuted },
  profileFacts: { flexDirection: 'row', gap: space.lg, paddingHorizontal: space.xs, paddingTop: space.md },
  factLabel: { ...type.overline, fontSize: 10, color: colors.textFaint },
  factValue: { ...type.bodyStrong, color: colors.text },
  device: { backgroundColor: colors.white, borderRadius: radius.lg, paddingHorizontal: space.lg + 2, paddingVertical: space.md },
});
