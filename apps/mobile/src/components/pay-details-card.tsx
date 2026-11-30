/**
 * Read-only "Pay details" on the Account screen: the employee's own PF, UAN, ESI, PAN, Aadhaar and bank
 * account, each shown by its last 4 characters only (GET /me/pay-identity). Hidden when the server has no
 * such endpoint yet (404), refuses it or cannot be reached; changes are made by the employer.
 */
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Lock } from 'lucide-react-native';
import { api } from '../lib/api/client';
import { payDetailRows, type MyPayIdentity } from '../lib/pay-identity';
import { colors, elevation, radius, space, type } from '../lib/theme';
import { Text } from './text';
import { Row, SectionHeader } from './ui';

export function PayDetailsCard() {
  const [data, setData] = useState<MyPayIdentity | null>(null);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let live = true;
    api<MyPayIdentity>('/me/pay-identity').then(
      (p) => live && setData(p),
      () => live && setHidden(true),
    );
    return () => {
      live = false;
    };
  }, []);
  if (hidden || !data) return null;
  return (
    <>
      <SectionHeader title="Pay details" />
      <View style={[st.box, elevation.rest]}>
        {payDetailRows(data).map((r) => (
          <Row key={r.label} label={r.label} value={r.value} />
        ))}
        <View style={st.note}>
          <Lock size={14} color={colors.textMuted} strokeWidth={2.2} />
          <Text style={st.noteText}>Only the last 4 characters are shown. Ask your employer to correct anything here.</Text>
        </View>
      </View>
    </>
  );
}

const st = StyleSheet.create({
  box: { backgroundColor: colors.white, borderRadius: radius.lg, paddingHorizontal: space.lg + 2, paddingVertical: space.md },
  note: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start', marginTop: space.sm, paddingTop: space.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  noteText: { ...type.small, color: colors.textMuted, flex: 1 },
});
