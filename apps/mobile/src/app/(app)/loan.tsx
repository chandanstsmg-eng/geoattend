/** One advance or loan: terms, the approval chain, and after approval the monthly schedule. */
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from '../../components/text';
import { useQuery } from '@tanstack/react-query';
import { Badge, Banner, Button, Card, ErrorState, H2, Loading, Muted, Row, Screen } from '../../components/ui';
import { ChainList } from '../../components/loan-chain';
import { api, errorMessage } from '../../lib/api/client';
import { ROW_STATUS, STAGE_LABEL, STATUS, statusLine, TYPE_LABEL, type MyLoanDetail, type ScheduleRow } from '../../lib/loans';
import { fmtDate } from '../../lib/format';
import { inr, monthName } from '../../lib/money';
import { qk, queryClient } from '../../lib/queryClient';
import { colors, font, space } from '../../lib/theme';
import { Dialog } from '../../lib/dialog';

export default function LoanScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useQuery({ queryKey: [...qk.loans, id], queryFn: () => api<MyLoanDetail>(`/me/loans/${id}`), enabled: !!id });
  const [busy, setBusy] = useState(false);
  if (q.isPending) return <Loading label="Loading request…" />;
  if (!q.data) return <Screen><ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} /></Screen>;
  const l = q.data;
  const s = STATUS[l.status];

  const withdraw = () =>
    Dialog.alert('Withdraw this request?', `${TYPE_LABEL[l.type]} of ${inr(l.amount)}`, [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Withdraw',
        style: 'destructive',
        onPress: async () => {
          setBusy(true);
          try {
            const d = await api<MyLoanDetail>(`/me/loans/${l.id}/withdraw`, { method: 'POST' });
            queryClient.setQueryData([...qk.loans, id], d);
            void queryClient.invalidateQueries({ queryKey: qk.loans });
          } catch (e) {
            Dialog.alert('Could not withdraw', errorMessage(e));
          } finally {
            setBusy(false);
          }
        },
      },
    ]);

  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isFetching}>
      <Card>
        <View style={st.titleRow}>
          <H2>{TYPE_LABEL[l.type]}</H2>
          <Badge label={s.label} tone={s.tone} />
        </View>
        <Text style={st.big}>{inr(l.amount)}</Text>
        <Muted>{statusLine(l)}</Muted>
        {l.amount !== l.requestedAmount ? <Row label="You asked for" value={inr(l.requestedAmount)} /> : null}
        <Row label="Months to repay" value={l.instalments !== l.requestedInstalments ? `${l.instalments} (asked ${l.requestedInstalments})` : String(l.instalments)} />
        {l.emi != null ? <Row label="Monthly instalment" value={inr(l.emi)} strong /> : null}
        {l.approvedAt && l.type === 'LOAN' ? <Row label="Interest" value={l.annualRate > 0 ? `${l.annualRate}% a year` : 'None'} /> : null}
        {l.disbursedOn ? <Row label="Paid to you on" value={fmtDate(l.disbursedOn)} /> : null}
        {l.firstDeductionMonth ? <Row label="First deduction" value={monthName(l.firstDeductionMonth)} /> : null}
        {l.status === 'ACTIVE' || l.status === 'CLOSED' ? <Row label="Left to repay" value={inr(l.outstanding)} strong /> : null}
        {l.repaid.total > 0 ? <Row label="Repaid so far" value={inr(l.repaid.total)} /> : null}
        <Row label="Requested" value={fmtDate(l.createdAt.slice(0, 10))} />
        <Muted>{l.requestedBy.role === 'EMPLOYEE' ? `“${l.reason}”` : `Requested for you by ${l.requestedBy.fullName}: “${l.reason}”`}</Muted>
      </Card>

      {l.rejection ? <Banner tone="danger" title={`Not approved${l.rejection.stage ? ` by your ${STAGE_LABEL[l.rejection.stage].toLowerCase()}` : ''}`} message={l.rejection.reason} /> : null}
      {l.cancelReason ? <Banner tone="warning" title="Cancelled" message={l.cancelReason} /> : null}

      <Card>
        <H2>Approval</H2>
        <ChainList loan={l} />
        {l.status === 'PENDING' ? <Muted>Each level may approve, lower the amount or months, or say no. You get a notification when it is decided.</Muted> : null}
      </Card>

      {l.schedule.length ? (
        <Card>
          <H2>Repayment schedule</H2>
          <Muted>Taken from your pay each month. Paid months come from your approved payslips.</Muted>
          {l.schedule.map((r) => (
            <ScheduleLine key={`${r.month}-${r.instalmentNo}`} r={r} total={l.instalments} />
          ))}
        </Card>
      ) : null}

      {l.status === 'PENDING' ? <Button title="Withdraw request" variant="danger" onPress={withdraw} loading={busy} /> : null}
    </Screen>
  );
}

function ScheduleLine({ r, total }: { r: ScheduleRow; total: number }) {
  const status = ROW_STATUS[r.status];
  const amount = r.status === 'SKIPPED' ? 'Nothing taken' : inr(r.paid ?? r.emi);
  return (
    <View style={st.line} accessible accessibilityLabel={`${monthName(r.month)}, ${status}, ${amount}${r.interest > 0 ? `, including ${inr(r.interest)} interest` : ''}`}>
      <View style={{ flex: 1 }}>
        <Text style={st.lineMonth}>{monthName(r.month)}</Text>
        <Text style={st.lineSub}>
          {r.status === 'SKIPPED' ? 'Skipped' : `${r.instalmentNo} of ${total}`}
          {r.interest > 0 ? ` · ${inr(r.principal)} + ${inr(r.interest)} interest` : ''}
          {r.deferred > 0 ? ` · ${inr(r.deferred)} moved on` : ''}
        </Text>
      </View>
      <View style={{ alignItems: 'flex-end', gap: 2 }}>
        <Text style={st.lineAmount}>{amount}</Text>
        <Badge label={status} tone={r.status === 'PAID' ? 'success' : r.status === 'PARTIAL' ? 'warning' : r.status === 'SKIPPED' ? 'info' : 'neutral'} />
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  big: { fontSize: 32, fontWeight: '800', color: colors.navy },
  line: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: colors.border },
  lineMonth: { fontSize: font.md, fontWeight: '700', color: colors.text },
  lineSub: { fontSize: font.sm, color: colors.textMuted },
  lineAmount: { fontSize: font.md, fontWeight: '700', color: colors.text },
});
