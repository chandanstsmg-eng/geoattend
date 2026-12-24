/**
 * One clear UI component per server state group (screens 8, 9, 10, 13, 14, 15 +
 * permission-required and manual-review). Text comes from the server's guidance;
 * the app never decides eligibility itself.
 */
import { attendanceStatus, shownGuidance } from '../../lib/attendance-status';
import { useState } from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';
import { Text } from '../text';
import { router } from 'expo-router';
import * as Location from 'expo-location';
import type { PermissionReport, SessionStatus } from '../../lib/api/types';
import { fmtAgo, fmtDistance, fmtTime } from '../../lib/format';
import { useNow, useTrackingSnapshot } from '../../lib/hooks';
import { AlertCircle, AlertTriangle, Camera, CheckCircle2, Info, Map, Navigation } from 'lucide-react-native';
import { colors, elevation, radius, space, toneColors, type, type Tone } from '../../lib/theme';
import { FadeIn } from '../motion';
import { Badge, Body, Button, Card, DemoBadge, Muted, Row } from '../ui';
import { CancelReviewButton, EndBreakButton, FreshFixButton, RequestReviewButton, openCaptureFlow } from './actions';

const heroIcon: Record<Tone, typeof Info> = { info: Info, warning: AlertTriangle, success: CheckCircle2, danger: AlertCircle, neutral: Navigation };

/** The state of the shift, in the server's words: an icon disc in the state's colour, the title, the message. */
function Hero({ status, tone, title, children }: { status: SessionStatus; tone?: Tone; title?: string; children?: React.ReactNode }) {
  const g = shownGuidance(status);
  const tn = tone ?? g.tone;
  const t = toneColors[tn];
  const I = heroIcon[tn];
  return (
    <FadeIn>
      <View style={[st.hero, elevation.rest]} accessibilityRole="summary">
        <View style={[st.heroAccent, { backgroundColor: t.dot }]} />
        <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
          <View style={[st.heroIcon, { backgroundColor: t.bg }]}>
            <I size={24} color={t.fg} strokeWidth={2.2} />
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
              {/* The pill names the state only when the title says something else. */}
              {g.badge !== (title ?? g.title) ? <Badge label={g.badge} tone={tn} /> : <Text style={st.stateWord}>{status.session.shiftName} shift</Text>}
              <DemoBadge show={status.session.isSimulated} />
            </View>
          </View>
        </View>
        <Text style={[st.heroTitle, { color: tn === 'neutral' ? colors.navy : t.fg }]}>{title ?? g.title}</Text>
        {g.message ? <Text style={st.heroMsg}>{g.message}</Text> : null}
        {children}
      </View>
    </FadeIn>
  );
}

function BigNumber({ value, caption }: { value: string; caption: string }) {
  return (
    <View style={st.big} accessible accessibilityLabel={`${caption}: ${value}`}>
      <Text style={st.bigValue}>{value}</Text>
      <Text style={st.bigCaption}>{caption}</Text>
    </View>
  );
}

/** A short checklist of things the person can do right now. */
function Steps({ items }: { items: string[] }) {
  return (
    <View style={st.steps}>
      {items.map((s, i) => (
        <View key={s} style={st.step}>
          <View style={st.stepNum}>
            <Text style={st.stepNumText}>{i + 1}</Text>
          </View>
          <Text style={st.stepText}>{s}</Text>
        </View>
      ))}
    </View>
  );
}

/** Screen 8: outside the geofence / getting a fix / verifying arrival. */
export function OutsideGeofenceView({ status }: { status: SessionStatus }) {
  const s = status.session;
  const verifying = s.state === 'ARRIVAL_CANDIDATE';
  const waiting = s.lastDistanceM == null;
  return (
    <>
      <Hero status={status}>
        {!waiting ? <BigNumber value={fmtDistance(s.lastDistanceM)} caption={`to ${status.workplace.name} · within ${fmtDistance(status.workplace.radiusM)} needed`} /> : null}
      </Hero>
      {!verifying && !waiting ? <Muted center>GPS ±{s.lastAccuracyM == null ? '—' : Math.round(s.lastAccuracyM)} m · {fmtAgo(s.lastLocationAt)}</Muted> : null}
      <Button title="View map" variant="secondary" onPress={() => router.push('/map')} />
    </>
  );
}

