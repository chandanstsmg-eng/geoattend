/** Screen 16: shift completion — confirms that location tracking has stopped. */
import { useEffect, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { History, Home } from 'lucide-react-native';
import { Text } from '../../components/text';
import { FadeIn } from '../../components/motion';
import { SuccessMark } from '../../components/success-mark';
import { Banner, Body, Button, Row, Screen } from '../../components/ui';
import { fmtTime } from '../../lib/format';
import { isUpdatesRunning } from '../../lib/tracking/runtime';
import { colors, elevation, radius, space, type } from '../../lib/theme';

export default function CompletedScreen() {
  const p = useLocalSearchParams<{ endedAt?: string; recordedAt?: string; shiftName?: string; offline?: string }>();
  const [running, setRunning] = useState<boolean | null>(null);
  useEffect(() => {
    isUpdatesRunning().then(setRunning, () => setRunning(false));
  }, []);
  return (
    <Screen>
      <View style={st.hero}>
        <SuccessMark variant={p.offline ? 'stopped' : 'done'} />
        <FadeIn delay={250} style={{ alignItems: 'center', gap: space.sm }}>
          <Text style={st.kicker}>{p.shiftName ? `${p.shiftName.toUpperCase()} · COMPLETE` : 'SHIFT COMPLETE'}</Text>
          <Text style={st.title}>Location tracking has stopped</Text>
          <Body center>{p.shiftName ? `${p.shiftName} is complete.` : 'Your shift is complete.'} No location is collected until you start another shift.</Body>
        </FadeIn>
      </View>
      {running ? <Banner tone="danger" title="Location updates are still registered on this phone" message="Restart the app; TimeSync stops them automatically when no shift is open." /> : null}
      {p.offline === 'saved' ? (
        <Banner tone="warning" title="Saved on this phone, not sent yet" message="The time you ended is sent by itself when the connection returns. Until then the shift stays open on the server." />
      ) : p.offline ? (
        <Banner tone="warning" title="Ended on this phone only" message="The server could not be reached. It will mark tracking as interrupted and close the shift automatically at the end of the shift window." />
      ) : null}
      <FadeIn delay={350}>
        <View style={[st.facts, elevation.rest]}>
          <Row label="Tracking stopped" value={fmtTime(p.endedAt)} strong />
          <Row label="Attendance" value={p.recordedAt ? `Recorded at ${fmtTime(p.recordedAt)}` : p.offline ? 'See history' : 'Not recorded for this shift'} />
          <Row label="Location on this phone" value={running === null ? 'Checking…' : running ? 'Still registered' : 'Stopped'} />
        </View>
      </FadeIn>
      <Button title="Back to home" icon={Home} onPress={() => router.replace('/')} />
      <Button title="View attendance history" variant="secondary" icon={History} onPress={() => router.replace('/history')} />
    </Screen>
  );
}

const st = StyleSheet.create({
  hero: { alignItems: 'center', gap: space.xs, paddingTop: space.lg, paddingBottom: space.md },
  kicker: { ...type.overline, color: colors.textMuted },
  title: { ...type.title1, color: colors.navy, textAlign: 'center' },
  facts: { backgroundColor: colors.white, borderRadius: radius.lg, paddingHorizontal: space.lg + 2, paddingVertical: space.sm },
});
