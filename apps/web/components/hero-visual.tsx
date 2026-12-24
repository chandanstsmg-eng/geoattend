import { BadgeCheck, MapPin } from 'lucide-react';
import type { Copy } from '@/lib/i18n';
import { AppFrame, CheckinList, HoursChart, MiniMap, RightNow, initials } from './product';
import { Tilt } from './motion';

// The hero's product scene: the Overview of the dashboard, with two crystal panels resting on it. The glass
// sits over real interface, so what it bends is the product itself. Example data, captioned as such.

export function HeroVisual({ d, caption }: { d: Copy['demo']; caption: string }) {
  return (
    <figure className="relative mx-auto w-full max-w-[640px] lg:max-w-none">
      <Tilt>
        <div aria-hidden className="relative select-none pb-10 pt-8 sm:pb-12 sm:pl-8 sm:pt-10">
          {/* Soft floor shadow: the scene rests on something */}
          <div className="absolute inset-x-[8%] bottom-4 h-10 rounded-[50%] bg-navy-900/25 blur-2xl" />

          <div className="relative shadow-[0_40px_80px_-30px_rgb(4_33_47/0.45),0_10px_24px_-12px_rgb(4_33_47/0.2)] [border-radius:14px]">
            <AppFrame title="iamin365 · Overview">
              <RightNow d={d} />
              <div className="mt-2.5 grid gap-2.5 sm:grid-cols-[1.35fr_1fr]">
                <div className="overflow-hidden rounded-[10px] ring-1 ring-navy-900/[0.08]">
                  <p className="flex items-center gap-1.5 border-b border-navy-900/[0.06] px-3 py-1.5 text-[10px] font-semibold text-navy-900">
                    <span className="relative flex h-1.5 w-1.5">
                      <span className="ping-soft absolute inset-0 rounded-full bg-teal-500" />
                      <span className="relative h-1.5 w-1.5 rounded-full bg-teal-500" />
                    </span>
                    {d.live}
                  </p>
                  <MiniMap d={d} />
                </div>
                <div className="hidden flex-col gap-2.5 sm:flex">
                  <CheckinList d={d} rows={3} />
                  <HoursChart d={d} />
                </div>
              </div>
            </AppFrame>
          </div>

          {/* Crystal: the check-in that just arrived */}
          <div className="crystal absolute bottom-0 left-0 w-[72%] max-w-[260px] sm:w-[58%] p-3 sm:-left-2 sm:bottom-2 sm:p-3.5 [transform:translateZ(40px)]">
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-navy-800 text-[11px] font-bold text-white">{initials(d.people[0])}</span>
              <div className="min-w-0">
                <p className="truncate text-[12px] font-semibold text-navy-900">{d.people[0]}</p>
                <p className="flex items-center gap-1 truncate text-[10.5px] text-navy-900/70">
                  <MapPin className="h-3 w-3 shrink-0" /> {d.inside}
                </p>
              </div>
              <span className="ml-auto font-display text-[13px] font-bold tabular-nums text-navy-900">08:52</span>
            </div>
            <div className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-white/55 px-2 py-1.5 text-[10.5px] font-semibold text-teal-800 ring-1 ring-white/70">
              <BadgeCheck className="h-3.5 w-3.5 shrink-0" />
              {d.verified}
              <span className="ml-auto font-medium text-navy-900/60">{d.accuracy}</span>
            </div>
          </div>

          {/* Crystal: the month's payroll, waiting for the owner */}
          <div className="crystal absolute right-0 top-0 w-[46%] max-w-[230px] p-3 sm:-right-3 sm:p-3.5 [transform:translateZ(60px)]">
            <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-navy-900/60">{d.payrollTitle}</p>
            <p className="mt-1 font-display text-[20px] font-bold leading-none tracking-tight text-navy-900 tabular-nums sm:text-[22px]">₹12,78,657</p>
            <p className="mt-1 text-[10px] text-navy-900/65">{d.payrollNet}</p>
            <div className="mt-2.5 flex items-center gap-1" aria-hidden>
              {[1, 1, 1, 0].map((done, i) => (
                <span key={i} className={`h-1 flex-1 rounded-full ${done ? 'bg-navy-800' : 'bg-navy-900/15'}`} />
              ))}
            </div>
            <p className="mt-1.5 flex items-center gap-1.5 text-[10.5px] font-semibold text-accent-700">
              <span className="h-1.5 w-1.5 rounded-full bg-accent-500" />
              {d.payrollState}
            </p>
          </div>
        </div>
      </Tilt>
      <figcaption className="mt-1 text-right text-xs text-slate">{caption}</figcaption>
    </figure>
  );
}
