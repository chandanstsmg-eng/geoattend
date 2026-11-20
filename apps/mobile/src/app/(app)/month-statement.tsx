/**
 * My monthly statement (/me/month-statement): the month's totals and each day as the employer sees
 * it, with the same statement as a PDF to open, keep or share.
 */
import { useState } from 'react';
import { Alert, Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { File, Paths } from 'expo-file-system';
import { Badge, Button, Card, ErrorState, H2, Loading, Muted, Row, Screen } from '../../components/ui';
import { api, apiFile, errorMessage } from '../../lib/api/client';
import { localISODate } from '../../lib/format';
import { monthName } from '../../lib/money';
import { dayStatus, hoursText, isQuietDay, shiftMonth, statementFileName, type MonthStatement, type MonthStatementDay } from '../../lib/month-statement';
import { colors, font, space, TOUCH } from '../../lib/theme';

/** Saves the PDF in the app's cache and hands it to the phone's viewer (which can share or save it). */
async function openPdf(month: string, code: string | null | undefined) {
  const { bytes, filename } = await apiFile(`/me/month-statement?month=${month}&format=pdf`);
  const file = new File(Paths.cache, filename && /\.pdf$/i.test(filename) ? filename.replace(/[^A-Za-z0-9._-]/g, '_') : statementFileName(month, code));
  file.create({ overwrite: true });
  await file.write(new Uint8Array(bytes));
  if (await File.canPreview(file, { mimeType: 'application/pdf' }).catch(() => false)) {
    await File.preview(file, { mimeType: 'application/pdf', title: `Statement ${monthName(month)}` });
    return;
  }
  // No viewer for PDFs: iOS can still share the file itself; Android needs a PDF app.
  if (Platform.OS === 'ios') await Share.share({ url: file.uri, title: `Statement ${monthName(month)}` });
  else Alert.alert('No app to open PDFs', 'Install a PDF viewer (for example Google Drive) and try again.');
}

function DayItem({ d }: { d: MonthStatementDay }) {
  const s = dayStatus(d);
  const quiet = isQuietDay(d.status);
  const shift = d.shifts.map((x) => `${x.name} ${x.start}–${x.end}`).join(', ');
  const times = d.checkIn || d.checkOut ? `${d.checkIn ?? '—'} – ${d.checkOut ?? '—'}` : null;
  return (
    <View
      style={[st.day, quiet && { opacity: 0.7 }]}
      accessible
      accessibilityLabel={[`${d.weekday} ${d.date.slice(8)}`, s.label, shift, times ? `in ${d.checkIn ?? 'none'}, out ${d.checkOut ?? 'none'}` : '', d.workedMinutes ? `worked ${hoursText(d.workedMinutes)}` : '', d.pendingMinutes ? `${hoursText(d.pendingMinutes)} waiting for check` : ''].filter(Boolean).join(', ')}
    >
      <View style={st.dayDate}>
        <Text style={st.dayNum}>{Number(d.date.slice(8))}</Text>
        <Text style={st.dayName}>{d.weekday}</Text>
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <View style={st.dayHead}>
          <Badge label={s.label} tone={s.tone} />
          {d.corrected ? <Text style={st.small}>corrected</Text> : null}
        </View>
        {shift ? <Text style={st.small}>{shift}</Text> : null}
        {times ? <Text style={st.times}>{times}{d.workedMinutes ? ` · ${hoursText(d.workedMinutes)}` : ''}</Text> : null}
        {d.overtimeMinutes ? <Text style={st.small}>Overtime {hoursText(d.overtimeMinutes)}</Text> : null}
        {d.lateMinutes ? <Text style={st.warn}>Late by {d.lateMinutes} min</Text> : null}
        {d.earlyLeaveMinutes ? <Text style={st.warn}>Left {d.earlyLeaveMinutes} min early</Text> : null}
        {d.pendingMinutes ? <Text style={st.warn}>{hoursText(d.pendingMinutes)} waiting for a manager — not counted yet</Text> : null}
        {d.notes ? <Text style={st.small}>{d.notes}</Text> : null}
      </View>
    </View>
  );
}

export default function MonthStatementScreen() {
  const current = localISODate().slice(0, 7);
  const [month, setMonth] = useState(current);
  const [saving, setSaving] = useState(false);
  const q = useQuery({ queryKey: ['me', 'month-statement', month], queryFn: () => api<MonthStatement>(`/me/month-statement?month=${month}`) });

  const download = async () => {
    setSaving(true);
    try {
      await openPdf(month, q.data?.employee.employeeCode);
    } catch (err) {
      Alert.alert('Could not download the PDF', errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const picker = (
    <View style={st.picker}>
      <Pressable onPress={() => setMonth(shiftMonth(month, -1))} accessibilityRole="button" accessibilityLabel="Previous month" style={({ pressed }) => [st.arrow, pressed && { opacity: 0.7 }]}>
        <Text style={st.arrowText}>‹</Text>
      </Pressable>
      <Text style={st.month} accessibilityRole="header">{monthName(month)}</Text>
      <Pressable onPress={() => month < current && setMonth(shiftMonth(month, 1))} disabled={month >= current} accessibilityRole="button" accessibilityLabel="Next month" accessibilityState={{ disabled: month >= current }} style={({ pressed }) => [st.arrow, month >= current && { opacity: 0.3 }, pressed && { opacity: 0.7 }]}>
        <Text style={st.arrowText}>›</Text>
      </Pressable>
    </View>
  );

  if (q.isPending) return <Screen>{picker}<Loading label="Loading statement…" /></Screen>;
  if (!q.data) return <Screen>{picker}<ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} /></Screen>;
  const d = q.data;
  const t = d.totals;

  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isFetching}>
      {picker}
      <Card>
        <Muted>{d.employee.fullName}{d.employee.employeeCode ? ` · ${d.employee.employeeCode}` : ''}{d.employee.workplace ? ` · ${d.employee.workplace.name}` : ''}</Muted>
        <View style={st.grid}>
          {[
            ['Present', t.present],
            ['Absent', t.absent],
            ['Leave', t.leave],
            ['Holidays', t.holidays],
          ].map(([l, v]) => (
            <View key={l as string} style={st.cell} accessible accessibilityLabel={`${l}: ${v}`}>
              <Text style={st.cellValue}>{v as number}</Text>
              <Text style={st.cellLabel}>{l}</Text>
            </View>
          ))}
        </View>
        <Row label="Rostered days" value={t.scheduled} />
        <Row label="Hours worked" value={hoursText(t.workedMinutes)} />
        {t.overtimeMinutes ? <Row label="Overtime" value={hoursText(t.overtimeMinutes)} /> : null}
        {t.lateDays ? <Row label="Late days" value={t.lateDays} /> : null}
        {t.leftEarlyDays ? <Row label="Left early" value={t.leftEarlyDays} /> : null}
        {t.attendancePercent != null ? <Row label="Attendance" value={`${t.attendancePercent}%`} /> : null}
        {t.pendingDays ? <Muted>{t.pendingDays} day{t.pendingDays === 1 ? '' : 's'} ({hoursText(t.pendingMinutes)}) waiting for a manager check. They count once approved.</Muted> : null}
        {d.countedUntil && d.countedUntil < d.to ? <Muted>Counted until {d.countedUntil.slice(8)} {monthName(month)}.</Muted> : null}
      </Card>
      <Button title="Download PDF" variant="secondary" onPress={() => void download()} loading={saving} accessibilityHint="Opens your statement as a PDF that you can save or share" />
      <Card>
        <H2>Day by day</H2>
        {d.days.length === 0 ? <Muted>No days in this month.</Muted> : d.days.map((x) => <DayItem key={x.date} d={x} />)}
      </Card>
    </Screen>
  );
}

const st = StyleSheet.create({
  picker: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  arrow: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: colors.navySoft },
  arrowText: { fontSize: 28, color: colors.navy, fontWeight: '700' },
  month: { flex: 1, textAlign: 'center', fontSize: font.lg, fontWeight: '700', color: colors.text },
  grid: { flexDirection: 'row', gap: space.sm, marginVertical: space.sm },
  cell: { flex: 1, backgroundColor: colors.navySoft, borderRadius: 10, paddingVertical: space.sm, alignItems: 'center' },
  cellValue: { fontSize: font.xl, fontWeight: '800', color: colors.navy },
  cellLabel: { fontSize: 11, color: colors.textMuted },
  day: { flexDirection: 'row', gap: space.md, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: colors.border },
  dayDate: { width: 40, alignItems: 'center' },
  dayNum: { fontSize: font.lg, fontWeight: '800', color: colors.text },
  dayName: { fontSize: 11, color: colors.textMuted },
  dayHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  times: { fontSize: font.md, color: colors.text },
  small: { fontSize: font.sm, color: colors.textMuted },
  warn: { fontSize: font.sm, color: colors.warning },
});