/** Screen 9: GPS accuracy insufficient. */
export function AccuracyWarningView({ status }: { status: SessionStatus }) {
  const s = status.session;
  return (
    <>
      <Hero status={status} tone="warning">
        <BigNumber value={s.lastAccuracyM == null ? '—' : `±${Math.round(s.lastAccuracyM)} m`} caption={`GPS accuracy · ±${status.tracking.maxAccuracyM} m needed`} />
      </Hero>
      <Steps items={['Go near a window or step outside', 'Turn on “Precise location” for TimeSync']} />
      <FreshFixButton status={status} />
      {status.suggestReview ? (
        <Card tone="warning">
          <Body>At work but GPS stays weak? Ask your manager to check.</Body>
          <RequestReviewButton status={status} variant="primary" />
        </Card>
      ) : null}
    </>
  );
}

/** Screen 10: attendance ready. Camera opens ONLY from this button. */
export function AttendanceReadyView({ status }: { status: SessionStatus }) {
  const [busy, setBusy] = useState(false);
  const pending = status.session.state === 'ATTENDANCE_SUBMISSION_PENDING';
  return (
    <>
      <Hero status={status} tone="success" title="You're at work" />
      {pending ? <Muted>Not recorded yet — take the photo again.</Muted> : null}
      <Button
        title="Take attendance photo"
        loading={busy}
        onPress={async () => {
          setBusy(true);
          try {
            await openCaptureFlow(status);
          } finally {
            setBusy(false);
          }
        }}
        accessibilityHint="Asks for camera permission and opens the camera"
      />
    </>
  );
}

/** The shift as a line from start to end: filled up to now, with the check-in marked on it. */
function ShiftLine({ status, now }: { status: SessionStatus; now: number }) {
  const s = status.session;
  const start = Date.parse(s.scheduledStartAt);
  const end = Date.parse(s.scheduledEndAt);
  const span = Math.max(1, end - start);
  const pos = (t: number) => `${Math.round(Math.max(0, Math.min(1, (t - start) / span)) * 1000) / 10}%` as const;
  const checkIn = status.attendance ? Date.parse(status.attendance.recordedAt) : null;
  return (
    <View style={st.line} accessible accessibilityLabel={`Shift from ${fmtTime(s.scheduledStartAt)} to ${fmtTime(s.scheduledEndAt)}${checkIn ? `, checked in at ${fmtTime(status.attendance!.recordedAt)}` : ''}`}>
      <View style={st.lineTrack}>
        <View style={[st.lineFill, { width: pos(now) }]} />
        {checkIn ? <View style={[st.lineMark, { left: pos(checkIn) }]} /> : null}
      </View>
      <View style={st.lineLabels}>
        <Text style={st.lineLabel}>{fmtTime(s.scheduledStartAt)}</Text>
        <Text style={[st.lineLabel, { color: colors.navy, fontFamily: undefined, fontWeight: '700' }]}>Now {fmtTime(new Date(now).toISOString())}</Text>
        <Text style={st.lineLabel}>{fmtTime(s.scheduledEndAt)}</Text>
      </View>
    </View>
  );
}

/** Screen 13: live tracking after attendance (PRESENT). */
export function LiveTrackingView({ status }: { status: SessionStatus }) {
  const snap = useTrackingSnapshot();
  const now = useNow(10_000);
  return (
    <>
      <Hero status={status} />
      <Card>
        <ShiftLine status={status} now={now} />
        {status.attendance ? <Row label="Checked in" value={fmtTime(status.attendance.recordedAt)} strong /> : null}
        {status.attendance && !attendanceStatus(status.attendance.verificationStatus).counted ? <Row label="Status" value={`${attendanceStatus(status.attendance.verificationStatus).label} · not counted yet`} /> : null}
        {status.attendance?.isLate ? <Row label="Late by" value={`${status.attendance.lateByMinutes} min`} /> : null}
        <Row label="Last update" value={status.session.lastLocationAt ? fmtAgo(status.session.lastLocationAt, now) : '—'} />
        {snap.queueLength ? <Row label="Waiting to send" value={String(snap.queueLength)} /> : null}
        <Row label="Shift ends" value={fmtTime(status.session.scheduledEndAt)} />
      </Card>
    </>
  );
}

