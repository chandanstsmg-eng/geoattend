/** Advances & loans: my requests with their status and how far along the approval chain they are. */
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../components/text';
import { useQuery } from '@tanstack/react-query';
import { Landmark } from 'lucide-react-native';
import { Badge, Button, Card, EmptyState, ErrorState, H2, Loading, Muted, Screen } from '../../components/ui';
import { ChainDots } from '../../components/loan-chain';
import { api, errorMessage } from '../../lib/api/client';
import { STATUS, statusLine, TYPE_LABEL, type MyLoan } from '../../lib/loans';
import { fmtDate } from '../../lib/format';
import { inr } from '../../lib/money';
import { qk } from '../../lib/queryClient';
import { colors, font, space } from '../../lib/theme';

export default function LoansScreen() {
  const q = useQuery({ queryKey: qk.loans, queryFn: () => api<{ items: MyLoan[] }>('/me/loans') });
  if (q.isPending) return <Loading label="Loading advances and loans…" />;
  const items = q.data?.items ?? [];

  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isFetching}>
      <Button title="Request advance / loan" onPress={() => router.push('/loan-request')} accessibilityHint="Ask for a salary advance or a loan, repaid from your pay" />
      {q.isError && !q.data ? <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} /> : null}
      {q.data && items.length === 0 ? (
        <EmptyState
          icon={Landmark}
          title="No requests yet"
          message="A salary advance is repaid from your next 1 to 3 payslips, without interest. A loan is repaid in monthly instalments (EMI); your accountant tells you the interest, if any."
        />
      ) : null}
      {items.length ? (
        <Card>
          <H2>My requests</H2>
          {items.map((l) => {
            const s = STATUS[l.status];
            const line = statusLine(l);
            return (
              <Pressable
                key={l.id}
                onPress={() => router.push({ pathname: '/loan', params: { id: l.id } })}
                accessibilityRole="button"
                accessibilityLabel={`${TYPE_LABEL[l.type]} ${inr(l.amount)}, ${line}. Open details`}
                style={({ pressed }) => [st.item, pressed && { backgroundColor: colors.navySoft }]}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={st.titleRow}>
                    <Text style={st.title}>{TYPE_LABEL[l.type]} {inr(l.amount)}</Text>
                    <Badge label={s.label} tone={s.tone} />
                  </View>
                  <Muted>
                    {fmtDate(l.createdAt.slice(0, 10))} · {line}
                    {l.status === 'ACTIVE' ? ` · ${inr(l.outstanding)} left to repay` : ''}
                  </Muted>
                  {l.status === 'PENDING' ? <ChainDots loan={l} /> : null}
                  {l.nextInstalment ? <Muted>Next: {inr(l.nextInstalment.amount)} from your pay ({l.nextInstalment.instalmentNo} of {l.nextInstalment.instalments})</Muted> : null}
                </View>
                <Text style={st.chev}>›</Text>
              </Pressable>
            );
          })}
        </Card>
      ) : null}
    </Screen>
  );
}

const st = StyleSheet.create({
  item: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 56, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: colors.border },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  title: { fontSize: font.md, fontWeight: '700', color: colors.text },
  chev: { fontSize: 24, color: colors.textFaint },
});
