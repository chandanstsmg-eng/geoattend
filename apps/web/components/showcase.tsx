'use client';
import { useRef, useState } from 'react';
import type { Copy } from '@/lib/i18n';
import { AppFrame, CheckinList, HoursChart, MiniMap, PayrollSheet, ReportPreview, RightNow, WorkforceList } from './product';

// The product stage: five views of the dashboard. A real tab list (arrow keys, Home/End), the panels crossfade
// and slide a little in the direction of travel. A demonstration only: nothing here calls the API.

export function Showcase({ s, d }: { s: Copy['showcase']; d: Copy['demo'] }) {
  const [active, setActive] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  const go = (i: number, focus = false) => {
    const n = (i + s.tabs.length) % s.tabs.length;
    setActive(n);
    if (focus) tabs.current[n]?.focus();
  };
  const onKey = (e: React.KeyboardEvent) => {
    const keys: Record<string, number> = { ArrowRight: active + 1, ArrowDown: active + 1, ArrowLeft: active - 1, ArrowUp: active - 1, Home: 0, End: s.tabs.length - 1 };
    if (e.key in keys) {
      e.preventDefault();
      go(keys[e.key], true);
    }
  };

  const views = [
    <div key="a" className="grid gap-2.5 sm:grid-cols-[1.1fr_1fr]">
      <CheckinList d={d} rows={6} />
      <div className="flex flex-col gap-2.5">
        <RightNow d={d} />
        <HoursChart d={d} />
      </div>
    </div>,
    <div key="m" className="overflow-hidden rounded-[10px] ring-1 ring-navy-900/[0.08]">
      <MiniMap d={d} big className="aspect-[3/2] sm:aspect-[2/1]" />
      <div className="grid grid-cols-3 border-t border-navy-900/[0.06] text-[9.5px]">
        {[
          [d.people[3], d.away, 'bg-amber-500'],
          [d.people[5], d.quiet, 'bg-slate-400'],
          [d.sites[0], `14 ${d.onSite}`, 'bg-teal-500'],
        ].map(([a, b, dot], i) => (
          <div key={i} className={`px-3 py-2 ${i ? 'border-l border-navy-900/[0.06]' : ''}`}>
            <p className="flex items-center gap-1 truncate font-semibold text-navy-900">
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
              {a}
            </p>
            <p className="truncate text-slate">{b}</p>
          </div>
        ))}
      </div>
    </div>,
    <PayrollSheet key="p" d={d} rows={5} />,
    <div key="r" className="grid gap-2.5 sm:grid-cols-[1fr_1.15fr]">
      <HoursChart d={d} values={[296, 318, 322, 309, 331, 287]} />
      <ReportPreview d={d} />
    </div>,
    <WorkforceList key="w" d={d} />,
  ];

  return (
    <div className="grid gap-8 lg:grid-cols-[0.8fr_1.6fr] lg:gap-12">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-accent-400">{s.label}</p>
        <div role="tablist" aria-label={s.label} aria-orientation="vertical" onKeyDown={onKey} className="relative mt-5 flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
          {s.tabs.map((tab, i) => {
            const on = i === active;
            return (
              <button
                key={tab.t}
                ref={(el) => {
                  tabs.current[i] = el;
                }}
                role="tab"
                id={`show-tab-${i}`}
                aria-selected={on}
                aria-controls={`show-panel-${i}`}
                tabIndex={on ? 0 : -1}
                onClick={() => go(i)}
                className={`group relative shrink-0 rounded-xl px-4 py-3 text-left transition-colors duration-300 lg:py-4 ${on ? 'bg-white/[0.08] text-white' : 'text-navy-200 hover:bg-white/[0.04] hover:text-white'}`}
              >
                <span className={`absolute left-0 top-3 bottom-3 hidden w-[2px] rounded-full bg-accent-400 transition-transform duration-500 lg:block ${on ? 'scale-y-100' : 'scale-y-0'}`} aria-hidden />
                <span className="font-display text-base font-semibold whitespace-nowrap">{tab.t}</span>
                <span className={`hidden overflow-hidden transition-[max-height,opacity] duration-500 lg:block ${on ? 'max-h-24 opacity-100' : 'max-h-0 opacity-0'}`}>
                  <span className="mt-1 block text-sm leading-relaxed text-navy-100">{tab.d}</span>
                </span>
              </button>
            );
          })}
        </div>
        <p className="mt-4 text-sm leading-relaxed text-navy-100 lg:hidden">{s.tabs[active].d}</p>
      </div>

      <figure className="min-w-0">
        <div className="relative">
          <div className="crystal crystal-dark p-2 sm:p-3">
            <div className="relative grid items-start">
              {views.map((v, i) => {
                const on = i === active;
                const offset = i < active ? -1 : 1;
                return (
                  <div
                    key={i}
                    role="tabpanel"
                    id={`show-panel-${i}`}
                    aria-labelledby={`show-tab-${i}`}
                    aria-hidden={!on}
                    inert={!on}
                    className="[grid-area:1/1] transition-[opacity,transform,filter] duration-[650ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
                    style={{
                      opacity: on ? 1 : 0,
                      transform: on ? 'none' : `translate3d(${offset * 28}px, 0, 0) scale(0.985)`,
                      filter: on ? 'none' : 'blur(4px)',
                      pointerEvents: on ? 'auto' : 'none',
                    }}
                  >
                    <AppFrame active={[3, 1, 4, 5, 2][i]} title={`timesync · ${s.tabs[i].t}`}>
                      <p className="mb-2.5 font-display text-[13px] font-bold text-navy-900">{s.tabs[i].h}</p>
                      {v}
                    </AppFrame>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        <figcaption className="mt-3 text-xs text-navy-200">{s.note}</figcaption>
      </figure>
    </div>
  );
}
