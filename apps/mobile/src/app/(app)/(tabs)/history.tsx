/** Screen 17: attendance history (/me/attendance) as a month-grouped timeline, with a dispute action per record. */
import { useMemo, useState } from 'react';
import { LayoutAnimation, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { CalendarX2, ChevronDown, FileText, Flag, MessageSquareWarning } from 'lucide-react-native';
import { Text } from '../../../components/text';
import { SavedOnPhone } from '../../../components/SyncStatus';
import { FadeIn } from '../../../components/motion';
import { Badge, DemoBadge, EmptyState, ErrorState, List, ListItem, Loading, ReasonModal, Screen, SectionHeader } from '../../../components/ui';
import { api, errorMessage } from '../../../lib/api/client';
import type { AttendanceHistory, AttendanceHistoryItem, ReviewItem } from '../../../lib/api/types';
import { attendanceStatus, hoursMinutes as hm } from '../../../lib/attendance-status';
import { fmtDate, fmtDateTime, fmtDistance, fmtTime } from '../../../lib/format';
import { qk, queryClient } from '../../../lib/queryClient';
import { stateLabel } from '../../../lib/states';
import { haptic } from '../../../lib/feedback';
import { colors, elevation, family, radius, space, toneColors, type } from '../../../lib/theme';
import { Dialog } from '../../../lib/dialog';

const REQUEST_KIND: Record<string, string> = { MANUAL_REVIEW: 'Manual review', DISPUTE: 'Dispute', TECHNICAL_ISSUE: 'Technical issue' };
const REQUEST_STATUS: Record<string, string> = { OPEN: 'Waiting', APPROVED: 'Approved', REJECTED: 'Not approved' };

type Filter = 'all' | 'late' | 'pending' | 'overtime';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'late', label: 'Late' },
  { key: 'pending', label: 'Not counted' },
  { key: 'overtime', label: 'Overtime' },
];
const matches = (a: AttendanceHistoryItem, f: Filter) =>
  f === 'all' ? true : f === 'late' ? a.is_late : f === 'pending' ? !attendanceStatus(a.verification_status).counted : !!a.overtime_status;

/** Overtime after the shift and where its approval stands (only approved overtime is paid). */
function OvertimeBadge({ a }: { a: AttendanceHistoryItem }) {
  const worked = a.overtime_claimed_minutes ?? 0;
  switch (a.overtime_status) {
    case 'RUNNING':
      return <Badge label={`On overtime · ${hm(worked)}`} tone="info" />;
    case 'PENDING':
      return <Badge label={`+${hm(worked)} overtime · waiting approval`} tone="warning" />;
    case 'REJECTED':
      return <Badge label={`${hm(worked)} overtime not approved`} tone="danger" />;
    case 'APPROVED':
      return <Badge label={`+${hm(a.overtime_minutes)} overtime approved`} tone="success" />;
    default:
      return null;
  }
}

