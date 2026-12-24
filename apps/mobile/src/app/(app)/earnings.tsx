/** My earnings: this month so far (an estimate) and published payslips (the month approved and processed). */
import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { CalendarRange, FileText, Info, Landmark, ReceiptText, WalletCards } from 'lucide-react-native';
import { Text } from '../../components/text';
import { FadeIn } from '../../components/motion';
import { Badge, EmptyState, ErrorState, List, ListItem, Loading, Row, Screen, SectionHeader } from '../../components/ui';
import { api, errorMessage } from '../../lib/api/client';
import type { Earnings } from '../../lib/api/types';
import { inr, monthName } from '../../lib/money';
import { payLines } from '../../lib/pay-lines';
import { qk } from '../../lib/queryClient';
import { colors, elevation, family, radius, space, type } from '../../lib/theme';

export default function EarningsScreen() {
  const q = useQuery({ queryKey: qk.earnings, queryFn: () => api<Earnings>('/me/earnings') });
  if (q.isPending) return <Loading label="Loading earnings…" />;
  if (!q.data)
    return (
      <Screen>
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      </Screen>
    );
  const { estimate: e, payslips, month } = q.data;
  const lines = e ? payLines(e.result, e.adjustments, e.lines) : [];
  const added = lines.filter((l) => l.amount > 0).reduce((n, l) => n + l.amount, 0);
  const taken = lines.filter((l) => l.amount < 0).reduce((n, l) => n - l.amount, 0);
  const gross = e ? Math.max(1, (e.result?.basic ?? 0) + added) : 1;
  const netShare = e ? Math.max(0, Math.min(1, (e.result?.net ?? 0) / gross)) : 0;

  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isFetching} contentStyle={{ paddingTop: space.sm }}>
      {e ? (
        <FadeIn>
          <View style={[st.hero, elevation.rest]}>
            <Text style={st.overline}>{`${monthName(month)} · so far`.toUpperCase()}</Text>
            <Text style={st.big} accessibilityLabel={`Estimated take-home ${inr(e.result.net)}`}>
              {inr(e.result.net)}
            </Text>
            <Text style={st.small}>Estimated take-home pay</Text>

            {/* Where the money goes: take-home and deductions as one bar. */}
            <View style={st.bar} accessible accessibilityLabel={`Take-home ${inr(e.result.net)}, deductions ${inr(taken)}`}>
              <View style={[st.barNet, { flex: netShare }]} />
              <View style={[st.barCut, { flex: 1 - netShare }]} />
            </View>
            <View style={st.legend}>
              <Legend color={colors.navy} label="Take-home" value={inr(e.result.net)} />
              <Legend color={colors.signal} label="Deductions" value={inr(taken)} />
            </View>

            <View style={st.stats}>
              {[
                ['Present', e.attendance.present],
                ['Paid leave', e.attendance.paidLeave],
                ['Absent', e.attendance.absent],
                ['Overtime h', +(e.attendance.overtimeMinutes / 60).toFixed(1)],
              ].map(([l, v], i) => (
                <View key={l as string} style={[st.stat, i > 0 && st.statSep]} accessible accessibilityLabel={`${l}: ${v}`}>
                  <Text style={st.statValue}>{v as number}</Text>
                  <Text style={st.statLabel}>{l}</Text>
                </View>
              ))}
            </View>
          </View>
        </FadeIn>
      ) : (
        <EmptyState icon={WalletCards} title="No estimate for this month" message="Your employer has not set your pay in TimeSync yet, or this month is already approved — your payslip appears below once your employer publishes it." />
      )}

      {e ? (
        <FadeIn index={1}>
          <SectionHeader title="How it adds up" />
          <View style={[st.surface, elevation.rest]}>
            {e.result ? <Row label="Basic" value={inr(e.result.basic)} strong /> : null}
            {lines.map((l) => (
              <View key={l.key} style={st.line}>
                <Text style={st.lineLabel}>{l.label}</Text>
                <Text style={[st.lineValue, l.amount > 0 && { color: colors.success }]}>{`${l.amount < 0 ? '−' : '+'}${inr(Math.abs(l.amount))}`}</Text>
              </View>
            ))}
            <View style={st.total}>
              <Text style={st.totalLabel}>Take-home so far</Text>
              <Text style={st.totalValue}>{inr(e.result.net)}</Text>
            </View>
            <View style={st.note}>
              <Info size={14} color={colors.textMuted} strokeWidth={2.2} />
              <Text style={[st.small, { flex: 1 }]}>An estimate from your attendance until today. The final amount is on your payslip once your employer approves the month and publishes the payslips.</Text>
            </View>
          </View>
        </FadeIn>
      ) : null}

      <SectionHeader title="Pay records" />
      <List>
        <ListItem icon={CalendarRange} iconTone="brand" title="Monthly statement" subtitle="Your attendance day by day, with a PDF" onPress={() => router.push('/month-statement')} />
        <ListItem icon={FileText} iconTone="brand" title="My documents" subtitle="Payslip PDFs, YTD and IT statements" onPress={() => router.push('/my-documents')} />
        <ListItem icon={Landmark} iconTone="brand" title="Advances & loans" subtitle="Request one and follow approval and repayment" onPress={() => router.push('/loans')} last />
      </List>

      <SectionHeader title="Payslips" />
      {payslips.length === 0 ? (
        <EmptyState icon={ReceiptText} title="No payslips yet" message="Payslips appear here once your employer approves a month and publishes the payslips." />
      ) : (
        <List>
          {payslips.map((p, i) => (
            <ListItem
              key={p.id}
              icon={ReceiptText}
              iconTone={p.status === 'PAID' ? 'success' : 'info'}
              title={monthName(p.month)}
              subtitle={inr(p.net_amount)}
              trailing={<Badge label={p.status === 'PAID' ? 'Paid' : 'Ready'} tone={p.status === 'PAID' ? 'success' : 'info'} />}
              onPress={() => router.push({ pathname: '/payslip', params: { id: p.id } })}
              accessibilityLabel={`Payslip for ${monthName(p.month)}, ${inr(p.net_amount)}`}
              last={i === payslips.length - 1}
            />
          ))}
        </List>
      )}
    </Screen>
  );
}

