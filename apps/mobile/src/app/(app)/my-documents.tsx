/**
 * My documents: for a chosen financial year, my monthly payslips, my YTD pay statement and my IT
 * statement as PDFs, opened in the phone's viewer (lib/open-pdf: save, print or share from there).
 * Only processed months (payslips published) are in any document.
 */
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../components/text';
import { useQuery } from '@tanstack/react-query';
import { Badge, Button, Card, ErrorState, H2, Loading, Muted, Screen } from '../../components/ui';
import { api, errorMessage } from '../../lib/api/client';
import type { Earnings } from '../../lib/api/types';
import { localISODate } from '../../lib/format';
import { inr, monthName } from '../../lib/money';
import { openPdf } from '../../lib/open-pdf';
import { qk } from '../../lib/queryClient';
import { documentProblem, fyOf, fySpan, fyTitle, itFileName, itStatementPath, payslipFileName, payslipPath, payslipsInFy, shiftFy, ytdFileName, ytdPath } from '../../lib/my-documents';
import { colors, font, space, TOUCH } from '../../lib/theme';
import { Dialog } from '../../lib/dialog';

export default function MyDocumentsScreen() {
  const current = fyOf(localISODate());
  const [fy, setFy] = useState(current);
  const [busy, setBusy] = useState<string | null>(null);
  const q = useQuery({ queryKey: qk.earnings, queryFn: () => api<Earnings>('/me/earnings') });

  const open = async (key: string, path: string, name: string, title: string) => {
    if (busy) return;
    setBusy(key);
    try {
      await openPdf(path, name, title);
    } catch (err) {
      Dialog.alert(`Could not open ${title}`, documentProblem(err));
    } finally {
      setBusy(null);
    }
  };

  const picker = (
    <View style={st.picker}>
      <Pressable onPress={() => setFy(shiftFy(fy, -1))} accessibilityRole="button" accessibilityLabel="Previous financial year" style={({ pressed }) => [st.arrow, pressed && { opacity: 0.7 }]}>
        <Text style={st.arrowText}>‹</Text>
      </Pressable>
      <View style={{ alignItems: 'center' }} accessible accessibilityRole="header" accessibilityLabel={`Financial year ${fy}, ${fySpan(fy)}`}>
        <Text style={st.fy}>{fyTitle(fy)}</Text>
        <Text style={st.span}>{fySpan(fy)}</Text>
      </View>
      <Pressable
        onPress={() => fy < current && setFy(shiftFy(fy, 1))}
        disabled={fy >= current}
        accessibilityRole="button"
        accessibilityLabel="Next financial year"
        accessibilityState={{ disabled: fy >= current }}
        style={({ pressed }) => [st.arrow, fy >= current && { opacity: 0.3 }, pressed && { opacity: 0.7 }]}
      >
        <Text style={st.arrowText}>›</Text>
      </Pressable>
    </View>
  );

  if (q.isPending) return <Screen>{picker}<Loading label="Loading documents…" /></Screen>;
  if (!q.data) return <Screen>{picker}<ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} /></Screen>;
  const slips = payslipsInFy(q.data.payslips, fy);

  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isFetching}>
      {picker}
      <Card>
        <H2>Statements</H2>
        <Muted>From the processed months of {fyTitle(fy)}. Opens as a PDF that you can save or share.</Muted>
        <Button
          title={busy === 'ytd' ? 'Preparing…' : 'YTD pay statement'}
          variant="secondary"
          loading={busy === 'ytd'}
          disabled={!!busy && busy !== 'ytd'}
          onPress={() => void open('ytd', ytdPath(fy), ytdFileName(fy), `YTD pay statement ${fy}`)}
          accessibilityHint="Earnings, deductions and net pay month by month for this financial year"
        />
        <Button
          title={busy === 'it' ? 'Preparing…' : 'IT statement'}
          variant="secondary"
          loading={busy === 'it'}
          disabled={!!busy && busy !== 'it'}
          onPress={() => void open('it', itStatementPath(fy), itFileName(fy), `IT statement ${fy}`)}
          accessibilityHint="Taxable salary and TDS month by month. For information, not Form 16"
        />
      </Card>

      <Card>
        <H2>Payslips</H2>
        {slips.length === 0 ? <Muted>No published payslips in {fyTitle(fy)}.</Muted> : null}
        {slips.map((p) => {
          const key = `slip-${p.id}`;
          const mine = busy === key;
          return (
            <Pressable
              key={p.id}
              disabled={!!busy && !mine}
              onPress={() => void open(key, payslipPath(p.id), payslipFileName(p.month), `Payslip ${monthName(p.month)}`)}
              accessibilityRole="button"
              accessibilityLabel={`Payslip for ${monthName(p.month)}, ${inr(p.net_amount)}, open PDF`}
              accessibilityState={{ busy: mine, disabled: !!busy && !mine }}
              style={({ pressed }) => [st.slip, pressed && { backgroundColor: colors.navySoft }]}
            >
              <View style={{ flex: 1 }}>
                <Text style={st.slipMonth}>{monthName(p.month)}</Text>
                <Text style={st.slipNet}>{inr(p.net_amount)}</Text>
              </View>
              <Badge label={p.status === 'PAID' ? 'Paid' : 'Approved'} tone={p.status === 'PAID' ? 'success' : 'info'} />
              <Text style={st.pdf}>{mine ? 'Preparing…' : 'PDF'}</Text>
            </Pressable>
          );
        })}
      </Card>
    </Screen>
  );
}

const st = StyleSheet.create({
  picker: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  arrow: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  arrowText: { fontSize: 30, color: colors.navy },
  fy: { fontSize: font.lg, fontWeight: '800', color: colors.navy },
  span: { fontSize: font.sm, color: colors.textMuted },
  slip: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 56, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: colors.border },
  slipMonth: { fontSize: font.md, fontWeight: '700', color: colors.text },
  slipNet: { fontSize: font.sm, color: colors.textMuted },
  pdf: { fontSize: font.sm, fontWeight: '700', color: colors.navy, minWidth: 72, textAlign: 'right' },
});
