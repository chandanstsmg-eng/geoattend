import { useCallback, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Banknote, Building2, ClipboardList, Map, Megaphone, Palmtree, Play, Siren, Smartphone } from 'lucide-react-native';
import { runPhoneChecks } from '../../../lib/phone-health';
import { api, errorMessage } from '../../../lib/api/client';
import type { AttendanceHistory, Earnings, SessionStatus, ShiftView, Task } from '../../../lib/api/types';
import { attendanceStatus, hoursMinutes, recordForToday, shownGuidance } from '../../../lib/attendance-status';
import { inr } from '../../../lib/money';
import { statutoryTotal } from '../../../lib/pay-lines';
import { qk } from '../../../lib/queryClient';
import { Text } from '../../../components/text';
import { StatusCard } from '../../../components/StatusCard';
import { SyncBanner } from '../../../components/SyncStatus';
import { TrackingBanners, TrackingStrip } from '../../../components/TrackingBanners';
import { ShiftDial } from '../../../components/shift-dial';
import { useStatusBar } from '../../../components/chrome';
import { FadeIn, PressableScale } from '../../../components/motion';
import { Badge, Banner, Button, DemoBadge, ErrorState, List, ListItem, Loading, Screen, SectionHeader, type Icon } from '../../../components/ui';
import { useAuth } from '../../../lib/auth';
import { fmtDate, fmtDays, fmtTime, localISODate } from '../../../lib/format';
import { useAssignment, useNow, useStatus, useTrackingSnapshot } from '../../../lib/hooks';
import { colors, elevation, GUTTER, radius, space, type } from '../../../lib/theme';
import { startShift } from '../../../lib/start-shift';
import { haptic } from '../../../lib/feedback';

