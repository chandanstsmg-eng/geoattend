/** Screen 12: attendance success — only reached after POST /attendance returned 200/201. */
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { ArrowRight, History } from 'lucide-react-native';
import { Text } from '../../components/text';
import { FadeIn } from '../../components/motion';
import { SuccessMark } from '../../components/success-mark';
import { Banner, Body, Button, Row, Screen } from '../../components/ui';
import { attendanceStatus } from '../../lib/attendance-status';
import { fmtDate, fmtTimeSec } from '../../lib/format';
import { colors, elevation, family, radius, space, type } from '../../lib/theme';

export default function SuccessScreen() {
  const p = useLocalSearchParams<{ ref?: string; recordedAt?: string; isLate?: string; lateBy?: string; verification?: string; replay?: string; pending?: string; capturedAt?: string }>();
  // A short receipt number the employee can quote if anyone says the attendance is missing.
  const receipt = p.ref ? p.ref.replace(/-/g, '').slice(0, 8).toUpperCase().replace(/(.{4})(.{4})/, '$1-$2') : null;
  if (p.pending && p.capturedAt) {
    // Saved, not recorded: the server has not seen it, so nothing here may read as confirmed.
    return (
      <Screen>
        <View accessible focusable={false} style={st.hero} accessibilityRole="summary" accessibilityLabel={`Check-in saved on this phone at ${fmtTimeSec(p.capturedAt)}. Not recorded yet.`}>
          <SuccessMark variant="waiting" />
          <Text style={[st.title, { color: colors.warning }]}>Saved on this phone</Text>
          <Text style={st.time}>{fmtTimeSec(p.capturedAt)}</Text>
          <Text style={st.caption}>Taken at · not recorded yet</Text>
        </View>
        <Banner tone="warning" title="No connection" message="Your photo and location are saved. They are sent by themselves when the connection returns. The server checks them, then your manager reviews the record." />
        <Body>Do not uninstall the app or clear its data until it has been sent. You can see where it stands in History.</Body>
        <Button title="Go to live shift" icon={ArrowRight} iconEnd onPress={() => router.replace('/shift')} />
        <Button title="See history" variant="secondary" icon={History} onPress={() => router.replace('/history')} />
      </Screen>
    );
  }
  if (!p.recordedAt) {
    // Defensive: never claim success without the server's timestamp.
    return <Redirect href="/shift" />;
  }
  // The server has this record, but it may still be waiting for a person: only a counted record looks confirmed.
  const v = attendanceStatus(p.verification);
  return (
    <Screen>
      <View
        accessible focusable={false}
        style={st.hero}
        accessibilityRole="summary"
        accessibilityLabel={`${v.counted ? 'Attendance recorded' : 'Received, not counted yet'} at ${fmtTimeSec(p.recordedAt)}. ${v.label}`}
      >
        <SuccessMark variant={v.counted ? 'done' : 'waiting'} />
        <FadeIn delay={250} style={{ alignItems: 'center', gap: space.xs }}>
          <Text style={[st.title, { color: v.counted ? colors.success : colors.warning }]}>{v.counted ? 'Attendance recorded' : 'Received, not counted yet'}</Text>
          <Text style={st.time}>{fmtTimeSec(p.recordedAt)}</Text>
          <Text style={st.caption}>{fmtDate(p.recordedAt)} · server time</Text>
          {receipt ? (
            <Text style={st.receipt} selectable>
              RECEIPT {receipt}
            </Text>
          ) : null}
        </FadeIn>
      </View>
      {p.replay ? <Banner tone="info" title="This attendance was already recorded" message="The server returned the original record; nothing was duplicated." /> : null}
      <FadeIn delay={350}>
        <View style={[st.facts, elevation.rest]}>
          <Row label="Status" value={v.label} />
          {p.isLate ? <Row label="Late by" value={`${p.lateBy} min`} /> : <Row label="Arrival" value="On time" />}
        </View>
      </FadeIn>
      {v.counted ? null : <Banner tone="warning" title="Your manager checks this record" message="It counts once they approve it. You can follow it in History." />}
      <Body center>Location tracking continues until you end the shift or the shift window closes.</Body>
      <Button title="Go to live shift" icon={ArrowRight} iconEnd onPress={() => router.replace('/shift')} />
    </Screen>
  );
}

const st = StyleSheet.create({
  hero: { alignItems: 'center', gap: space.xs, paddingTop: space.lg, paddingBottom: space.md },
  title: { ...type.title1, textAlign: 'center' },
  time: { fontFamily: family.extrabold, fontSize: 40, lineHeight: 46, letterSpacing: -1, color: colors.navy, fontVariant: ['tabular-nums'] },
  caption: { ...type.small, color: colors.textMuted },
  receipt: { ...type.caption, letterSpacing: 1.4, color: colors.navy, backgroundColor: colors.navySoft, paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill, overflow: 'hidden', marginTop: space.sm },
  facts: { backgroundColor: colors.white, borderRadius: radius.lg, paddingHorizontal: space.lg + 2, paddingVertical: space.sm },
});
