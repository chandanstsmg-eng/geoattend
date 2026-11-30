/** The approval chain of an advance or loan: a compact row of levels (list) or the full steps (detail). */
import { StyleSheet, View } from 'react-native';
import { Text } from './text';
import { chainSteps, type ChainStep, type LoanStep, type MyLoan } from '../lib/loans';
import { colors, font, space } from '../lib/theme';

const MARK: Record<ChainStep['state'], { ch: string; color: string; word: string }> = {
  done: { ch: '✓', color: colors.success, word: 'approved' },
  skipped: { ch: '–', color: colors.textFaint, word: 'skipped' },
  rejected: { ch: '✕', color: colors.danger, word: 'not approved' },
  current: { ch: '●', color: colors.warning, word: 'deciding now' },
  upcoming: { ch: '○', color: colors.textFaint, word: 'not yet' },
};

/** "✓ Supervisor › ● Manager › ○ Accountant", read out as words. */
export function ChainDots({ loan }: { loan: Pick<MyLoan, 'status' | 'stage'> & { steps?: LoanStep[] } }) {
  const steps = chainSteps(loan);
  if (!steps.length) return null;
  return (
    <View style={st.dots} accessible accessibilityLabel={`Approval: ${steps.map((s) => `${s.label} ${MARK[s.state].word}`).join(', ')}`}>
      {steps.map((s, i) => (
        <Text key={s.key} style={[st.dot, { color: MARK[s.state].color }]}>
          {i > 0 ? <Text style={st.sep}>{'  ›  '}</Text> : null}
          {MARK[s.state].ch} {s.label}
        </Text>
      ))}
    </View>
  );
}

/** Each level on its own line: who decided, their comment, or that it was skipped. */
export function ChainList({ loan }: { loan: Pick<MyLoan, 'status' | 'stage'> & { steps: LoanStep[] } }) {
  const steps = chainSteps(loan);
  return (
    <View accessibilityRole="list">
      {steps.map((s) => (
        <View key={s.key} style={st.row} accessible accessibilityLabel={`${s.label}: ${s.detail ?? MARK[s.state].word}${s.comment ? `. Comment: ${s.comment}` : ''}`}>
          <Text style={[st.mark, { color: MARK[s.state].color }]}>{MARK[s.state].ch}</Text>
          <View style={{ flex: 1 }}>
            <Text style={st.level}>{s.label}</Text>
            <Text style={st.detail}>{s.detail ?? 'Not reached yet'}</Text>
            {s.comment ? <Text style={st.comment}>“{s.comment}”</Text> : null}
          </View>
        </View>
      ))}
    </View>
  );
}

const st = StyleSheet.create({
  dots: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 2 },
  dot: { fontSize: font.sm, fontWeight: '600' },
  sep: { color: colors.textFaint, fontWeight: '400' },
  row: { flexDirection: 'row', gap: space.md, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: colors.border },
  mark: { width: 20, fontSize: font.lg, fontWeight: '800', textAlign: 'center' },
  level: { fontSize: font.md, fontWeight: '700', color: colors.text },
  detail: { fontSize: font.sm, color: colors.textMuted },
  comment: { fontSize: font.sm, color: colors.text, marginTop: 2 },
});