function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export default function HomeScreen() {
  useStatusBar('light');
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const assignment = useAssignment();
  const statusQ = useStatus({ poll: true });
  const snap = useTrackingSnapshot();
  const now = useNow(30_000);
  const earnings = useQuery({ queryKey: qk.earnings, queryFn: () => api<Earnings>('/me/earnings'), staleTime: 5 * 60_000 });
  const tasks = useQuery({ queryKey: qk.tasks, queryFn: () => api<Task[]>('/tasks/mine') });
  const tasksToDo = (tasks.data ?? []).filter((t) => t.status === 'OPEN' || t.status === 'REOPENED').length;
  const messages = useQuery({ queryKey: ['me', 'messages'], queryFn: () => api<Array<{ read_at: string | null }>>('/broadcasts/mine') });
  const unreadMessages = (messages.data ?? []).filter((m) => !m.read_at).length;
  const history = useQuery({ queryKey: qk.history, queryFn: () => api<AttendanceHistory>('/me/attendance?limit=60') });
  const [phoneIssues, setPhoneIssues] = useState<{ fail: number; warn: number } | null>(null);
  useFocusEffect(
    useCallback(() => {
      void runPhoneChecks().then((c) => {
        const fail = c.filter((x) => x.level === 'fail').length;
        // Expo Go's "screen off" limitation is expected while testing; do not nag about it on Home.
        const warn = c.filter((x) => x.level === 'warn' && x.key !== 'background').length;
        setPhoneIssues(fail || warn ? { fail, warn } : null);
      });
    }, []),
  );
  // Only a pull shows the spinner: tying it to the 15-second poll made the screen flicker.
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    haptic.select();
    void Promise.allSettled([assignment.refetch(), statusQ.refetch(), tasks.refetch(), messages.refetch(), earnings.refetch(), history.refetch()]).finally(() => setRefreshing(false));
  };

  if (assignment.isPending) return <Loading label="Loading your day…" />;
  if (assignment.isError && !assignment.data) {
    return (
      <Screen onRefresh={refresh} refreshing={refreshing} edges={['top', 'bottom']}>
        <ErrorState message={errorMessage(assignment.error)} onRetry={refresh} />
        {/* Help must not depend on a connection. The shift screen stays out of reach here: without the assignment it cannot apply the selfie rules. */}
        <Button title="SOS — get help" variant="danger" icon={Siren} onPress={() => router.push('/sos')} accessibilityHint="Opens emergency help" />
      </Screen>
    );
  }
  const a = assignment.data!;
  // Prefer the live status query; fall back to the assignment's snapshot while it loads.
  const status = statusQ.data !== undefined ? statusQ.data : a.openSession && a.openSession.tracking.shouldTrack ? a.openSession : null;
  const activeShifts = a.shifts.filter((s) => s.isActive);
  const localToday = localISODate();
  const holidayToday = (a.holidays ?? []).find((h) => h.holiday_date === localToday);
  const startable = activeShifts.find((s) => s.current && !s.current.completed);
  const completedToday = activeShifts.find((s) => s.current?.completed);
  const upcoming = activeShifts
    .filter((s) => s.next)
    .sort((x, y) => Date.parse(x.next!.windowOpensAt) - Date.parse(y.next!.windowOpensAt))[0];
  const firstName = a.employee.fullName.split(' ')[0];
  const showEarnings = !!earnings.data && (!!earnings.data.estimate || earnings.data.payslips.length > 0);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.white} colors={[colors.navy, colors.signal]} progressViewOffset={insets.top} />}
        contentContainerStyle={{ paddingBottom: space.xxxl }}
      >
        {/* ── Hero: who, and the shift right now ── */}
        <View style={[st.hero, { paddingTop: insets.top + space.lg }]}>
          <View style={st.heroTop}>
            <View style={{ flex: 1 }}>
              <Text style={st.greet}>{greeting(new Date(now))}</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                <Text style={st.name} numberOfLines={1}>
                  {firstName}
                </Text>
                <DemoBadge show={a.employee.isDemo || user?.isDemo} />
              </View>
              <Text style={st.meta} numberOfLines={1}>
                {[a.employee.employeeCode, a.employee.designation].filter(Boolean).join(' · ') || a.employee.email}
              </Text>
            </View>
            <PressableScale onPress={() => router.push('/sos')} feedback="tap" accessibilityRole="button" accessibilityLabel="SOS — get help" style={st.sos} scaleTo={0.92}>
              <Siren size={18} color={colors.white} strokeWidth={2.4} />
              <Text style={st.sosText}>SOS</Text>
            </PressableScale>
          </View>

          {status ? (
            <LiveHero status={status} now={now} />
          ) : (
            <IdleHero startable={startable} completed={!!completedToday} upcoming={upcoming} onStart={() => startable && startShift(a, startable.id)} holiday={holidayToday?.name} onLeave={!!a.leaveToday} />
          )}
        </View>

        {/* ── The day, on the canvas ── */}
        <View style={st.body}>
          <View style={{ gap: space.sm }}>
            {unreadMessages ? <Banner tone="info" title={`${unreadMessages} new announcement${unreadMessages > 1 ? 's' : ''}`} actionLabel="Read" onPress={() => router.push('/messages')} /> : null}
            {user?.mustChangePassword ? <Banner tone="warning" title="Change your temporary password" actionLabel="Change" onPress={() => router.push('/account')} /> : null}
            {statusQ.isError && statusQ.data !== undefined ? <Banner tone="warning" title="Offline — last known status" message="Starting a new shift needs a connection." /> : null}
            <SyncBanner />
            {phoneIssues ? (
              <Banner
                tone={phoneIssues.fail ? 'danger' : 'warning'}
                title={phoneIssues.fail ? 'Phone not ready for attendance' : `${phoneIssues.warn} phone setting${phoneIssues.warn > 1 ? 's' : ''} to fix`}
                actionLabel="Fix now"
                onPress={() => router.push('/phone-check')}
              />
            ) : null}
            {holidayToday && !status ? <Banner tone="success" title={`Holiday today: ${holidayToday.name}`} /> : null}
            {a.leaveToday && !status ? (
              <Banner
                tone="success"
                title={a.leaveToday.half_day ? 'Half-day leave today' : 'You are on leave today'}
                message={a.leaveToday.half_day ? undefined : `Until ${fmtDate(a.leaveToday.end_date)}`}
                actionLabel="View"
                onPress={() => router.push('/leave')}
              />
            ) : null}
            {status ? <TrackingBanners status={status} /> : null}
            {!status && snap.meta.stopped && Date.now() - Date.parse(snap.meta.stopped.at) < 12 * 3600_000 ? (
              <Banner tone="info" title="Tracking stopped" message={`${snap.meta.stopped.reason} · ${fmtTime(snap.meta.stopped.at)}`} />
            ) : null}
            {!status && !a.noticeAcknowledged ? <Banner tone="info" title="Accept the privacy notice" actionLabel="Open" onPress={() => router.push('/privacy')} /> : null}
            {!status && a.faceEnrollment?.required && !a.faceEnrollment.enrolled ? <Banner tone="info" title="Set up face photos" actionLabel="Start" onPress={() => router.push('/face-enroll')} /> : null}
          </View>

          {status ? (
            <FadeIn index={0}>
              <StatusCard status={status} />
            </FadeIn>
          ) : null}

          <TodaySummary records={history.data?.attendance ?? []} />

          <FadeIn index={1}>
            <QuickActions
              items={[
                { icon: Palmtree, label: 'Leave', onPress: () => router.push('/leave') },
                { icon: Banknote, label: 'Earnings', onPress: () => router.push('/earnings') },
                { icon: ClipboardList, label: 'Tasks', badge: tasksToDo, onPress: () => router.push('/tasks') },
                { icon: Megaphone, label: 'News', badge: unreadMessages, onPress: () => router.push('/messages') },
              ]}
            />
          </FadeIn>

          {showEarnings ? (
            <FadeIn index={2}>
              <PressableScale onPress={() => router.push('/earnings')} accessibilityRole="button" accessibilityLabel="My earnings" scaleTo={0.985} style={[st.earn, elevation.rest]}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={st.overline}>{earnings.data!.estimate ? 'EARNED SO FAR THIS MONTH' : 'LATEST PAYSLIP'}</Text>
                  <Text style={st.money}>{inr(earnings.data!.estimate ? earnings.data!.estimate.result?.net : earnings.data!.payslips[0]?.net_amount)}</Text>
                  {earnings.data!.estimate && statutoryTotal(earnings.data!.estimate.result) > 0 ? <Text style={st.small}>After PF, ESI, tax and other deductions</Text> : null}
                </View>
                <View style={st.earnGo}>
                  <ArrowRight size={20} color={colors.navy} strokeWidth={2.2} />
                </View>
              </PressableScale>
            </FadeIn>
          ) : null}

          <SectionHeader title="Where you work" />
          <FadeIn index={3}>
            {a.workplace ? (
              <List>
                <ListItem icon={Building2} iconTone="brand" title={a.workplace.name} subtitle={a.workplace.address ?? undefined} trailing={<DemoBadge show={a.workplace.isDemo} />} />
                {!a.workplace.isActive ? (
                  <View style={{ padding: space.md }}>
                    <Banner tone="warning" title="Workplace disabled" />
                  </View>
                ) : null}
                <ListItem icon={Map} title="View map" subtitle={`Attendance area: ${Math.round(a.workplace.radiusM)} m around the site`} onPress={() => router.push('/map')} last />
              </List>
            ) : (
              <Banner tone="warning" title="Not assigned to a workplace" message="Contact your administrator to be assigned to a workplace and shift." />
            )}
          </FadeIn>

          {a.workplace && activeShifts[0] ? <MyRules shift={startable ?? upcoming ?? activeShifts[0]} radiusM={a.workplace.radiusM} /> : null}

          {activeShifts.length ? (
            <>
              <SectionHeader title="Your shifts" />
              <FadeIn index={4}>
                <List>
                  {activeShifts.map((s, i) => (
                    <ShiftRow key={s.id} shift={s} last={i === activeShifts.length - 1} />
                  ))}
                </List>
              </FadeIn>
            </>
          ) : null}

          {!phoneIssues && !status ? (
            <Button title="Run a phone check" variant="ghost" icon={Smartphone} onPress={() => router.push('/phone-check')} accessibilityHint="Checks location, GPS, battery and notification settings" />
          ) : null}
        </View>
      </ScrollView>
      {/* The status bar is transparent (edge to edge): keep it on navy while the page scrolls under it. */}
      <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: insets.top, backgroundColor: colors.navy }} />
    </View>
  );
}

