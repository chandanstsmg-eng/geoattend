/** Screen 18: privacy & tracking information, with acknowledgement. */
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Camera, Check, Clock4, ImageOff, MapPin, ShieldCheck, Timer } from 'lucide-react-native';
import { Text } from '../../../components/text';
import { FadeIn } from '../../../components/motion';
import { Badge, Banner, Button, ErrorState, Loading, Row, Screen, SectionHeader } from '../../../components/ui';
import { api, ApiError, errorMessage } from '../../../lib/api/client';
import type { PrivacyNotice } from '../../../lib/api/types';
import { qk, queryClient } from '../../../lib/queryClient';
import { haptic } from '../../../lib/feedback';
import { colors, elevation, family, radius, space, type } from '../../../lib/theme';

/** The notice is plain text: blocks separated by blank lines, a heading line, then "•" lines. */
function parseNotice(text: string) {
  return text
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      const heading = lines[0] && !lines[0].startsWith('•') ? lines.shift()! : null;
      const bullets = lines.filter((l) => l.startsWith('•')).map((l) => l.replace(/^•\s*/, ''));
      const prose = lines.filter((l) => !l.startsWith('•'));
      return { heading, bullets, prose };
    })
    .filter((b) => b.heading || b.bullets.length || b.prose.length);
}