/** Screen 14: temporary / prolonged absence. */
export function AbsenceView({ status }: { status: SessionStatus }) {
  const now = useNow(15_000);
  const a = status.absence;
  const awayMin = a ? Math.max(0, Math.round((now - Date.parse(a.startedAt)) / 60_000)) : null;
  return (
    <>
      <Hero status={status}>
        {awayMin != null ? <BigNumber value={`${awayMin} min`} caption={a?.thresholdMinutes ? `away · limit ${a.thresholdMinutes} min` : 'away'} /> : null}
      </Hero>
      <Card>
        {a ? <Row label="Away since" value={fmtTime(a.startedAt)} /> : null}
        {a?.prolongedAt ? <Row label="Manager told" value={fmtTime(a.prolongedAt)} /> : null}
        <Row label="Distance" value={fmtDistance(status.session.lastDistanceM)} />
      </Card>
      <Muted center>Come back to be marked Present again.</Muted>
      <Button title="View map" variant="secondary" onPress={() => router.push('/map')} />
    </>
  );
}

/** On a declared break: elapsed time against the limit, and End break. */
export function OnBreakView({ status }: { status: SessionStatus }) {
  const now = useNow(15_000);
  const b = status.break;
  if (!b) return <Hero status={status} />;
  const took = Math.max(0, Math.round((now - Date.parse(b.startedAt)) / 60_000));
  const over = now > Date.parse(b.endsAt);
  return (
    <>
      <Hero status={status} tone={over ? 'warning' : 'info'} title={over ? 'Break time is over' : b.label}>
        <BigNumber value={`${took} min`} caption={over ? `limit ${b.maxMinutes} min · manager told` : `of ${b.maxMinutes} min · ends ${fmtTime(b.endsAt)}`} />
      </Hero>
      <Card>
        <Row label="Started" value={fmtTime(b.startedAt)} />
        <Row label="Type" value={`${b.label} (${b.paid ? 'paid' : 'unpaid'})`} />
        {b.note ? <Row label="Note" value={b.note} /> : null}
        {b.leftAt ? <Row label="Left at" value={fmtTime(b.leftAt)} /> : null}
      </Card>
      <EndBreakButton status={status} />
      <Muted center>Ends automatically when you're back.</Muted>
    </>
  );
}

/** On overtime: time since it started, where, and the reminder that it needs approval. */
export function OnOvertimeView({ status }: { status: SessionStatus }) {
  const now = useNow(15_000);
  const o = status.overtime;
  if (!o) return <Hero status={status} />;
  const took = Math.max(0, Math.round((now - Date.parse(o.startedAt)) / 60_000));
  const value = took >= 60 ? `${Math.floor(took / 60)} h ${took % 60} min` : `${took} min`;
  return (
    <>
      <Hero status={status} tone={status.session.isStale ? 'warning' : 'info'}>
        <BigNumber value={value} caption={`overtime since ${fmtTime(o.startedAt)} · shift ended ${fmtTime(status.session.scheduledEndAt)}`} />
      </Hero>
      <Card>
        {o.note ? <Row label="Working on" value={o.note} /> : null}
        <Row label="Last update" value={status.session.lastLocationAt ? fmtAgo(status.session.lastLocationAt, now) : '—'} />
        <Row label="From workplace" value={fmtDistance(status.session.lastDistanceM)} />
      </Card>
      <Muted center>Keep TimeSync running. If your phone stops sending location for an hour, overtime ends at the last location received.</Muted>
    </>
  );
}

/** After the scheduled end: offer overtime (the server decides when it is allowed). */
export function OvertimeOffer({ status }: { status: SessionStatus }) {
  if (!status.canStartOvertime) return null;
  return (
    <Card tone="info">
      <Text style={st.offerTitle}>Your shift has ended</Text>
      <Body>{`${status.session.shiftName} ended at ${fmtTime(status.session.scheduledEndAt)}. Still working? Start overtime with a selfie. It is paid once your manager approves it. Otherwise, end your shift.`}</Body>
      <Button title="Start overtime" onPress={() => router.push('/overtime')} accessibilityHint="Take a selfie to start overtime" />
    </Card>
  );
}

