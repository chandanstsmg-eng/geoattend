'use client';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Upload } from 'lucide-react';
import { get, post } from '@/lib/api';
import { Badge, Button, Field, InlineError, Modal, Select, Textarea } from '@/components/ui';
import { useWorkplaces } from '@/components/filters';
// Reading the rows (columns, aliases, In-house / Contract) lives in lib/employee-import.ts, tested there.
import { IMPORT_TEMPLATE as TEMPLATE, PAY_COLUMNS, toImportRows } from '@/lib/employee-import';

type Result = { row: number; ok: boolean; id?: string; fullName?: string; email: string; employeeCode?: string; temporaryPassword?: string; error?: string; notices?: Array<{ code: string; message: string }> };

function download(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

const cell = (v: unknown) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replaceAll('"', '""')}"` : s;
};

export function ImportEmployees({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const wps = useWorkplaces();
  const [text, setText] = useState('');
  const [workplaceId, setWorkplaceId] = useState('');
  const [shiftId, setShiftId] = useState('');
  const [results, setResults] = useState<{ created: number; failed: number; results: Result[] } | null>(null);
  const shifts = useQuery({ queryKey: ['shifts', workplaceId], queryFn: () => get<any[]>(`/shifts?workplaceId=${workplaceId}`), enabled: !!workplaceId });
  const parsed = useMemo(() => toImportRows(text), [text]);
  const contract = parsed.rows.filter((r) => r.employmentType === 'CONTRACT').length;

  const run = useMutation({
    mutationFn: () => post('/employees/import', { rows: parsed.rows, workplaceId: workplaceId || undefined, shiftId: shiftId || undefined }),
    onSuccess: (r: any) => {
      setResults(r);
      qc.invalidateQueries({ queryKey: ['employees'] });
    },
  });

  const close = () => {
    setText('');
    setResults(null);
    run.reset();
    onClose();
  };

  return (
    <Modal open={open} onOpenChange={(o) => !o && close()} wide title="Import employees" description="Paste rows from Excel or upload a CSV. Each employee gets a temporary password and is asked to change it at first sign-in.">
      {results ? (
        <div className="space-y-3">
          <p className="text-sm">
            <Badge tone="green">{results.created} created</Badge> {results.failed > 0 && <Badge tone="red">{results.failed} not created</Badge>}
          </p>
          {results.created > 0 && (
            <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              Download the sign-in details now. Temporary passwords are shown only once.
              <div className="mt-2">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() =>
                    download(
                      'employee-sign-in-details.csv',
                      ['Full name,Email,Employee ID,Temporary password', ...results.results.filter((r) => r.ok).map((r) => [r.fullName, r.email, r.employeeCode, r.temporaryPassword].map(cell).join(','))].join('\n'),
                    )
                  }
                >
                  <Download className="h-4 w-4" aria-hidden /> Download sign-in details
                </Button>
              </div>
            </div>
          )}
          <div className="max-h-72 overflow-y-auto rounded-md border border-gray-200">
            <table className="w-full text-sm">
              <tbody>
                {results.results.map((r) => (
                  <tr key={r.row} className="border-b border-gray-100 last:border-0">
                    <td className="w-12 px-3 py-1.5 text-xs text-gray-500">#{r.row}</td>
                    <td className="px-3 py-1.5">{r.fullName ?? r.email}</td>
                    <td className="px-3 py-1.5">
                      {r.ok ? <Badge tone="green">created</Badge> : <span className="text-xs text-red-700">{r.error}</span>}
                      {r.notices?.map((n) => <span key={n.code} className="block text-xs text-gray-600">{n.message}</span>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-end">
            <Button variant="primary" onClick={close}>Done</Button>
          </div>
        </div>
      ) : (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1.5 hover:bg-gray-50">
              <Upload className="h-4 w-4" aria-hidden /> Choose CSV file
              <input type="file" accept=".csv,text/csv,text/plain" className="sr-only" onChange={async (e) => setText((await e.target.files?.[0]?.text()) ?? '')} />
            </label>
            <button type="button" className="text-primary-700 underline" onClick={() => download('employees-template.csv', TEMPLATE)}>Download template</button>
          </div>
          <Field label="Rows" hint="First line must be the column names: Full name, Email, Employee ID (required), Phone, Department, Designation, Employment type (In-house or Contract; blank = In-house), Agency (contract staff only). Optional pay columns are listed below.">
            <Textarea rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder={TEMPLATE} className="font-mono text-xs" />
          </Field>
          <details className="rounded-md border border-gray-200 bg-gray-50/60 px-3 py-2 text-xs text-gray-700">
            <summary className="cursor-pointer font-medium text-gray-800">Optional pay and statutory columns</summary>
            <p className="mt-1.5">{PAY_COLUMNS.join(', ')}. Leave any of them out or blank.</p>
            <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
              <li>UAN: 12 digits. ESI number: 10 or 17 digits. PAN: e.g. ABCDE1234F. IFSC: e.g. SBIN0001234. Account number: 6 to 18 digits.</li>
              <li>Aadhaar: only the last 4 digits are kept. A full number is cut to its last 4 here, before it is sent.</li>
              <li>Payment mode: Bank, Cash or Cheque (blank = Bank).</li>
              <li>A row with a number in the wrong format is not created; the others are. Account numbers are stored encrypted.</li>
            </ul>
          </details>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Assign everyone to workplace">
              <Select value={workplaceId} onChange={(e) => { setWorkplaceId(e.target.value); setShiftId(''); }}>
                <option value="">Later</option>
                {wps.data?.filter((w: any) => w.is_active).map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
            </Field>
            <Field label="…and shift">
              <Select value={shiftId} disabled={!workplaceId} onChange={(e) => setShiftId(e.target.value)}>
                <option value="">Later</option>
                {shifts.data?.filter((s) => s.is_active).map((s) => <option key={s.id} value={s.id}>{s.name} ({s.start_time.slice(0, 5)}–{s.end_time.slice(0, 5)})</option>)}
              </Select>
            </Field>
          </div>
          {text.trim() && (
            <p className="text-sm text-gray-700">
              {parsed.missing.length ? (
                <span className="text-red-700">Missing column{parsed.missing.length > 1 ? 's' : ''}: {parsed.missing.join(', ')}</span>
              ) : parsed.problems.length ? (
                <span role="alert" className="block text-red-700">
                  Fix {parsed.problems.length === 1 ? 'this row' : `these ${parsed.problems.length} rows`} first:
                  <span className="mt-1 block max-h-32 overflow-y-auto text-xs">
                    {parsed.problems.slice(0, 20).map((p) => <span key={p.row} className="block">Row {p.row}: {p.message}</span>)}
                    {parsed.problems.length > 20 && <span className="block">…and {parsed.problems.length - 20} more</span>}
                  </span>
                </span>
              ) : (
                <>Ready to import <strong>{parsed.rows.length}</strong> employee{parsed.rows.length === 1 ? '' : 's'}{contract ? ` (${contract} contract)` : ''}{parsed.rows.length > 500 ? ' — at most 500 at a time' : ''}.</>
              )}
            </p>
          )}
          <InlineError error={run.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={close}>Cancel</Button>
            <Button type="submit" variant="primary" loading={run.isPending} disabled={!parsed.rows.length || parsed.missing.length > 0 || parsed.problems.length > 0 || parsed.rows.length > 500}>
              Import
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
