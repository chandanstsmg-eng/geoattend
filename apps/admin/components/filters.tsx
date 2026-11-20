'use client';
import { useQuery } from '@tanstack/react-query';
import { get } from '@/lib/api';
import { Select } from './ui';
import { daysAgoISO, todayISO } from '@/lib/format';
import { EMPLOYMENT_OPTIONS } from '@/lib/employment';

export function useWorkplaces() {
  return useQuery({ queryKey: ['workplaces'], queryFn: () => get<any[]>('/workplaces') });
}

export function useEmployees() {
  return useQuery({ queryKey: ['employees', 'all'], queryFn: () => get<any[]>('/employees?status=all') });
}

/** Supervisors of the company (owners only — the list is an owner endpoint). */
export function useSupervisors(enabled = true) {
  return useQuery({ queryKey: ['team'], queryFn: () => get<any[]>('/team'), enabled, select: (rows) => rows.filter((r) => r.access === 'SUPERVISOR' && r.is_active) });
}

export function SupervisorSelect({ value, onChange, allLabel = 'All supervisors' }: { value: string; onChange: (v: string) => void; allLabel?: string }) {
  const sups = useSupervisors();
  return (
    <Select aria-label="Supervisor" value={value} onChange={(e) => onChange(e.target.value)} className="w-auto min-w-44">
      <option value="">{allLabel}</option>
      {sups.data?.map((s) => (
        <option key={s.id} value={s.id}>
          {s.full_name}
        </option>
      ))}
    </Select>
  );
}

/** First and last day of the month before a business date, from the calendar date alone. */
const previousMonth = (today: string) => {
  const last = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, 0));
  const to = last.toISOString().slice(0, 10);
  return { from: `${to.slice(0, 7)}-01`, to };
};
/** An ISO date moved by whole days (calendar arithmetic, no time zone involved). */
const shiftDays = (iso: string, days: number) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) + days)).toISOString().slice(0, 10);

export const RANGE_PRESETS = [
  { key: 'today', label: 'Today', range: () => ({ from: todayISO(), to: todayISO() }) },
  { key: '7d', label: 'Last 7 days', range: () => ({ from: daysAgoISO(6), to: todayISO() }) },
  { key: '14d', label: 'Last 14 days', range: () => ({ from: daysAgoISO(13), to: todayISO() }) },
  { key: '30d', label: 'Last 30 days', range: () => ({ from: daysAgoISO(29), to: todayISO() }) },
  { key: 'month', label: 'This month', range: () => ({ from: `${todayISO().slice(0, 7)}-01`, to: todayISO() }) },
  { key: 'lastMonth', label: 'Last month', range: () => previousMonth(todayISO()) },
] as const;

export type DateRangeValue = { preset: string; from: string; to: string };
export const defaultRange = (preset = '14d'): DateRangeValue => ({ preset, ...RANGE_PRESETS.find((p) => p.key === preset)!.range() });

/** Preset ranges plus a custom from–to. */
export function DateRangeSelect({ value, onChange }: { value: DateRangeValue; onChange: (v: DateRangeValue) => void }) {
  return (
    <>
      <Select aria-label="Date range" value={value.preset} onChange={(e) => (e.target.value === 'custom' ? onChange({ ...value, preset: 'custom' }) : onChange(defaultRange(e.target.value)))} className="w-auto min-w-40">
        {RANGE_PRESETS.map((p) => (
          <option key={p.key} value={p.key}>{p.label}</option>
        ))}
        <option value="custom">Custom range…</option>
      </Select>
      {value.preset === 'custom' && (
        <>
          <input type="date" aria-label="From" value={value.from} max={value.to} min={shiftDays(value.to, -365)} title="At most a year" onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} className="h-10 rounded-md border border-gray-300 bg-white px-2 text-sm sm:h-9.5" />
          <input type="date" aria-label="To" value={value.to} min={value.from} max={shiftDays(value.from, 365)} title="At most a year" onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} className="h-10 rounded-md border border-gray-300 bg-white px-2 text-sm sm:h-9.5" />
        </>
      )}
    </>
  );
}

export function WorkplaceSelect({ value, onChange, allLabel = 'All workplaces' }: { value: string; onChange: (v: string) => void; allLabel?: string }) {
  const wps = useWorkplaces();
  return (
    <Select aria-label="Workplace" value={value} onChange={(e) => onChange(e.target.value)} className="w-auto min-w-44">
      <option value="">{allLabel}</option>
      {wps.data?.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
          {w.is_active ? '' : ' (disabled)'}
        </option>
      ))}
    </Select>
  );
}

/** Contractors / agencies of the contract staff the caller may see, with how many employees each has. */
export function useAgencies() {
  return useQuery({ queryKey: ['employees', 'agencies'], queryFn: () => get<Array<{ agency: string; employees: number; active: number }>>('/employees/agencies'), staleTime: 60_000 });
}

/** In-house or contract staff ('' = everyone). */
export function EmploymentTypeSelect({ value, onChange, allLabel = 'In-house & contract', label = 'Employment type' }: { value: string; onChange: (v: string) => void; allLabel?: string; label?: string }) {
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="w-auto min-w-40">
      <option value="">{allLabel}</option>
      {EMPLOYMENT_OPTIONS.map((o) => (
        <option key={o.value} value={o.value}>{o.label} only</option>
      ))}
    </Select>
  );
}

/** One contractor / agency ('' = any). Shown by callers only when in-house staff are not chosen. */
export function AgencySelect({ value, onChange, allLabel = 'All agencies', label = 'Agency' }: { value: string; onChange: (v: string) => void; allLabel?: string; label?: string }) {
  const agencies = useAgencies();
  const list = agencies.data ?? [];
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="w-auto min-w-44" disabled={!list.length && !value}>
      <option value="">{list.length || value ? allLabel : 'No agencies yet'}</option>
      {list.map((a) => (
        <option key={a.agency} value={a.agency}>{a.agency}</option>
      ))}
      {value && !list.some((a) => a.agency.toLowerCase() === value.toLowerCase()) && <option value={value}>{value}</option>}
    </Select>
  );
}

/** Suggestions for an agency text box: `<Input list={id} />` plus this, so one agency is not typed two ways. */
export function AgencyDatalist({ id }: { id: string }) {
  const agencies = useAgencies();
  return (
    <datalist id={id}>
      {agencies.data?.map((a) => <option key={a.agency} value={a.agency} />)}
    </datalist>
  );
}

/** Supervisors get their own team only: the API scopes /employees to their workplaces. */
export function EmployeeSelect({ value, onChange, allLabel = 'All employees' }: { value: string; onChange: (v: string) => void; allLabel?: string }) {
  const emps = useEmployees();
  return (
    <Select aria-label="Employee" value={value} onChange={(e) => onChange(e.target.value)} className="w-auto min-w-44">
      <option value="">{allLabel}</option>
      {emps.data?.map((e) => (
        <option key={e.id} value={e.id}>
          {e.full_name} ({e.employee_code})
        </option>
      ))}
    </Select>
  );
}