function Legend({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
      <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: color }} />
      <View>
        <Text style={st.legendLabel}>{label}</Text>
        <Text style={st.legendValue}>{value}</Text>
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  hero: { backgroundColor: colors.white, borderRadius: radius.lg, padding: space.xl, gap: space.xs },
  overline: { ...type.overline, color: colors.textMuted },
  big: { fontFamily: family.extrabold, fontSize: 44, lineHeight: 52, letterSpacing: -1.5, color: colors.navy, fontVariant: ['tabular-nums'] },
  small: { ...type.small, color: colors.textMuted },
  bar: { flexDirection: 'row', height: 12, borderRadius: 6, overflow: 'hidden', marginTop: space.lg, backgroundColor: colors.navyMist },
  barNet: { backgroundColor: colors.navy },
  barCut: { backgroundColor: colors.signal },
  legend: { flexDirection: 'row', gap: space.lg, marginTop: space.md },
  legendLabel: { ...type.caption, color: colors.textMuted },
  legendValue: { ...type.bodyStrong, color: colors.text, fontVariant: ['tabular-nums'] },
  stats: { flexDirection: 'row', marginTop: space.lg, paddingTop: space.lg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  stat: { flex: 1, alignItems: 'center', gap: 2 },
  statSep: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.border },
  statValue: { fontFamily: family.extrabold, fontSize: 22, lineHeight: 28, color: colors.navy, fontVariant: ['tabular-nums'] },
  statLabel: { ...type.caption, color: colors.textMuted },
  surface: { backgroundColor: colors.white, borderRadius: radius.lg, paddingHorizontal: space.lg + 2, paddingVertical: space.md, marginTop: space.md },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md, paddingVertical: 7 },
  lineLabel: { ...type.small, color: colors.textMuted, flex: 1 },
  lineValue: { ...type.bodyStrong, color: colors.text, fontVariant: ['tabular-nums'] },
  total: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: space.sm, paddingTop: space.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  totalLabel: { ...type.bodyStrong, color: colors.navy },
  totalValue: { fontFamily: family.extrabold, fontSize: 20, color: colors.navy, fontVariant: ['tabular-nums'] },
  note: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start', marginTop: space.md },
});