/** The hero while a shift is open: the dial fills from start to end, the state reads in the middle. */
function LiveHero({ status, now }: { status: SessionStatus; now: number }) {
  const g = shownGuidance(status);
  const s = status.session;
  const start = Date.parse(s.scheduledStartAt);
  const end = Date.parse(s.scheduledEndAt);
  const progress = end > start ? (now - start) / (end - start) : 0;
  const left = Math.max(0, Math.round((end - now) / 60_000));
  const toneColor = g.tone === 'danger' ? '#FF9B92' : g.tone === 'warning' ? '#FFC46B' : g.tone === 'success' ? '#7FE0A8' : colors.onNavyMuted;
  const leftText = left >= 60 ? `${Math.floor(left / 60)}h ${String(left % 60).padStart(2, '0')}m` : `${left}m`;
  return (
    <FadeIn style={st.heroBody}>
      <ShiftDial progress={progress} accessibilityLabel={`${s.shiftName}, ${Math.round(Math.max(0, Math.min(1, progress)) * 100)} percent through`}>
        <View style={[st.livePill, { borderColor: toneColor }]}>
          <View style={[st.liveDot, { backgroundColor: toneColor }]} />
          <Text style={[st.liveText, { color: toneColor }]} numberOfLines={1}>
            {g.badge}
          </Text>
        </View>
        <Text style={st.dialBig} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
          {left > 0 ? leftText : 'Ended'}
        </Text>
        <Text style={st.dialCaption}>{left > 0 ? 'left in shift' : 'shift time is over'}</Text>
      </ShiftDial>
      <View style={{ alignItems: 'center', gap: space.xs }}>
        {/* The pill already says the state; the title adds the server's words only when they say more. */}
        <Text style={st.heroTitle}>{g.title !== g.badge ? g.title : `${s.shiftName} shift`}</Text>
        <Text style={st.heroSub}>{`${fmtTime(s.scheduledStartAt)} – ${fmtTime(s.scheduledEndAt)}`}</Text>
      </View>
      <TrackingStrip status={status} onDark />
      <Button title="Continue shift" icon={ArrowRight} iconEnd onPress={() => router.push('/shift')} accessibilityHint="Opens your live shift screen" style={{ alignSelf: 'stretch' }} />
    </FadeIn>
  );
}