/** Screen 15: connection / tracking interruption. */
export function InterruptionView({ status }: { status: SessionStatus }) {
  return (
    <>
      <Hero status={status} tone="warning" />
      <Steps items={['Turn on mobile data or Wi-Fi', 'Turn on GPS (location)', 'Turn battery saver off for TimeSync']} />
      <Muted center>Last update {fmtAgo(status.session.lastLocationAt)}</Muted>
      <FreshFixButton status={status} title="Send my location now" />
      <Button title="Report a problem" variant="secondary" onPress={() => router.push({ pathname: '/account', params: { report: '1' } })} />
    </>
  );
}

/** Location permission revoked / location services off. */
export function PermissionRequiredView({ status, local }: { status: SessionStatus; local: PermissionReport | null }) {
  const servicesOff = local ? !local.locationServicesEnabled : false;
  const imprecise = !servicesOff && local?.precise === false;
  return (
    <>
      <Hero status={status} tone="danger" title={servicesOff ? 'Location services are off' : imprecise ? 'Precise location is off' : undefined} />
      <Steps
        items={
          servicesOff
            ? ['Pull down quick settings', 'Turn on Location (GPS)']
            : imprecise
              ? ['Open Settings → Apps → TimeSync', 'Location → turn on “Use precise location”']
              : ['Open Settings → Apps → TimeSync', 'Location → choose “Allow all the time”']
        }
      />
      {servicesOff && Platform.OS === 'android' ? <Button title="Turn on location" onPress={() => void Location.enableNetworkProviderAsync().catch(() => Linking.openSettings())} /> : null}
      <Button title="Open settings" onPress={() => void Linking.openSettings()} />
      <Button title="Resume tracking" variant="secondary" onPress={() => router.push({ pathname: '/permissions', params: { shiftId: status.session.shiftId, resume: '1' } })} />
      <RequestReviewButton status={status} />
    </>
  );
}

export function ReviewPendingView({ status }: { status: SessionStatus }) {
  return (
    <>
      <Hero status={status} />
      {status.review ? (
        <Card>
          <Row label="Requested" value={fmtTime(status.review.createdAt)} />
          <Body>“{status.review.reason}”</Body>
        </Card>
      ) : null}
      <CancelReviewButton status={status} />
    </>
  );
}

/** Fallback for any state without a dedicated component. */
export function GenericStateView({ status }: { status: SessionStatus }) {
  return <Hero status={status} />;
}

const st = StyleSheet.create({
  hero: { backgroundColor: colors.white, borderRadius: radius.lg, padding: space.xl, gap: space.md, overflow: 'hidden' },
  heroAccent: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 4 },
  stateWord: { ...type.smallStrong, color: colors.textMuted },
  line: { gap: space.sm, paddingBottom: space.md, marginBottom: space.xs, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  lineTrack: { height: 10, borderRadius: 5, backgroundColor: colors.navyMist, overflow: 'visible', justifyContent: 'center' },
  lineFill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 5, backgroundColor: colors.signal },
  lineMark: { position: 'absolute', width: 16, height: 16, marginLeft: -8, borderRadius: 8, backgroundColor: colors.white, borderWidth: 3, borderColor: colors.success },
  lineLabels: { flexDirection: 'row', justifyContent: 'space-between' },
  lineLabel: { ...type.caption, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  heroIcon: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  heroTitle: { ...type.title1 },
  heroMsg: { ...type.body, color: colors.text },
  big: { alignItems: 'flex-start', marginTop: space.sm, paddingTop: space.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, gap: 2 },
  bigValue: { ...type.numeral, color: colors.navy, fontVariant: ['tabular-nums'] },
  bigCaption: { ...type.small, color: colors.textMuted },
  offerTitle: { ...type.title3, color: colors.navy },
  steps: { gap: space.sm },
  step: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: colors.white, borderRadius: radius.md, paddingVertical: space.md, paddingHorizontal: space.md },
  stepNum: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.navySoft, alignItems: 'center', justifyContent: 'center' },
  stepNumText: { ...type.smallStrong, color: colors.navy },
  stepText: { ...type.body, color: colors.text, flex: 1 },
});
