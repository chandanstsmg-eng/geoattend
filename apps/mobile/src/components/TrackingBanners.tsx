import { router } from 'expo-router';
import { Animated, StyleSheet, View } from 'react-native';
import { Text } from './text';
import { usePulse } from './motion';
import type { SessionStatus } from '../lib/api/types';
import { fmtAgo } from '../lib/format';
import { useNow, useOnline, useTrackingSnapshot } from '../lib/hooks';
import { isForegroundWatcherActive } from '../lib/tracking/runtime';
import { colors, family, font, space } from '../lib/theme';
import { Banner } from './ui';

/** Connection, queue, "not running" and staleness indicators for an open session. */
export function TrackingBanners({ status }: { status: SessionStatus | null | undefined }) {
  const snap = useTrackingSnapshot();
  const online = useOnline();
  useNow(15_000);
  if (!status || !status.tracking.shouldTrack) return null;

  const deviceOnThisSession = snap.meta.sessionId === status.session.id;
  const running = deviceOnThisSession && (snap.updatesRunning === true || isForegroundWatcherActive());
  const notRunning = snap.updatesRunning !== null && !running;

  return (
    <View style={{ gap: space.sm }}>
      {notRunning ? (
        <Banner
          tone="danger"
          title="Tracking is off on this phone"
          actionLabel="Resume"
          onPress={() => router.push({ pathname: '/permissions', params: { shiftId: status.session.shiftId, resume: '1' } })}
        />
      ) : null}
      {!online ? (
        <Banner tone="warning" title={`Offline — ${snap.queueLength} saved, will send later`} />
      ) : snap.queueLength > 0 ? (
        <Banner tone="info" title={`Sending ${snap.queueLength} saved location${snap.queueLength === 1 ? '' : 's'}…`} />
      ) : null}
      {snap.dropped > 0 ? <Banner tone="warning" title={`${snap.dropped} old location${snap.dropped === 1 ? '' : 's'} removed: the phone's limit was reached`} message="Your attendance is not affected. Reconnect to send the rest." /> : null}
      {status.session.isStale ? (
        <Banner tone="warning" title="Location not updating" message={`Last update ${fmtAgo(status.session.lastLocationAt)}`} />
      ) : null}
      {running && snap.meta.mode === 'foreground' ? (
        <Banner tone="warning" title="Keep the app open" message="Background location is off." />
      ) : null}
    </View>
  );
}

/** Small strip: a live dot that pulses while tracking runs, and when the last location was sent. */
export function TrackingStrip({ status, onDark }: { status: SessionStatus; onDark?: boolean }) {
  const snap = useTrackingSnapshot();
  const now = useNow(10_000);
  const running = snap.meta.sessionId === status.session.id && (snap.updatesRunning === true || isForegroundWatcherActive());
  const pulse = usePulse(running);
  const dot = running ? (onDark ? '#7FE0A8' : colors.success) : onDark ? '#FF9B92' : colors.danger;
  const fg = onDark ? colors.onNavyMuted : colors.text;
  return (
    <View style={[s.strip, onDark ? s.stripDark : s.stripLight]} accessibilityLabel={`Tracking ${running ? 'on' : 'off'}. Last sent ${fmtAgo(snap.meta.lastSentAt, now)}`}>
      <View style={s.dotWrap}>
        {running ? <Animated.View style={[s.halo, { backgroundColor: dot, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 0] }), transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 2.4] }) }] }]} /> : null}
        <View style={[s.dot, { backgroundColor: dot }]} />
      </View>
      <Text style={[s.text, { color: onDark ? colors.white : colors.text, fontFamily: family.bold }]}>{running ? 'Tracking on' : 'Tracking off'}</Text>
      <Text style={[s.text, { color: fg }]}>· sent {snap.meta.lastSentAt ? fmtAgo(snap.meta.lastSentAt, now) : '—'}</Text>
      {status.session.isStale ? <Text style={[s.text, { color: onDark ? '#FFC46B' : colors.warning, fontFamily: family.bold }]}>· Delayed</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  strip: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 8, alignSelf: 'center' },
  stripLight: { backgroundColor: colors.white, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  stripDark: { backgroundColor: 'rgba(255,255,255,0.08)' },
  dotWrap: { width: 10, height: 10, alignItems: 'center', justifyContent: 'center' },
  halo: { position: 'absolute', width: 10, height: 10, borderRadius: 5 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  text: { fontSize: font.sm, color: colors.text },
});
