/** Request a salary advance or a loan: type, amount, months to repay, reason, with an estimate at 0%. */
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../components/text';
import { Button, Card, Field, H2, Muted, Screen } from '../../components/ui';
import { api, errorMessage } from '../../lib/api/client';
import { estimateText, MAX_INSTALMENTS, parseAmount, requestErrors, TYPE_LABEL, type LoanType, type MyLoanDetail } from '../../lib/loans';
import { inr } from '../../lib/money';
import { qk, queryClient } from '../../lib/queryClient';
import { colors, font, space } from '../../lib/theme';
import { Dialog } from '../../lib/dialog';

const TYPES: Array<{ value: LoanType; label: string; hint: string }> = [
  { value: 'ADVANCE', label: 'Salary advance', hint: 'Part of your salary early, no interest, repaid in 1–3 months' },
  { value: 'LOAN', label: 'Loan', hint: 'A larger amount repaid in monthly instalments (up to 60)' },
];

export default function LoanRequestScreen() {
  const [type, setType] = useState<LoanType>('ADVANCE');
  const [amount, setAmount] = useState('');
  const [months, setMonths] = useState(1);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const max = MAX_INSTALMENTS[type];
  const errors = requestErrors({ type, amount, instalments: months, reason });
  const value = parseAmount(amount);
  const estimate = value ? estimateText(value, months, inr) : null;

  const pickType = (t: LoanType) => {
    setType(t);
    setMonths((m) => Math.min(m, MAX_INSTALMENTS[t]));
  };
  const step = (by: number) => setMonths((m) => Math.max(1, Math.min(max, m + by)));

  const submit = async () => {
    setTried(true);
    if (Object.keys(errors).length) return;
    setBusy(true);
    setError(null);
    try {
      const d = await api<MyLoanDetail>('/me/loans', { method: 'POST', body: { type, amount: value, instalments: months, reason: reason.trim() } });
      void queryClient.invalidateQueries({ queryKey: qk.loans });
      router.replace({ pathname: '/loan', params: { id: d.id } });
      Dialog.alert('Request sent', 'Your supervisor and the next approvers are told. You will see each answer here.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Card>
        <H2>What do you need?</H2>
        <View style={st.types} accessibilityRole="radiogroup">
          {TYPES.map((t) => (
            <Pressable
              key={t.value}
              onPress={() => pickType(t.value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: type === t.value }}
              accessibilityLabel={`${t.label}. ${t.hint}`}
              style={[st.type, type === t.value && st.typeSel]}
            >
              <Text style={[st.typeTitle, type === t.value && st.selText]}>{t.label}</Text>
              <Text style={[st.typeHint, type === t.value && st.selText]}>{t.hint}</Text>
            </Pressable>
          ))}
        </View>

        <Field label="Amount (₹)" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="e.g. 10000" maxLength={12} error={tried ? errors.amount : null} />

        <Text style={st.label}>Repay over</Text>
        <View style={st.stepper}>
          <StepButton label="−" onPress={() => step(-1)} accessibilityLabel="One month fewer" disabled={months <= 1} />
          <Text style={st.count} accessibilityLiveRegion="polite" accessibilityLabel={`${months} month${months === 1 ? '' : 's'}`}>
            {months} month{months === 1 ? '' : 's'}
          </Text>
          <StepButton label="+" onPress={() => step(1)} accessibilityLabel="One month more" disabled={months >= max} />
        </View>
        {type === 'LOAN' ? (
          <View style={st.quick}>
            {[6, 12, 24, 36].map((n) => (
              <Pressable key={n} onPress={() => setMonths(n)} accessibilityRole="button" accessibilityState={{ selected: months === n }} style={[st.chip, months === n && st.typeSel]}>
                <Text style={[st.chipText, months === n && st.selText]}>{n} months</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {tried && errors.instalments ? <Text style={st.error}>{errors.instalments}</Text> : null}

        <Field label="Reason" value={reason} onChangeText={setReason} multiline maxLength={500} placeholder="e.g. school fees, medical bill" error={tried ? errors.reason : null} />
      </Card>

      <Card tone="info">
        <H2>Estimate</H2>
        <Text style={st.estimate} accessibilityLiveRegion="polite">{estimate ?? 'Enter the amount to see the monthly instalment.'}</Text>
        <Muted>{type === 'ADVANCE' ? 'An advance has no interest.' : 'Shown without interest. Interest, if any, is set by your accountant.'} Approvers may lower the amount or the months; you will see the final schedule here once approved.</Muted>
      </Card>

      {error ? <Text style={st.error} accessibilityLiveRegion="assertive">{error}</Text> : null}
      <Button title={`Send ${TYPE_LABEL[type].toLowerCase()} request`} onPress={() => void submit()} loading={busy} />
    </Screen>
  );
}

function StepButton({ label, onPress, accessibilityLabel, disabled }: { label: string; onPress: () => void; accessibilityLabel: string; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled: !!disabled }} style={({ pressed }) => [st.step, pressed && { opacity: 0.7 }, disabled && { opacity: 0.4 }]}>
      <Text style={st.stepText}>{label}</Text>
    </Pressable>
  );
}

const st = StyleSheet.create({
  types: { gap: space.sm },
  type: { minHeight: 56, padding: space.md, borderRadius: 12, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.white },
  typeSel: { backgroundColor: colors.navy, borderColor: colors.navy },
  typeTitle: { fontSize: font.md, fontWeight: '700', color: colors.text },
  typeHint: { fontSize: font.sm, color: colors.textMuted },
  selText: { color: colors.white },
  label: { fontSize: font.sm, fontWeight: '600', color: colors.text },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  step: { width: 48, height: 48, borderRadius: 24, borderWidth: 1.5, borderColor: colors.navy, alignItems: 'center', justifyContent: 'center' },
  stepText: { fontSize: 24, fontWeight: '700', color: colors.navy, lineHeight: 26 },
  count: { minWidth: 110, textAlign: 'center', fontSize: font.xl, fontWeight: '800', color: colors.navy },
  quick: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { minHeight: 44, paddingHorizontal: space.md, borderRadius: 999, borderWidth: 1.5, borderColor: colors.border, justifyContent: 'center', backgroundColor: colors.white },
  chipText: { fontSize: font.sm, fontWeight: '600', color: colors.text },
  estimate: { fontSize: font.lg, fontWeight: '700', color: colors.navy },
  error: { color: colors.danger, fontSize: font.sm },
});