const monthKey = (d: string) => d.slice(0, 7);
const monthLabel = (d: string) => new Date(`${d.slice(0, 7)}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

export default function HistoryScreen() {
  const history = useQuery({ queryKey: qk.history, queryFn: () => api<AttendanceHistory>('/me/attendance?limit=60') });
  const reviews = useQuery({ queryKey: qk.reviews, queryFn: () => api<ReviewItem[]>('/me/reviews') });
  const [disputing, setDisputing] = useState<AttendanceHistoryItem | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<string | null>(null);
  const refresh = () => {
    void history.refetch();
    void reviews.refetch();
  };

  const attendance = history.data?.attendance ?? [];
  const summary = useMemo(() => {
    const counted = attendance.filter((a) => attendanceStatus(a.verification_status).counted);
    const minutes = counted.reduce((n, a) => n + (a.worked_minutes ?? 0), 0);
    const onTime = counted.length ? Math.round((counted.filter((a) => !a.is_late).length / counted.length) * 100) : null;
    return { days: counted.length, hours: Math.round(minutes / 60), onTime };
  }, [attendance]);
  const groups = useMemo(() => {
    const g: { key: string; label: string; items: AttendanceHistoryItem[] }[] = [];
    for (const a of attendance.filter((x) => matches(x, filter))) {
      const k = monthKey(a.shift_date);
      const last = g[g.length - 1];
      if (last?.key === k) last.items.push(a);
      else g.push({ key: k, label: monthLabel(a.shift_date), items: [a] });
    }
    return g;
  }, [attendance, filter]);

  if (history.isPending) return <Loading label="Loading history…" />;
  if (!history.data)
    return (
      <Screen>
        <SavedOnPhone />
        <ErrorState message={errorMessage(history.error)} onRetry={refresh} />
      </Screen>
    );
  const { sessions } = history.data;
  const openDisputes = new Set((reviews.data ?? []).filter((r) => r.kind === 'DISPUTE' && r.status === 'OPEN').map((r) => r.attendance_id));
  const attendedSessionDates = new Set(attendance.map((a) => `${a.shift_date}|${a.shift_name}`));
  const missed = sessions.filter((s) => s.ended_at && !attendedSessionDates.has(`${s.shift_date}|${s.shift_name}`));

  const toggle = (id: string) => {
    LayoutAnimation.configureNext(LayoutAnimation.create(220, 'easeInEaseOut', 'opacity'));
    haptic.select();
    setOpen((o) => (o === id ? null : id));
  };

  return (
    <Screen onRefresh={refresh} refreshing={history.isFetching} contentStyle={{ paddingTop: space.sm }}>
      <SavedOnPhone />

      {attendance.length ? (
        <FadeIn>
          <View style={[st.summary, elevation.rest]}>
            <SummaryStat value={String(summary.days)} label="Days counted" />
            <View style={st.sumSep} />
            <SummaryStat value={`${summary.hours} h`} label="Hours worked" />
            <View style={st.sumSep} />
            <SummaryStat value={summary.onTime == null ? '—' : `${summary.onTime}%`} label="On time" />
          </View>
        </FadeIn>
      ) : null}

      <FadeIn index={1}>
        <List>
          <ListItem icon={FileText} iconTone="brand" title="Monthly statement" subtitle="Day by day, with totals and a PDF to keep or share" onPress={() => router.push('/month-statement')} last />
        </List>
      </FadeIn>

      {attendance.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.chips} style={{ marginHorizontal: -20 }}>
          {FILTERS.map((f) => {
            const on = f.key === filter;
            const n = attendance.filter((a) => matches(a, f.key)).length;
            return (
              <Pressable
                key={f.key}
                onPress={() => {
                  haptic.select();
                  LayoutAnimation.configureNext(LayoutAnimation.create(200, 'easeInEaseOut', 'opacity'));
                  setFilter(f.key);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                accessibilityLabel={`${f.label}, ${n}`}
                style={[st.chip, on && st.chipOn]}
              >
                <Text style={[st.chipText, on && { color: colors.white }]}>{f.label}</Text>
                <Text style={[st.chipCount, on && { color: colors.onNavyMuted }]}>{n}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}

      {attendance.length === 0 ? <EmptyState icon={CalendarX2} title="No attendance yet" message="Records appear here after the server confirms your attendance." /> : null}
      {attendance.length > 0 && groups.length === 0 ? <EmptyState icon={CalendarX2} title="Nothing here" message="No records match this filter." action="Show all" onAction={() => setFilter('all')} /> : null}

      {groups.map((g, gi) => (
        <FadeIn key={g.key} index={gi + 2}>
          <SectionHeader title={g.label} />
          <View style={[st.timeline, elevation.rest]}>
            {g.items.map((a, i) => (
              <DayRow
                key={a.id}
                a={a}
                last={i === g.items.length - 1}
                expanded={open === a.id}
                onToggle={() => toggle(a.id)}
                disputeOpen={a.verification_status === 'DISPUTED' || openDisputes.has(a.id)}
                onDispute={() => setDisputing(a)}
              />
            ))}
          </View>
        </FadeIn>
      ))}

      {missed.length ? (
        <>
          <SectionHeader title="Shifts without attendance" />
          <List>
            {missed.map((s, i) => (
              <ListItem
                key={s.id}
                icon={CalendarX2}
                iconTone="warning"
                title={`${fmtDate(s.shift_date)} · ${s.shift_name}`}
                subtitle={`${stateLabel(s.state)} · ended ${fmtDateTime(s.ended_at)}${s.termination_reason ? ` · ${s.termination_reason}` : ''}`}
                last={i === missed.length - 1}
              />
            ))}
          </List>
        </>
      ) : null}

      {reviews.data && reviews.data.length ? (
        <>
          <SectionHeader title="Your requests" />
          <List>
            {reviews.data.map((r, i) => (
              <View key={r.id} style={[st.request, i < reviews.data!.length - 1 && st.divider]}>
                <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center', flexWrap: 'wrap' }}>
                  <MessageSquareWarning size={16} color={colors.navy} strokeWidth={2} />
                  <Text style={st.requestKind}>{REQUEST_KIND[r.kind] ?? r.kind.replace('_', ' ')}</Text>
                  <Badge label={REQUEST_STATUS[r.status] ?? r.status} tone={r.status === 'OPEN' ? 'warning' : r.status === 'APPROVED' ? 'success' : r.status === 'REJECTED' ? 'danger' : 'neutral'} />
                </View>
                <Text style={st.requestText}>{r.reason}</Text>
                <Text style={st.small}>
                  {fmtDateTime(r.created_at)}
                  {r.resolution_note ? ` · ${r.resolution_note}` : ''}
                </Text>
              </View>
            ))}
          </List>
        </>
      ) : null}

      <ReasonModal
        visible={disputing !== null}
        title="Dispute attendance record"
        description={disputing ? `${fmtDate(disputing.shift_date)} · ${disputing.shift_name}, recorded at ${fmtTime(disputing.recorded_at)}. Explain what is wrong.` : ''}
        submitLabel="Send dispute"
        onCancel={() => setDisputing(null)}
        onSubmit={async (reason) => {
          if (!disputing) return;
          await api('/me/issues', { method: 'POST', body: { kind: 'DISPUTE', attendanceId: disputing.id, reason } });
          setDisputing(null);
          void queryClient.invalidateQueries({ queryKey: qk.history });
          void queryClient.invalidateQueries({ queryKey: qk.reviews });
          Dialog.alert('Dispute sent', 'Your administrator has been notified.');
        }}
      />
    </Screen>
  );
}

function SummaryStat({ value, label }: { value: string; label: string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', gap: 2 }} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={st.sumValue}>{value}</Text>
      <Text style={st.small}>{label}</Text>
    </View>
  );
}

/** One day: a date block, what happened, its status; tap to see the evidence and the dispute action. */
function DayRow({ a, last, expanded, onToggle, disputeOpen, onDispute }: { a: AttendanceHistoryItem; last: boolean; expanded: boolean; onToggle: () => void; disputeOpen: boolean; onDispute: () => void }) {
  const v = attendanceStatus(a.verification_status);
  const d = new Date(`${a.shift_date}T00:00:00`);
  const t = toneColors[v.tone];
  return (
    <View style={!last && st.divider}>
      <Pressable onPress={onToggle} accessibilityRole="button" accessibilityState={{ expanded }} accessibilityLabel={`${fmtDate(a.shift_date)}, ${a.shift_name}, ${v.label}, recorded at ${fmtTime(a.recorded_at)}`} android_ripple={{ color: colors.navySoft }} style={st.day}>
        <View style={[st.dateBlock, { backgroundColor: v.counted ? colors.navyMist : t.bg }]}>
          <Text style={st.dateNum}>{d.getDate()}</Text>
          <Text style={st.dateDow}>{d.toLocaleDateString('en-IN', { weekday: 'short' }).toUpperCase()}</Text>
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <Text style={st.dayTitle} numberOfLines={1}>
              {fmtTime(a.recorded_at)}
              <Text style={st.daySub}>{`  ·  ${a.shift_name}`}</Text>
            </Text>
            <DemoBadge show={a.is_simulated} />
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View style={[st.dot, { backgroundColor: t.dot }]} />
            <Text style={[st.small, { color: v.counted ? colors.textMuted : t.fg }]} numberOfLines={1}>
              {v.label}
              {a.is_late ? ` · late ${a.late_by_minutes} min` : ''}
              {a.worked_minutes != null ? ` · ${hm(a.worked_minutes)}${a.in_progress ? ' so far' : ''}` : ''}
            </Text>
          </View>
        </View>
        <View style={{ transform: [{ rotate: expanded ? '180deg' : '0deg' }] }}>
          <ChevronDown size={18} color={colors.textFaint} strokeWidth={2.2} />
        </View>
      </Pressable>
      {expanded ? (
        <View style={st.detail}>
          <Detail label="Shift" value={`${a.shift_name} · ${a.workplace_name}`} />
          <Detail label="Arrival" value={a.is_late ? `Late by ${a.late_by_minutes} min` : 'On time'} />
          {a.evidence_distance_m != null ? <Detail label="From centre" value={`${fmtDistance(a.evidence_distance_m)}${a.evidence_accuracy_m != null ? ` (±${Math.round(a.evidence_accuracy_m)} m)` : ''}`} /> : null}
          {a.away_minutes > 0 ? <Detail label="Away" value={`${a.away_minutes} min`} /> : null}
          {a.pending_minutes != null ? <Text style={st.note}>{hm(a.pending_minutes)} waiting for your manager. Not counted yet.</Text> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            <OvertimeBadge a={a} />
            {a.left_early ? <Badge label="Left early" tone="warning" /> : null}
          </View>
          {a.risk_flags?.includes('OFFLINE_CAPTURE') ? <Text style={st.note}>Saved on your phone without a connection and sent later.</Text> : null}
          {a.verification_status === 'VOIDED' ? (
            <Text style={st.note}>
              {a.face_review === 'REJECTED'
                ? `The face check was rejected${a.face_review_note ? `: ${a.face_review_note}` : '.'} Speak to your manager if this is wrong.`
                : a.rejection_note
                  ? `Your manager did not accept this record: ${a.rejection_note}`
                  : 'This record does not count. Speak to your manager if this is wrong.'}
            </Text>
          ) : null}
          {disputeOpen ? (
            <Text style={st.note}>Dispute submitted — your administrator will review it.</Text>
          ) : a.verification_status !== 'VOIDED' ? (
            <Pressable onPress={onDispute} accessibilityRole="button" accessibilityHint="Ask your administrator to review this record" hitSlop={8} style={st.disputeBtn}>
              <Flag size={16} color={colors.orange} strokeWidth={2.2} />
              <Text style={st.disputeText}>Dispute this record</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <View style={st.detailRow}>
      <Text style={st.small}>{label}</Text>
      <Text style={st.detailValue}>{value}</Text>
    </View>
  );
}

const st = StyleSheet.create({
  summary: { flexDirection: 'row', backgroundColor: colors.white, borderRadius: radius.lg, paddingVertical: space.lg },
  sumSep: { width: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  sumValue: { ...type.title2, fontFamily: family.extrabold, color: colors.navy, fontVariant: ['tabular-nums'] },
  small: { ...type.small, color: colors.textMuted },
  chips: { gap: space.sm, paddingHorizontal: 20 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 38, borderRadius: radius.pill, paddingHorizontal: space.md + 2, backgroundColor: colors.white, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { ...type.smallStrong, color: colors.navy },
  chipCount: { ...type.caption, color: colors.textFaint },
  timeline: { backgroundColor: colors.white, borderRadius: radius.lg, overflow: 'hidden', marginTop: space.md },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  day: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md, minHeight: 72 },
  dateBlock: { width: 48, height: 52, borderRadius: radius.sm + 2, alignItems: 'center', justifyContent: 'center' },
  dateNum: { fontFamily: family.extrabold, fontSize: 20, lineHeight: 22, color: colors.navy },
  dateDow: { ...type.overline, fontSize: 10, color: colors.textMuted },
  dayTitle: { ...type.bodyStrong, color: colors.text, flexShrink: 1, fontVariant: ['tabular-nums'] },
  daySub: { fontFamily: family.medium, color: colors.textMuted },
  dot: { width: 7, height: 7, borderRadius: 4 },
  detail: { paddingLeft: space.lg + 48 + space.md, paddingRight: space.lg, paddingBottom: space.lg, gap: space.sm },
  detailRow: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  detailValue: { ...type.smallStrong, color: colors.text, flexShrink: 1, textAlign: 'right' },
  note: { ...type.small, color: colors.textMuted },
  disputeBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingVertical: space.xs, marginTop: space.xs },
  disputeText: { ...type.smallStrong, color: colors.orange },
  request: { padding: space.lg, gap: 6 },
  requestKind: { ...type.smallStrong, color: colors.navy },
  requestText: { ...type.body, color: colors.text },
});
