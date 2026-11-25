import type { Copy } from '@/lib/i18n';

// Hours worked per week, split in-house / contract (example data). Colours are the dashboard's validated chart
// pair (#1668A0, #B45309); identity is never colour alone: legend + direct labels on the last column, and every
// column shows its values on hover or keyboard focus. Bars rise when the chart is revealed.

const WEEKS = [
  [812, 402],
  [834, 418],
  [790, 436],
  [856, 441],
  [871, 452],
  [848, 470],
  [889, 482],
  [902, 491],
];
const C1 = '#1668A0';
const C2 = '#B45309';

export function HoursByType({ c }: { c: Copy['reports']['chart'] }) {
  const max = 1500;
  const ticks = [0, 500, 1000, 1500];
  const fmt = (n: number) => n.toLocaleString('en-IN');
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <p className="font-display text-[15px] font-semibold text-navy-900">{c.title}</p>
        <p className="flex items-center gap-4 text-xs text-slate">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: C1 }} /> {c.inhouse}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: C2 }} /> {c.contract}
          </span>
        </p>
      </div>
      <div className="relative mt-6 grid grid-cols-[2.5rem_1fr] gap-2">
        <div className="relative h-56 text-right text-[11px] tabular-nums text-slate">
          {ticks.map((v) => (
            <span key={v} className="absolute right-0 -translate-y-1/2" style={{ bottom: `${(v / max) * 100}%` }}>
              {v ? `${v / 1000}k` : '0'}
            </span>
          ))}
        </div>
        <div className="relative h-56">
          {ticks.map((v) => (
            <span key={v} className="absolute inset-x-0 h-px bg-navy-900/[0.07]" style={{ bottom: `${(v / max) * 100}%` }} aria-hidden />
          ))}
          <ul className="relative flex h-full items-end gap-[3%]">
            {WEEKS.map(([a, b], i) => {
              return (
                <li key={i} tabIndex={0} className="group relative flex h-full flex-1 flex-col justify-end outline-none" aria-label={`W${i + 1}: ${c.inhouse} ${fmt(a)} h, ${c.contract} ${fmt(b)} h`}>
                  <span className="bar block w-full rounded-t-[4px]" style={{ height: `${(b / max) * 100}%`, background: C2, ['--i' as string]: i }} />
                  <span className="bar mt-[2px] block w-full" style={{ height: `${(a / max) * 100}%`, background: C1, ['--i' as string]: i }} />
                  <span className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden -translate-x-1/2 whitespace-nowrap rounded-lg bg-navy-950 px-2.5 py-1.5 text-[11px] text-white shadow-lg group-hover:block group-focus-visible:block">
                    <span className="block font-semibold">W{i + 1}</span>
                    <span className="block">
                      {c.inhouse} {fmt(a)} h
                    </span>
                    <span className="block">
                      {c.contract} {fmt(b)} h
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      <div className="ml-[3rem] mt-2 flex gap-[3%] text-[11px] text-slate">
        {WEEKS.map((_, i) => (
          <span key={i} className="flex-1 text-center">
            W{i + 1}
          </span>
        ))}
      </div>
    </div>
  );
}