/** The hero when no shift is open: ready to start, done for the day, or what comes next. */
function IdleHero({ startable, completed, upcoming, onStart, holiday, onLeave }: { startable?: ShiftView; completed: boolean; upcoming?: ShiftView; onStart: () => void; holiday?: string; onLeave: boolean }) {
  const title = startable ? 'Ready to start' : completed ? 'Shift completed' : holiday ? 'Enjoy the holiday' : onLeave ? 'You are on leave' : 'No shift right now';
  const line = startable
    ? `${startable.name} · ${fmtTime(startable.current!.startsAt)}–${fmtTime(startable.current!.endsAt)}`
    : upcoming?.next
      ? `Next: ${upcoming.name} · ${fmtDate(upcoming.next.shiftDate)}, ${fmtTime(upcoming.next.startsAt)}`
      : completed
        ? 'Nice work today.'
        : 'Nothing scheduled yet.';
  return (
    <FadeIn style={st.heroBody}>
      <ShiftDial progress={completed ? 1 : 0} color={completed ? '#7FE0A8' : colors.signal}>
        <Text style={st.dialKicker}>{startable ? 'STARTS' : upcoming?.next ? 'NEXT SHIFT' : completed ? 'DONE' : 'TODAY'}</Text>
        <Text style={st.dialBig} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
          {startable ? fmtTime(startable.current!.startsAt) : upcoming?.next ? fmtTime(upcoming.next.startsAt) : completed ? '✓' : '—'}
        </Text>
        {!startable && upcoming?.next ? <Text style={st.dialCaption}>{fmtDate(upcoming.next.shiftDate)}</Text> : null}
      </ShiftDial>
      <View style={{ alignItems: 'center', gap: space.xs }}>
        <Text style={st.heroTitle}>{title}</Text>
        <Text style={st.heroSub}>{line}</Text>
      </View>
      {startable ? <Button title="Start shift" icon={Play} onPress={onStart} accessibilityHint="Explains location tracking, then starts your shift" style={{ alignSelf: 'stretch' }} /> : null}
    </FadeIn>
  );
}

