'use client';
import { useRef, useState } from 'react';
import { Check } from 'lucide-react';
import type { Copy } from '@/lib/i18n';
import { Shot } from './shot';

/**
 * The three pillars as a tab list beside one stage. Choosing a pillar cross-fades its real dashboard screen.
 * Nothing moves on its own; arrow keys move between pillars (WAI-ARIA tabs). Without JavaScript the first
 * pillar shows.
 */
export function ProductTour({ c }: { c: Copy['tour'] }) {
  const [active, setActive] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const n = c.pillars.length;

  const onKey = (e: React.KeyboardEvent, i: number) => {
    const next = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    setActive(next);
    tabs.current[next]?.focus();
  };

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,0.82fr)_minmax(0,1.38fr)] lg:gap-14 xl:gap-20">
      <div>
        <div role="tablist" aria-orientation="vertical" aria-label={c.kicker} className="flex gap-1 overflow-x-auto rounded-full bg-white/[0.06] p-1 ring-1 ring-white/10 lg:block lg:overflow-visible lg:rounded-none lg:bg-transparent lg:p-0 lg:ring-0">
          {c.pillars.map((p, i) => {
            const on = i === active;
            return (
              <div key={p.t} role="presentation" className="flex-1 lg:border-t lg:border-white/12 lg:last:border-b">
                <button
                  ref={(el) => {
                    tabs.current[i] = el;
                  }}
                  role="tab"
                  id={`tour-tab-${i}`}
                  aria-selected={on}
                  aria-controls={`tour-pane-${i}`}
                  tabIndex={on ? 0 : -1}
                  onClick={() => setActive(i)}
                  onKeyDown={(e) => onKey(e, i)}
                  className={`tour-tab group relative flex min-h-11 w-full items-center justify-center gap-3 whitespace-nowrap rounded-full px-4 py-2 text-[15px] font-semibold transition-colors lg:justify-start lg:rounded-none lg:px-0 lg:py-5 lg:text-left ${on ? 'bg-white text-navy-900 lg:bg-transparent lg:text-white' : 'text-navy-100/70 hover:text-white'}`}
                >
                  <span className={`hidden font-display text-[13px] tabular-nums lg:inline ${on ? 'text-accent-400' : 'text-navy-300/70'}`}>{String(i + 1).padStart(2, '0')}</span>
                  <span className="font-display lg:text-[1.35rem] lg:tracking-[-0.015em]">{p.t}</span>
                  <span className="tour-rule absolute -top-px left-0 hidden h-[2px] w-full bg-accent-500 lg:block" aria-hidden />
                </button>
                {/* The chosen pillar's story opens under its tab on wide screens. */}
                <div className={`hidden overflow-hidden transition-[grid-template-rows,opacity] duration-500 ease-out lg:grid ${on ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`} aria-hidden={!on}>
                  <div className="min-h-0">
                    <Story p={p} />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        {/* Phones and tablets: the story sits under the segmented control. */}
        <div className="mt-7 lg:hidden">
          <Story p={c.pillars[active]!} />
        </div>
      </div>

      <div className="relative">
        <div className="pointer-events-none absolute -inset-x-6 -inset-y-8 rounded-[36px] bg-[radial-gradient(70%_60%_at_60%_40%,rgb(20_97_138/0.5),transparent_75%)]" aria-hidden />
        <div className="relative grid">
          {c.pillars.map((p, i) => (
            <div key={p.t} id={`tour-pane-${i}`} role="tabpanel" aria-labelledby={`tour-tab-${i}`} data-active={i === active} aria-hidden={i !== active} className="tour-pane col-start-1 row-start-1 flex flex-col justify-center">
              {i === 0 && <Shot dark k="attendance" alt={p.alt} sizes="(min-width: 1024px) 58vw, 100vw" />}
              {i === 1 && <Shot dark k="needsAttention" alt={p.alt} sizes="(min-width: 1024px) 58vw, 100vw" />}
              {i === 2 && (
                <div className="flex flex-col">
                  <Shot dark k="payrollApproval" alt={p.alt} sizes="(min-width: 1024px) 58vw, 100vw" />
                  <Shot dark k="payslipBasis" alt="" sizes="(min-width: 1024px) 50vw, 90vw" className="-mt-3 ml-[8%] w-[92%] sm:-mt-5" />
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Story({ p }: { p: Copy['tour']['pillars'][number] }) {
  return (
    <div className="pb-6 lg:pb-7 lg:pr-4">
      <h3 className="font-display text-[1.45rem] font-semibold leading-snug tracking-[-0.02em] text-white sm:text-[1.6rem] lg:text-[1.25rem]">{p.h}</h3>
      <p className="mt-3 max-w-md text-[15px] leading-relaxed text-navy-100/80">{p.d}</p>
      <ul className="mt-5 space-y-2 text-[15px] text-white/90">
        {p.items.map((x) => (
          <li key={x} className="flex gap-2.5">
            <Check className="mt-1 h-4 w-4 shrink-0 text-teal-300" strokeWidth={2.5} aria-hidden />
            {x}
          </li>
        ))}
      </ul>
    </div>
  );
}