export default function PrivacyScreen() {
  const { next, shiftId } = useLocalSearchParams<{ next?: string; shiftId?: string }>();
  const notice = useQuery({ queryKey: qk.privacy, queryFn: () => api<PrivacyNotice>('/me/privacy-notice') });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (notice.isPending) return <Loading />;
  if (!notice.data)
    return (
      <Screen>
        <ErrorState message={errorMessage(notice.error)} onRetry={() => notice.refetch()} />
      </Screen>
    );
  const n = notice.data;
  const continueToStart = next === 'start' && !!shiftId;

  const acknowledge = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/me/privacy-notice/ack', { method: 'POST', body: { version: n.version } });
      haptic.success();
      await queryClient.invalidateQueries({ queryKey: qk.privacy });
      await queryClient.invalidateQueries({ queryKey: qk.assignment });
      if (continueToStart) router.replace({ pathname: '/permissions', params: { shiftId } });
    } catch (e) {
      haptic.error();
      if (e instanceof ApiError && e.code === 'NOTICE_OUTDATED') void notice.refetch();
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen onRefresh={() => void notice.refetch()} refreshing={notice.isFetching} contentStyle={{ paddingTop: space.sm }}>
      {continueToStart && !n.acknowledged ? <Banner tone="info" title="Please read and acknowledge this notice before your first shift" /> : null}

      {/* The promises, first and in plain words. */}
      <FadeIn>
        <View style={[st.promise, elevation.rest]}>
          <View style={st.promiseHead}>
            <View style={st.shield}>
              <ShieldCheck size={26} color={colors.white} strokeWidth={2} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={st.promiseTitle}>What this app does</Text>
              <Text style={st.small}>And what it never does</Text>
            </View>
          </View>
          <Pledge icon={MapPin} text="Collects location only while a shift you started is open" />
          <Pledge icon={Clock4} text="Stops when you end the shift, the shift window closes, an administrator ends it, or you sign out" />
          <Pledge icon={Camera} text="Opens the camera only when you tap “Capture Attendance Photo”" />
          <Pledge icon={ImageOff} text="Never uses your photo gallery" last />
        </View>
      </FadeIn>

      <FadeIn index={1}>
        <View style={st.facts}>
          <Fact value={`${n.retention.locationDays}`} unit="days" label="Location history kept" />
          <Fact value={`${n.retention.photoDays}`} unit="days" label={n.retention.photoAutoDelete ? 'Attendance photos kept' : 'Photos kept at least (not auto-deleted yet)'} />
        </View>
      </FadeIn>

      <SectionHeader title="Tracking details" />
      <FadeIn index={2}>
        <View style={[st.surface, elevation.rest]}>
          <Row label="Update interval while tracking" value={`about every ${n.tracking.updateIntervalSec} s`} />
          <Row label="Earliest start before shift" value={`${n.tracking.earlyStartMinutes} min`} />
          <Row label="Tracking stops after shift end" value={`within ${n.tracking.endGraceMinutes} min`} />
          <Row label="Data controller" value={n.controller} />
          <Row label="Contact" value={n.contact} />
        </View>
      </FadeIn>

      <View style={st.noticeHead}>
        <Text style={st.overline}>FULL NOTICE</Text>
        <Badge label={`Version ${n.version}`} />
      </View>
      <FadeIn index={3}>
        <View style={[st.surface, elevation.rest, { gap: space.lg }]}>
          <Text style={st.noticeTitle}>Location tracking & attendance photo notice</Text>
          {parseNotice(n.text).map((b, i) => (
            <View key={i} style={{ gap: space.sm }}>
              {b.heading ? <Text style={st.blockHeading}>{b.heading}</Text> : null}
              {b.prose.map((p) => (
                <Text key={p} style={st.body}>
                  {p}
                </Text>
              ))}
              {b.bullets.map((p) => (
                <View key={p} style={st.bullet}>
                  <View style={st.bulletDot} />
                  <Text style={[st.body, { flex: 1 }]}>{p}</Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      </FadeIn>

      {error ? <Banner tone="danger" title={error} /> : null}
      {n.acknowledged ? (
        <>
          <Banner tone="success" title={`You acknowledged version ${n.version}`} />
          {continueToStart ? <Button title="Continue to start shift" onPress={() => router.replace({ pathname: '/permissions', params: { shiftId } })} /> : null}
        </>
      ) : (
        <Button
          title={`Acknowledge notice (version ${n.version})`}
          icon={Check}
          onPress={acknowledge}
          loading={busy}
          accessibilityHint={`Confirms you have read version ${n.version}, with ${n.retention.locationDays}-day location and ${n.retention.photoDays}-day photo retention`}
        />
      )}
    </Screen>
  );
}

function Pledge({ icon: I, text, last }: { icon: typeof MapPin; text: string; last?: boolean }) {
  return (
    <View style={[st.promiseRow, !last && st.divider]}>
      <View style={st.promiseIcon}>
        <I size={18} color={colors.navy} strokeWidth={2} />
      </View>
      <Text style={[st.body, { flex: 1 }]}>{text}</Text>
    </View>
  );
}

function Fact({ value, unit, label }: { value: string; unit: string; label: string }) {
  return (
    <View style={[st.fact, elevation.rest]} accessible accessibilityLabel={`${label}: ${value} ${unit}`}>
      <Timer size={18} color={colors.signal} strokeWidth={2.2} />
      <Text style={st.factValue}>
        {value}
        <Text style={st.factUnit}> {unit}</Text>
      </Text>
      <Text style={st.small}>{label}</Text>
    </View>
  );
}

const st = StyleSheet.create({
  promise: { backgroundColor: colors.white, borderRadius: radius.lg, padding: space.lg + 2, gap: space.xs },
  promiseHead: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginBottom: space.sm },
  shield: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.navy, alignItems: 'center', justifyContent: 'center' },
  promiseTitle: { ...type.title3, color: colors.navy },
  promiseRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md },
  promiseIcon: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.navySoft, alignItems: 'center', justifyContent: 'center' },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  facts: { flexDirection: 'row', gap: space.md },
  fact: { flex: 1, backgroundColor: colors.white, borderRadius: radius.lg, padding: space.lg, gap: 4 },
  factValue: { fontFamily: family.extrabold, fontSize: 30, lineHeight: 36, color: colors.navy, fontVariant: ['tabular-nums'] },
  factUnit: { fontFamily: family.bold, fontSize: 16, color: colors.textMuted },
  surface: { backgroundColor: colors.white, borderRadius: radius.lg, padding: space.lg + 2 },
  overline: { ...type.overline, color: colors.textMuted },
  noticeHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.sm },
  noticeTitle: { ...type.title2, color: colors.navy },
  blockHeading: { ...type.title3, color: colors.navy },
  body: { ...type.body, color: colors.text },
  small: { ...type.small, color: colors.textMuted },
  bullet: { flexDirection: 'row', gap: space.md, alignItems: 'flex-start' },
  bulletDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.signal, marginTop: 8 },
});