/** A row of the things people reach for most, as icon tiles. */
function QuickActions({ items }: { items: { icon: Icon; label: string; badge?: number; onPress: () => void }[] }) {
  return (
    <View style={st.quick}>
      {items.map(({ icon: I, label, badge, onPress }) => (
        <PressableScale key={label} onPress={onPress} accessibilityRole="button" accessibilityLabel={badge ? `${label}, ${badge} new` : label} style={st.quickItem} scaleTo={0.94}>
          <View style={[st.quickIcon, elevation.rest]}>
            <I size={22} color={colors.navy} strokeWidth={2} />
            {badge ? (
              <View style={st.quickBadge}>
                <Text style={st.quickBadgeText}>{badge > 9 ? '9+' : badge}</Text>
              </View>
            ) : null}
          </View>
          <Text style={st.quickLabel}>{label}</Text>
        </PressableScale>
      ))}
    </View>
  );
}

/** Today at a glance. Hidden until there is a record; a pending one says plainly that it does not count yet. */
function TodaySummary({ records }: { records: AttendanceHistory['attendance'] }) {
  const r = recordForToday(records, localISODate());
  if (!r) return null;
  const v = attendanceStatus(r.verification_status);
  return (
    <FadeIn>
      <View style={[st.today, elevation.rest, !v.counted && { backgroundColor: colors.warningSoft }]}>
        <View style={st.todayHead}>
          <Text style={st.overline}>TODAY</Text>
          <Badge label={v.label} tone={v.tone} />
        </View>
        <View style={st.todayStats}>
          <View style={{ flex: 1 }}>
            <Text style={st.todayValue}>{fmtTime(r.recorded_at)}</Text>
            <Text style={st.small}>Checked in</Text>
          </View>
          {r.worked_minutes != null ? (
            <View style={{ flex: 1 }}>
              <Text style={st.todayValue}>{hoursMinutes(r.worked_minutes)}</Text>
              <Text style={st.small}>{r.in_progress ? 'Worked so far' : 'Worked'}</Text>
            </View>
          ) : null}
        </View>
        {r.pending_minutes != null ? <Text style={st.small}>{hoursMinutes(r.pending_minutes)} waiting for your manager. Not counted yet.</Text> : null}
      </View>
    </FadeIn>
  );
}

/** The rules that decide "late", "away" and "present" — in plain words, so nobody is surprised. */
function MyRules({ shift, radiusM }: { shift: ShiftView; radiusM: number }) {
  const [h, m] = shift.startTime.split(':').map(Number);
  const by = new Date(2000, 0, 1, h, m + (shift.arrivalGraceMinutes ?? 0));
  const arriveBy = `${String(by.getHours()).padStart(2, '0')}:${String(by.getMinutes()).padStart(2, '0')}`;
  return (
    <FadeIn>
      <SectionHeader title="Your rules" />
      <View style={[st.rules, elevation.rest]}>
        <Rule value={arriveBy} label="Arrive by" />
        <View style={st.ruleSep} />
        <Rule value={`${Math.round(radiusM)} m`} label="Attendance area" />
        {shift.absenceThresholdMinutes ? (
          <>
            <View style={st.ruleSep} />
            <Rule value={`${shift.absenceThresholdMinutes} min`} label="Step out up to" />
          </>
        ) : null}
      </View>
    </FadeIn>
  );
}
function Rule({ value, label }: { value: string; label: string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', gap: 2, paddingHorizontal: space.xs }} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={st.ruleValue}>{value}</Text>
      <Text style={[st.small, { textAlign: 'center' }]}>{label}</Text>
    </View>
  );
}

/** "30 Oct", "30 Oct – 5 Nov" or "from 30 Oct" for the rostered dates that matter now; null when open-ended from the past. */
function rosterDates(shift: ShiftView): string | null {
  const today = localISODate();
  const r = (shift.ranges ?? []).filter((x) => !x.to || x.to >= today).sort((x, y) => x.from.localeCompare(y.from))[0];
  if (!r) return null;
  if (r.to === r.from) return fmtDate(r.from);
  if (r.to) return `${fmtDate(r.from)} – ${fmtDate(r.to)}`;
  return r.from > today ? `from ${fmtDate(r.from)}` : null;
}

