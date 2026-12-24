import { Download, FileSpreadsheet, FileText, LayoutGrid, Map as MapIcon, Users, Wallet, BarChart3, ClipboardCheck, Search } from 'lucide-react';
import type { Copy } from '@/lib/i18n';
import { LogoSymbol } from './logo';

// Faithful, simplified renderings of the iamin365 dashboard, built in HTML and SVG (not screenshots).
// They follow the real dashboard's layout and colour rules: teal = on site, amber = watch, red = needs action,
// navy = selection. Every name and figure is an example; each view that uses them is captioned as a demonstration.

type Demo = Copy['demo'];

export const STATUS = {
  on: 'bg-teal-500',
  away: 'bg-amber-500',
  quiet: 'bg-slate-400',
  out: 'bg-red-500',
} as const;

/** The dashboard window: a thin title bar and the left navigation, as in the product. */
export function AppFrame({ active = 0, title, children, compactNav = false }: { active?: number; title: string; children: React.ReactNode; compactNav?: boolean }) {
  const nav = [LayoutGrid, MapIcon, Users, ClipboardCheck, Wallet, BarChart3];
  return (
    <div className="overflow-hidden rounded-[14px] bg-white ring-1 ring-navy-900/10">
      <div className="flex items-center gap-2 border-b border-navy-900/[0.06] bg-[#fbfcfd] px-3 py-2">
        <span className="flex gap-1" aria-hidden>
          <span className="h-2 w-2 rounded-full bg-navy-900/15" />
          <span className="h-2 w-2 rounded-full bg-navy-900/15" />
          <span className="h-2 w-2 rounded-full bg-navy-900/15" />
        </span>
        <span className="ml-1 flex min-w-0 flex-1 items-center gap-1.5 rounded-md bg-navy-900/[0.04] px-2 py-0.5 text-[10px] text-navy-900/70">
          <Search className="h-2.5 w-2.5 shrink-0" aria-hidden />
          <span className="truncate">{title}</span>
        </span>
      </div>
      <div className="flex">
        <div className={`flex shrink-0 flex-col items-center gap-1 border-r border-navy-900/[0.06] bg-[#fbfcfd] py-2.5 ${compactNav ? 'w-9' : 'w-10 sm:w-11'}`}>
          <LogoSymbol className="mb-1.5 h-5 w-5" />
          {nav.map((Icon, i) => (
            <span key={i} className={`flex h-7 w-7 items-center justify-center rounded-md ${i === active ? 'bg-navy-800 text-white' : 'text-navy-900/45'}`}>
              <Icon className="h-3.5 w-3.5" aria-hidden />
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1 p-3 sm:p-3.5">{children}</div>
      </div>
    </div>
  );
}

/** "Right now": the first thing the Overview answers. */
export function RightNow({ d, onSite = 38, total = 42 }: { d: Demo; onSite?: number; total?: number }) {
  const parts = [
    { n: 38, label: d.states[0], dot: STATUS.on },
    { n: 2, label: d.states[1], dot: STATUS.away },
    { n: 1, label: d.states[2], dot: STATUS.quiet },
    { n: 1, label: d.states[3], dot: STATUS.out },
  ];
  return (
    <div className="rounded-[10px] ring-1 ring-navy-900/[0.08]">
      <div className="flex items-end justify-between gap-3 px-3 pb-2 pt-2.5">
        <div>
          <p className="text-[9.5px] font-medium uppercase tracking-[0.08em] text-slate">{d.rightNow}</p>
          <p className="font-display text-[22px] font-bold leading-none tracking-tight text-navy-900 tabular-nums">
            <span data-count={onSite}>{onSite}</span>
            <span className="ml-1 text-[11px] font-semibold text-slate">
              {d.of} {total} {d.onSite}
            </span>
          </p>
        </div>
        <p className="hidden text-right text-[9.5px] leading-tight text-slate sm:block">{d.shift}</p>
      </div>
      <div className="mx-3 mb-2.5 flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden>
        {parts.map((p) => (
          <span key={p.label} className={`${p.dot} h-full`} style={{ flexGrow: p.n }} />
        ))}
      </div>
      <div className="grid grid-cols-4 border-t border-navy-900/[0.06]">
        {parts.map((p, i) => (
          <div key={p.label} className={`px-2.5 py-1.5 ${i ? 'border-l border-navy-900/[0.06]' : ''}`}>
            <p className="flex items-center gap-1 truncate text-[8.5px] text-slate">
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${p.dot}`} />
              {p.label}
            </p>
            <p className="text-[13px] font-bold tabular-nums text-navy-900">{p.n}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

const CHECKINS = [
  { p: 0, s: 0, t: '08:52', acc: 9, late: 0 },
  { p: 1, s: 1, t: '08:55', acc: 14, late: 0 },
  { p: 2, s: 0, t: '09:03', acc: 11, late: 0 },
  { p: 3, s: 2, t: '09:14', acc: 22, late: 4 },
  { p: 4, s: 1, t: '09:16', acc: 8, late: 6 },
  { p: 5, s: 2, t: '09:21', acc: 17, late: 11 },
];

export function CheckinList({ d, rows = 4 }: { d: Demo; rows?: number }) {
  return (
    <div className="rounded-[10px] ring-1 ring-navy-900/[0.08]">
      <p className="border-b border-navy-900/[0.06] px-3 py-1.5 text-[10px] font-semibold text-navy-900">{d.checkins}</p>
      <ul className="divide-y divide-navy-900/[0.05]">
        {CHECKINS.slice(0, rows).map((c, i) => (
          <li key={i} className="flex items-center gap-2 px-3 py-1.5 text-[9.5px]">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-navy-50 text-[8px] font-bold text-navy-800">
              {initials(d.people[c.p])}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold text-navy-900">{d.people[c.p]}</span>
              <span className="block truncate text-slate">{d.sites[c.s]}</span>
            </span>
            <span className="text-right tabular-nums">
              <span className="block font-semibold text-navy-900">{c.t}</span>
              <span className={`block ${c.late ? 'text-amber-700' : 'text-teal-700'}`}>{c.late ? `${c.late} ${d.min} ${d.late}` : d.onTime}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export const initials = (name: string) =>
  name
    .split(' ')
    .map((w) => w[0])
    .slice(0, 2)
    .join('');

/** A small city map with workplace geofences. Markers drift a few pixels, as live positions do. */
export function MiniMap({ d, className = '', labels = true, big = false }: { d: Demo; className?: string; labels?: boolean; big?: boolean }) {
  const sites = [
    { x: 92, y: 74, r: 34 },
    { x: 226, y: 58, r: 28 },
    { x: 182, y: 150, r: 30 },
  ];
  const people = [
    [84, 70], [100, 82], [90, 88], [78, 60], [104, 64],
    [220, 52], [232, 66], [214, 62],
    [176, 146], [190, 156], [184, 138],
  ];
  return (
    <svg viewBox="0 0 300 200" className={`block h-auto w-full ${className}`} preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <linearGradient id="water" x1="0" x2="1">
          <stop offset="0" stopColor="#cfe0ea" />
          <stop offset="1" stopColor="#dbe8ef" />
        </linearGradient>
      </defs>
      <rect width="300" height="200" fill="#eef2f5" />
      <path d="M0 168 C60 150 110 182 170 176 S260 160 300 172 V200 H0Z" fill="url(#water)" />
      <rect x="18" y="122" width="52" height="34" rx="5" fill="#dfeadc" />
      <rect x="246" y="104" width="44" height="46" rx="5" fill="#dfeadc" />
      <g stroke="#fff" strokeLinecap="round" fill="none">
        <path d="M0 112 L300 96" strokeWidth="9" />
        <path d="M142 0 L160 200" strokeWidth="8" />
        <path d="M0 30 C80 40 160 18 300 26" strokeWidth="5" />
        <path d="M40 0 L58 200 M262 0 L250 200 M0 150 L300 136" strokeWidth="3.5" />
      </g>
      {sites.map((s, i) => (
        <g key={i}>
          <circle cx={s.x} cy={s.y} r={s.r} fill="#083e5a" fillOpacity="0.07" stroke="#083e5a" strokeOpacity="0.55" strokeWidth="1.2" strokeDasharray="4 3" />
          <rect x={s.x - 4} y={s.y - 4} width="8" height="8" rx="1.5" fill="#083e5a" />
        </g>
      ))}
      {people.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={big ? 4.2 : 3.6} fill="#0d9488" stroke="#fff" strokeWidth="1.6" className="drift" style={{ ['--t' as string]: `${6 + (i % 5)}s`, ['--dx' as string]: `${(i % 3) - 1}px`, ['--dy' as string]: `${(i % 2 ? -1 : 1) * 1.5}px`, animationDelay: `${-i * 0.7}s` }} />
      ))}
      {/* One person outside the zone, one phone silent */}
      <circle cx="134" cy="92" r="9" fill="#d97706" fillOpacity="0.25" className="ping-soft" />
      <circle cx="134" cy="92" r={big ? 4.4 : 3.8} fill="#d97706" stroke="#fff" strokeWidth="1.6" />
      <circle cx="250" cy="74" r={big ? 4.2 : 3.6} fill="none" stroke="#94a3b8" strokeWidth="1.6" strokeDasharray="2 1.6" />
      {labels &&
        sites.map((s, i) => (
          <g key={`l${i}`} transform={`translate(${s.x} ${s.y - s.r - 6})`}>
            <rect x={-d.sites[i].length * 2.35 - 5} y="-9" width={d.sites[i].length * 4.7 + 10} height="12" rx="3" fill="#083e5a" />
            <text textAnchor="middle" y="0.5" fontSize="7" fontWeight="700" fill="#fff" fontFamily="var(--font-inter), system-ui">
              {d.sites[i]}
            </text>
          </g>
        ))}
    </svg>
  );
}

export function HoursChart({ d, values = [312, 328, 305, 334, 341, 196] }: { d: Demo; values?: number[] }) {
  const max = Math.max(...values);
  return (
    <div className="rounded-[10px] px-3 pb-2 pt-2 ring-1 ring-navy-900/[0.08]">
      <div className="flex items-baseline justify-between">
        <p className="text-[10px] font-semibold text-navy-900">{d.hoursWeek}</p>
        <p className="font-display text-[13px] font-bold tabular-nums text-navy-900">1,816 h</p>
      </div>
      <div className="mt-2 flex h-14 items-end gap-1.5">
        {values.map((v, i) => (
          <div key={i} className="flex h-full flex-1 flex-col justify-end">
            <span className={`bar w-full rounded-t-[3px] ${i === values.length - 1 ? 'bg-navy-300' : 'bg-navy-700'}`} style={{ height: `${(v / max) * 100}%`, ['--i' as string]: i }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-1.5">
        {d.days.map((x) => (
          <span key={x} className="flex-1 text-center text-[8px] text-slate">
            {x}
          </span>
        ))}
      </div>
    </div>
  );
}

const PAY = [
  { p: 0, present: 25, ot: 4, net: 27067 },
  { p: 1, present: 26, ot: 0, net: 22400 },
  { p: 2, present: 24, ot: 6, net: 31958 },
  { p: 3, present: 26, ot: 2, net: 24233 },
  { p: 4, present: 23, ot: 0, net: 19333 },
];
const inr = (n: number) => '₹' + n.toLocaleString('en-IN');

export function PayrollSheet({ d, rows = 5 }: { d: Demo; rows?: number }) {
  return (
    <div className="rounded-[10px] ring-1 ring-navy-900/[0.08]">
      <div className="flex items-center justify-between gap-2 border-b border-navy-900/[0.06] px-3 py-2">
        <div>
          <p className="text-[10px] font-semibold text-navy-900">{d.payrollTitle}</p>
          <p className="text-[8.5px] text-slate">{d.draft}</p>
        </div>
        <p className="font-display text-[15px] font-bold tabular-nums text-navy-900">₹12,78,657</p>
      </div>
      <table className="w-full text-[9.5px]">
        <thead className="text-slate">
          <tr>
            <th className="px-3 py-1 text-left font-medium">{d.cols.employee}</th>
            <th className="px-1 py-1 text-right font-medium">{d.cols.present}</th>
            <th className="px-1 py-1 text-right font-medium">{d.cols.ot}</th>
            <th className="px-3 py-1 text-right font-medium">{d.cols.net}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-navy-900/[0.05]">
          {PAY.slice(0, rows).map((r) => (
            <tr key={r.p}>
              <td className="truncate px-3 py-1.5 font-semibold text-navy-900">{d.people[r.p]}</td>
              <td className="px-1 py-1.5 text-right tabular-nums text-navy-900/80">{r.present}</td>
              <td className="px-1 py-1.5 text-right tabular-nums text-navy-900/80">{r.ot ? `${r.ot} h` : '—'}</td>
              <td className="px-3 py-1.5 text-right font-semibold tabular-nums text-navy-900">{inr(r.net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReportPreview({ d }: { d: Demo }) {
  const rows: [number, 'inhouse' | 'contract', number, number][] = [
    [1, 'inhouse', 26, 211],
    [2, 'contract', 24, 196],
    [3, 'contract', 25, 203],
    [4, 'inhouse', 22, 178],
    [0, 'inhouse', 26, 214],
    [5, 'contract', 23, 187],
  ];
  return (
    <div className="rounded-[10px] ring-1 ring-navy-900/[0.08]">
      <table className="w-full text-[9.5px]">
        <thead className="text-slate">
          <tr>
            <th className="px-3 py-1.5 text-left font-medium">{d.cols.employee}</th>
            <th className="px-1 py-1.5 text-left font-medium">{d.cols.type}</th>
            <th className="px-1 py-1.5 text-right font-medium">{d.cols.days}</th>
            <th className="px-3 py-1.5 text-right font-medium">{d.cols.hours}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-navy-900/[0.05]">
          {rows.map(([p, type, days, hours]) => (
            <tr key={p}>
              <td className="truncate px-3 py-1.5 font-semibold text-navy-900">{d.people[p]}</td>
              <td className="px-1 py-1.5">
                <span className={`rounded px-1 py-px text-[8.5px] font-medium ${type === 'contract' ? 'bg-accent-50 text-accent-700' : 'bg-navy-50 text-navy-700'}`}>{d[type]}</span>
              </td>
              <td className="px-1 py-1.5 text-right tabular-nums text-navy-900/80">{days}</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-navy-900/80">{hours}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex items-center gap-1.5 border-t border-navy-900/[0.06] px-3 py-1.5 text-[9px]">
        <span className="mr-auto flex items-center gap-1 text-slate">
          <Download className="h-3 w-3" aria-hidden /> {d.download}
        </span>
        {[
          ['PDF', FileText],
          ['Excel', FileSpreadsheet],
          ['CSV', FileText],
        ].map(([l, I]) => {
          const Icon = I as typeof FileText;
          return (
            <span key={l as string} className="inline-flex items-center gap-1 rounded bg-white px-1.5 py-0.5 font-semibold text-navy-800 ring-1 ring-navy-900/10">
              <Icon className="h-2.5 w-2.5" aria-hidden /> {l as string}
            </span>
          );
        })}
      </div>
    </div>
  );
}

export function WorkforceList({ d }: { d: Demo }) {
  const rows: [number, 'inhouse' | 'contract', number, number][] = [
    [0, 'inhouse', 0, 0],
    [1, 'contract', 1, 1],
    [2, 'inhouse', 0, 0],
    [3, 'contract', 2, 2],
    [5, 'contract', 2, 2],
  ];
  return (
    <div className="rounded-[10px] ring-1 ring-navy-900/[0.08]">
      <table className="w-full table-fixed text-[9.5px]">
        <thead className="text-slate">
          <tr>
            <th className="w-[34%] px-3 py-1.5 text-left font-medium">{d.cols.employee}</th>
            <th className="w-[20%] px-1 py-1.5 text-left font-medium">{d.cols.type}</th>
            <th className="px-1 py-1.5 text-left font-medium">{d.cols.site}</th>
            <th className="hidden px-3 py-1.5 text-left font-medium sm:table-cell">{d.cols.supervisor}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-navy-900/[0.05]">
          {rows.map(([p, type, s, sup]) => (
            <tr key={p}>
              <td className="px-3 py-1.5">
                <span className="flex items-center gap-1.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-navy-50 text-[8px] font-bold text-navy-800">{initials(d.people[p])}</span>
                  <span className="truncate font-semibold text-navy-900">{d.people[p]}</span>
                </span>
              </td>
              <td className="px-1 py-1.5">
                <span className={`rounded px-1 py-px text-[8.5px] font-medium ${type === 'contract' ? 'bg-accent-50 text-accent-700' : 'bg-navy-50 text-navy-700'}`}>{d[type]}</span>
              </td>
              <td className="truncate px-1 py-1.5 text-navy-900/80">{d.sites[s]}</td>
              <td className="hidden truncate px-3 py-1.5 text-navy-900/80 sm:table-cell">{d.supervisors[sup]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
