import { StyleSheet, View } from 'react-native';
import { CheckCircle2, Clock3 } from 'lucide-react-native';
import { Text } from './text';
import type { SessionStatus } from '../lib/api/types';
import { attendanceStatus, shownGuidance } from '../lib/attendance-status';
import { fmtDistance, fmtTime } from '../lib/format';
import { colors, elevation, family, radius, space, toneColors, type } from '../lib/theme';
import { Badge, DemoBadge } from './ui';

/** The live status, rendered from the server's guidance: what is happening, and the three numbers behind it. */
export function StatusCard({ status }: { status: SessionStatus }) {
  const g = shownGuidance(status);
  const t = toneColors[g.tone];
  const s = status.session;
  const v = status.attendance ? attendanceStatus(status.attendance.verificationStatus) : null;
  return (
    <View
      accessible focusable={false}
      style={[st.card, elevation.rest]}
      accessibilityRole="summary"
      accessibilityLabel={`${g.title}. ${g.message}${status.attendance ? `. Checked in at ${fmtTime(status.attendance.recordedAt)}. ${v!.label}` : ''}`}
    >
      <View style={[st.accent, { backgroundColor: t.dot }]} />
      {g.badge !== g.title || s.isSimulated ? (
        <View style={st.top}>
          {g.badge !== g.title ? <Badge label={g.badge} tone={g.tone} /> : null}
          <DemoBadge show={s.isSimulated} />
        </View>
      ) : null}
      <Text style={[st.title, { color: g.tone === 'neutral' ? colors.navy : t.fg }]}>{g.title}</Text>
      {g.message ? <Text style={st.msg}>{g.message}</Text> : null}
      <View style={st.facts}>
        <Fact label="Distance" value={fmtDistance(s.lastDistanceM)} />
        <View style={st.sep} />
        <Fact label="Accuracy" value={s.lastAccuracyM == null ? '—' : `±${Math.round(s.lastAccuracyM)} m`} />
        <View style={st.sep} />
        <Fact label="Area" value={fmtDistance(status.workplace.radiusM)} />
      </View>
      {status.attendance ? (
        <View style={[st.recorded, { backgroundColor: v!.counted ? colors.successSoft : colors.warningSoft }]}>
          {v!.counted ? <CheckCircle2 size={16} color={colors.success} strokeWidth={2.4} /> : <Clock3 size={16} color={colors.warning} strokeWidth={2.4} />}
          <Text style={[st.recordedText, { color: v!.counted ? colors.success : colors.warning }]}>
            {v!.counted ? `Checked in at ${fmtTime(status.attendance.recordedAt)}` : `Checked in at ${fmtTime(status.attendance.recordedAt)} · ${v!.label} · not counted yet`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={st.fact}>
      <Text style={st.factValue}>{value}</Text>
      <Text style={st.factLabel}>{label}</Text>
    </View>
  );
}

const st = StyleSheet.create({
  card: { backgroundColor: colors.white, borderRadius: radius.lg, padding: space.lg + 2, paddingLeft: space.lg + 6, gap: space.sm, overflow: 'hidden' },
  accent: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 4 },
  top: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  title: { ...type.title2 },
  msg: { ...type.body, color: colors.text },
  facts: { flexDirection: 'row', alignItems: 'stretch', marginTop: space.sm, paddingTop: space.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  fact: { flex: 1, gap: 2 },
  sep: { width: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginHorizontal: space.md },
  factLabel: { ...type.caption, color: colors.textMuted },
  factValue: { fontFamily: family.extrabold, fontSize: 19, lineHeight: 24, color: colors.navy, fontVariant: ['tabular-nums'] },
  recorded: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: space.sm, marginTop: space.xs },
  recordedText: { ...type.smallStrong, flex: 1 },
});
