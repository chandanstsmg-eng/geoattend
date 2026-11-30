/** Sign-in & security: verified e-mail and mobile (mobile changed with an SMS code), signed-in devices, sign out everywhere. */
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { api, errorMessage } from '../../lib/api/client';
import { useAuth } from '../../lib/auth';
import { normalizeMobile, sessionLabel, sortSessions, type Challenge, type SessionRow } from '../../lib/auth-flow';
import { useTrackingSnapshot } from '../../lib/hooks';
import { space } from '../../lib/theme';
import { Badge, Banner, Body, Button, Card, ErrorState, Field, Gap, H2, Loading, Muted, Row, Screen } from '../../components/ui';
import { OtpStep } from '../../components/otp';
import { Dialog } from '../../lib/dialog';

interface Account {
  email: string;
  emailVerifiedAt: string | null;
  phone: string | null;
  phoneVerifiedAt: string | null;
  smsAvailable: boolean;
}

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export default function SecurityScreen() {
  const { signOutEverywhere } = useAuth();
  const snap = useTrackingSnapshot();
  const [account, setAccount] = useState<Account | null>(null);
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [a, s] = await Promise.all([api<Account>('/auth/account'), api<SessionRow[]>('/auth/sessions')]);
      setAccount(a);
      setSessions(s);
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const saved = snap.queueLength + snap.events.filter((e) => e.status === 'PENDING').length;
  const confirmAll = () =>
    Dialog.alert(
      'Sign out of all devices?',
      `Every phone and browser signed in to your account is signed out, including this phone, and location tracking stops here.${saved ? ` ${saved} saved item${saved === 1 ? ' is' : 's are'} not sent yet: they stay on this phone and go when you sign in again.` : ''}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign out all',
          style: 'destructive',
          onPress: () => void signOutEverywhere().catch((e) => Dialog.alert('Not signed out', errorMessage(e))),
        },
      ],
    );

  const revoke = async (id: string) => {
    try {
      await api(`/auth/sessions/${id}/revoke`, { method: 'POST', body: {} });
      await load();
    } catch (e) {
      Dialog.alert('Not signed out', errorMessage(e));
    }
  };

  if (loadError && !account) return <Screen><ErrorState message={loadError} onRetry={() => void load()} /></Screen>;
  if (!account || !sessions) return <Loading />;

  return (
    <Screen refreshing={refreshing} onRefresh={() => void refresh()}>
      <Card>
        <H2>Sign-in details</H2>
        <Row label="E-mail" value={<View style={{ alignItems: 'flex-end', gap: 4 }}><Body>{account.email}</Body><Badge label={account.emailVerifiedAt ? 'Verified' : 'Not verified'} tone={account.emailVerifiedAt ? 'success' : 'warning'} /></View>} />
        {account.smsAvailable || account.phone ? <Row label="Mobile" value={account.phone ? <View style={{ alignItems: 'flex-end', gap: 4 }}><Body>{account.phone}</Body><Badge label={account.phoneVerifiedAt ? 'Verified' : 'Not verified'} tone={account.phoneVerifiedAt ? 'success' : 'warning'} /></View> : 'None'} /> : null}
        <Muted>{account.smsAvailable ? 'Your administrator changes your e-mail address. A verified mobile lets you reset your password by text message.' : 'Your administrator changes your e-mail address.'}</Muted>
      </Card>

      {/* Without SMS on the server, mobile-number features are hidden. */}
      {account.smsAvailable ? <MobileCard account={account} onChanged={load} /> : null}

      <Card>
        <H2>Signed-in devices</H2>
        {sortSessions(sessions).map((s) => {
          const l = sessionLabel(s);
          return (
            <View key={s.id} style={{ paddingVertical: space.sm, gap: 4 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' }}>
                <Body>{l.title}</Body>
                {s.current ? <Badge label="This phone" tone="success" /> : null}
              </View>
              <Muted>{`${l.platform} · last used ${when(s.lastActiveAt)}`}</Muted>
              {!s.current ? <Button title="Sign out" variant="secondary" onPress={() => void revoke(s.id)} /> : null}
            </View>
          );
        })}
        <Gap size={space.sm} />
        <Button title="Sign out of all devices" variant="danger" onPress={confirmAll} />
      </Card>

      <Card>
        <H2>Delete my account</H2>
        <Body>Ask your company to remove your sign-in and personal details.</Body>
        <Button title="Request account deletion" variant="secondary" onPress={() => router.push('/delete-account')} />
      </Card>
    </Screen>
  );
}

function MobileCard({ account, onChanged }: { account: Account; onChanged: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const reset = () => {
    setEditing(false);
    setPhone('');
    setPassword('');
    setError(null);
    setChallenge(null);
  };

  const request = async () => {
    const target = normalizeMobile(phone);
    if (!target) return setError('Enter a 10-digit mobile number, or the full number with its country code.');
    if (!password) return setError('Enter your current password.');
    setBusy(true);
    setError(null);
    try {
      setChallenge(await api<Challenge>('/auth/account/phone/request-change', { method: 'POST', body: { phone: target, currentPassword: password } }));
      setPassword('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <H2>{account.phone ? 'Change mobile number' : 'Add a mobile number'}</H2>
      {done ? <Banner tone="success" title="Mobile number saved" message={`Codes now go to ${done}.`} /> : null}
      {challenge ? (
        <OtpStep
          challenge={challenge}
          onChallenge={setChallenge}
          onVerify={async (code) => {
            const r = await api<{ ok: true; phone: string }>('/auth/account/phone/confirm-change', { method: 'POST', body: { challengeToken: challenge.challengeToken, code } });
            setDone(r.phone);
            reset();
            await onChanged();
          }}
          onBack={() => setChallenge(null)}
          backLabel="Use a different number"
        />
      ) : editing ? (
        <>
          <Field label="New mobile number" value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" placeholder="98765 43210" />
          <Field label="Current password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" textContentType="password" error={error} />
          <Button title="Send code by text message" onPress={request} loading={busy} />
          <Gap size={space.sm} />
          <Button title="Cancel" variant="ghost" onPress={reset} disabled={busy} />
        </>
      ) : (
        <>
          <Body>We send a one-time code by text message to the new number.</Body>
          <Button title={account.phone ? 'Change mobile number' : 'Add mobile number'} variant="secondary" onPress={() => { setDone(null); setEditing(true); }} />
        </>
      )}
    </Card>
  );
}
