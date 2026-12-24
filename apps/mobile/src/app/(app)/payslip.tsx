/** One published payslip, as a PDF to open, keep or share, and a share button for a text summary (WhatsApp, e-mail…). */
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Share, StyleSheet, View } from 'react-native';
import { Text } from '../../components/text';
import { useQuery } from '@tanstack/react-query';
import { Badge, Button, Card, ErrorState, H2, Loading, Muted, Row, Screen } from '../../components/ui';
import { api, errorMessage } from '../../lib/api/client';
import type { Payslip } from '../../lib/api/types';
import { inr, monthName } from '../../lib/money';
import { basisLines, payLines, statutoryTotal } from '../../lib/pay-lines';
import { colors, space } from '../../lib/theme';
import { openPdf } from '../../lib/open-pdf';
import { Dialog } from '../../lib/dialog';

export default function PayslipScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useQuery({ queryKey: ['me', 'payslip', id], queryFn: () => api<Payslip>(`/me/payslips/${id}`), enabled: !!id });
  const [saving, setSaving] = useState(false);
  if (q.isPending) return <Loading label="Loading payslip…" />;
  if (!q.data) return <Screen><ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} /></Screen>;
  const p = q.data;
  const { attendance: a, result: r } = p.data;
  const lines = payLines(r, p.data.adjustments, p.lines);
  const basis = basisLines(p.basis);
  const signed = (n: number) => `${n < 0 ? '−' : '+'}${inr(Math.abs(n))}`;

  const share = () => {
    const text = [
      `${p.company_name} — payslip for ${monthName(p.month)}`,
      `${p.data.employee.fullName} (${p.data.employee.employeeCode})`,
      `Present ${a.present} · paid leave ${a.paidLeave} · unpaid leave ${a.unpaidLeave} · holidays ${a.holidays} · absent ${a.absent}`,
      `Basic ${inr(r.basic)}`,
      ...lines.map((l) => `${l.label} ${signed(l.amount)}`),
      `Net pay ${inr(r.net)}`,
    ].filter(Boolean);
    void Share.share({ message: text.join('\n') });
  };

  const download = async () => {
    setSaving(true);
    try {
      await openPdf(`/me/payslips/${id}?format=pdf`, `payslip_${(p.data.employee.employeeCode || 'me').replace(/[^A-Za-z0-9_-]/g, '_')}_${p.month}.pdf`, `Payslip ${monthName(p.month)}`);
    } catch (err) {
      Dialog.alert('Could not download the PDF', errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen>
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <H2>{monthName(p.month)}</H2>
          <Badge label={p.status === 'PAID' ? 'Paid' : 'Ready'} tone={p.status === 'PAID' ? 'success' : 'info'} />
        </View>
        <Muted>{p.company_name}</Muted>
        <Text style={st.net}>{inr(r.net)}</Text>
        <Muted>Net pay</Muted>
      </Card>
      <Card>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <H2>Attendance</H2>
          <Muted>{`${a.daysInMonth} days in month`}</Muted>
        </View>
        <View style={st.stats}>
          {[
            ['Present', a.present],
            ['Paid leave', a.paidLeave],
            ['Unpaid', a.unpaidLeave],
            ['Holidays', a.holidays],
            ['Absent', a.absent],
          ].map(([label, value], i) => (
            <View key={label as string} style={[st.stat, i > 0 && st.statSep]} accessible focusable={false} accessibilityLabel={`${label}: ${value}`}>
              <Text style={st.statValue}>{value as number}</Text>
              <Text style={st.statLabel}>{label as string}</Text>
            </View>
          ))}
        </View>
        <Row label="Overtime" value={`${r.overtimeHours} h`} />
      </Card>
      <Card>
        <H2>Pay</H2>
        <Row label="Basic" value={inr(r.basic)} />
        {lines.map((l) => (
          <Row key={l.key} label={l.label} value={signed(l.amount)} />
        ))}
        <Row label="Net pay" value={inr(r.net)} strong />
        {r.carryForward > 0 ? <Muted>{inr(r.carryForward)} of your deductions could not be taken from this month’s pay and will be recovered next month.</Muted> : null}
        {statutoryTotal(r) > 0 && !basis.length ? <Muted>PF, ESI, professional tax and TDS are deducted as set up by your employer.</Muted> : null}
      </Card>
      {basis.length ? (
        <Card>
          <H2>How deductions were calculated</H2>
          {basis.map((b) => (
            <View key={b.code} style={st.basis}>
              <Text style={[st.basisLabel, !b.applied && st.basisOff]}>{b.label}</Text>
              <Text style={[st.basisText, !b.applied && st.basisOff]}>{b.text}</Text>
            </View>
          ))}
        </Card>
      ) : null}
      <Button title="Download PDF" onPress={() => void download()} loading={saving} accessibilityHint="Opens your payslip as a PDF that you can save or share" />
      <Button title="Share payslip" variant="secondary" onPress={share} />
    </Screen>
  );
}

const st = StyleSheet.create({
  net: { fontSize: 40, lineHeight: 46, letterSpacing: -1.2, fontWeight: '800', color: colors.navy, marginTop: space.sm, fontVariant: ['tabular-nums'] },
  stats: { flexDirection: 'row', marginVertical: space.sm, paddingVertical: space.md, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  stat: { flex: 1, alignItems: 'center', gap: 2 },
  statSep: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.border },
  statValue: { fontSize: 22, lineHeight: 28, fontWeight: '800', color: colors.navy, fontVariant: ['tabular-nums'] },
  statLabel: { fontSize: 11, fontWeight: '600', color: colors.textMuted },
  basis: { marginTop: space.sm },
  basisLabel: { fontSize: 14, fontWeight: '700', color: colors.navy },
  basisText: { fontSize: 14, lineHeight: 20, color: colors.navy },
  basisOff: { opacity: 0.65 },
});