function ShiftRow({ shift, last }: { shift: ShiftView; last?: boolean }) {
  const label = shift.current ? (shift.current.completed ? 'Completed' : 'Window open') : shift.next ? `Next ${fmtDate(shift.next.shiftDate)}` : '';
  return (
    <ListItem
      title={shift.name}
      subtitle={`${shift.workplace?.name ? `${shift.workplace.name} · ` : ''}${shift.startTime}–${shift.endTime} · ${rosterDates(shift) ?? fmtDays(shift.daysOfWeek)}`}
      trailing={label ? <Badge label={label} tone={shift.current && !shift.current.completed ? 'success' : 'neutral'} /> : undefined}
      onPress={() => router.push({ pathname: '/shift-details', params: { shiftId: shift.id } })}
      accessibilityLabel={`${shift.name}, ${shift.startTime} to ${shift.endTime}. ${label}. Show details`}
      last={last}
    />
  );
}

const st = StyleSheet.create({
  hero: { backgroundColor: colors.navy, paddingHorizontal: GUTTER, paddingBottom: space.xxxl + space.md, borderBottomLeftRadius: radius.xl + 4, borderBottomRightRadius: radius.xl + 4 },
  heroTop: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  greet: { ...type.small, color: colors.onNavyMuted },
  name: { ...type.title1, color: colors.white, flexShrink: 1 },
  meta: { ...type.small, color: colors.onNavyFaint, marginTop: 2 },
  sos: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 44, paddingHorizontal: space.md + 2, borderRadius: radius.pill, backgroundColor: colors.danger },
  sosText: { ...type.smallStrong, color: colors.white, letterSpacing: 1 },
  heroBody: { alignItems: 'center', gap: space.lg, marginTop: space.xl },
  dialKicker: { ...type.overline, color: colors.onNavyFaint },
  dialBig: { ...type.numeral, fontSize: 40, lineHeight: 46, color: colors.white, fontVariant: ['tabular-nums'], textAlign: 'center', alignSelf: 'stretch' },
  dialCaption: { ...type.small, color: colors.onNavyMuted, textAlign: 'center' },
  livePill: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, marginBottom: 4, maxWidth: 150 },
  liveDot: { width: 7, height: 7, borderRadius: 4 },
  liveText: { ...type.caption },
  heroTitle: { ...type.title2, color: colors.white, textAlign: 'center' },
  heroSub: { ...type.body, color: colors.onNavyMuted, textAlign: 'center' },
  body: { paddingHorizontal: GUTTER, marginTop: -space.xxl, gap: space.lg },
  overline: { ...type.overline, color: colors.textMuted },
  small: { ...type.small, color: colors.textMuted },
  money: { ...type.numeralSm, color: colors.navy, fontVariant: ['tabular-nums'] },
  earn: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: colors.white, borderRadius: radius.lg, padding: space.lg + 2 },
  earnGo: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.navySoft, alignItems: 'center', justifyContent: 'center' },
  quick: { flexDirection: 'row', justifyContent: 'space-between' },
  quickItem: { alignItems: 'center', gap: space.sm, width: 72 },
  quickIcon: { width: 60, height: 60, borderRadius: radius.lg, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' },
  quickBadge: { position: 'absolute', top: -4, right: -4, minWidth: 20, height: 20, borderRadius: 10, backgroundColor: colors.signal, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5, borderWidth: 2, borderColor: colors.bg },
  quickBadgeText: { ...type.caption, fontSize: 10, color: colors.white },
  quickLabel: { ...type.caption, color: colors.text },
  today: { backgroundColor: colors.white, borderRadius: radius.lg, padding: space.lg + 2, gap: space.md },
  todayHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  todayStats: { flexDirection: 'row', gap: space.lg },
  todayValue: { ...type.numeralSm, color: colors.navy, fontVariant: ['tabular-nums'] },
  rules: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.white, borderRadius: radius.lg, paddingVertical: space.lg, marginTop: space.md },
  ruleSep: { width: StyleSheet.hairlineWidth, alignSelf: 'stretch', backgroundColor: colors.border },
  ruleValue: { ...type.title3, color: colors.navy, fontVariant: ['tabular-nums'] },
});
