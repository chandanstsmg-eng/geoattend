import { Camera, Check, CheckCircle2, Clock, MapPin, Signal, Wifi } from 'lucide-react';
import type { Copy } from '@/lib/i18n';
import { LogoSymbol } from './logo';

// An illustration of the product built in HTML and SVG (not a screenshot): the owner's dashboard for one
// workplace and a staff phone that has just checked in. Names and numbers are examples, and the caption says so.

const PEOPLE = [
  { x: 88, y: 86 },
  { x: 120, y: 118 },
  { x: 136, y: 82 },
  { x: 100, y: 128 },
  { x: 78, y: 108 },
];

function MapSketch({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 300 190" className={`block h-auto w-full ${className}`} preserveAspectRatio="xMidYMid slice">
      <rect width="300" height="190" fill="#e6edf2" />
      <path d="M0 150 300 96M88 0l34 190M222 0l-18 190" stroke="#fff" strokeWidth="11" />
      <path d="M0 40h300" stroke="#fff" strokeWidth="5" />
      <rect x="236" y="120" width="56" height="58" rx="6" fill="#d6e6d5" />
      <rect x="12" y="58" width="58" height="40" rx="6" fill="#dfe5eb" />
      <circle cx="110" cy="104" r="56" fill="#083e5a" fillOpacity="0.08" stroke="#083e5a" strokeWidth="1.6" strokeDasharray="5 4" />
      <g transform="translate(99 92)">
        <rect width="22" height="18" y="6" rx="2" fill="#083e5a" />
        <path d="M-2 8 11 0l13 8z" fill="#083e5a" />
      </g>
      {PEOPLE.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r="5.5" fill="#14618a" stroke="#fff" strokeWidth="2.2" />
      ))}
      <circle cx="244" cy="52" r="16" fill="#e36c00" fillOpacity="0.3" className="ping-soft" />
      <circle cx="244" cy="52" r="6" fill="#e36c00" stroke="#fff" strokeWidth="2.2" />
    </svg>
  );
}

export function HeroVisual({ m }: { m: Copy['mock'] }) {
  const kpis = [
    { label: m.present, n: 18, dot: 'bg-emerald-500' },
    { label: m.late, n: 2, dot: 'bg-amber-500' },
    { label: m.away, n: 1, dot: 'bg-accent-500' },
    { label: m.notIn, n: 3, dot: 'bg-gray-300' },
  ];
  return (
    <figure className="relative mx-auto w-full max-w-xl pb-16 sm:pb-10 lg:max-w-none">
      <div aria-hidden className="pointer-events-none select-none">
        {/* Dashboard window */}
        <div className="overflow-hidden rounded-xl bg-white shadow-[0_24px_60px_-20px_rgb(4_33_47/0.35)] ring-1 ring-navy-900/10">
          <div className="flex items-center gap-2 border-b border-gray-100 bg-navy-50/60 px-3 py-2">
            <span className="flex gap-1">
              <span className="h-2 w-2 rounded-full bg-gray-300" />
              <span className="h-2 w-2 rounded-full bg-gray-300" />
              <span className="h-2 w-2 rounded-full bg-gray-300" />
            </span>
            <LogoSymbol className="ml-2 h-4 w-4" />
            <span className="text-[11px] font-semibold text-navy-900">{m.dashTitle}</span>
          </div>
          <div className="p-3 sm:p-4">
            <div className="grid grid-cols-4 gap-1.5 sm:gap-2">
              {kpis.map((k) => (
                <div key={k.label} className="rounded-lg bg-canvas px-2 py-1.5 sm:px-2.5 sm:py-2">
                  <p className="text-lg font-bold leading-tight tabular-nums text-navy-900 sm:text-xl">{k.n}</p>
                  <p className="flex items-center gap-1 text-[9px] leading-tight text-gray-600 sm:text-[11px]">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${k.dot}`} />
                    <span className="truncate">{k.label}</span>
                  </p>
                </div>
              ))}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1.5fr]">
              <div className="hidden rounded-lg p-2.5 ring-1 ring-gray-200 sm:block">
                <p className="text-[11px] font-semibold text-navy-900">{m.approvals}</p>
                <ul className="mt-2 space-y-1.5">
                  {m.approvalItems.map((a) => (
                    <li key={a} className="flex items-center justify-between gap-2 rounded-md bg-canvas px-2 py-1.5 text-[10px] text-gray-700">
                      <span className="truncate">{a}</span>
                      <span className="shrink-0 rounded bg-navy-800 px-1.5 py-0.5 font-semibold text-white">{m.approve}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-3 space-y-1.5">
                  {[78, 64, 90].map((w, i) => (
                    <div key={i} className="h-1.5 rounded-full bg-navy-50">
                      <div className="h-1.5 rounded-full bg-navy-600/70" style={{ width: `${w}%` }} />
                    </div>
                  ))}
                </div>
              </div>
              <div className="overflow-hidden rounded-lg ring-1 ring-gray-200">
                <p className="flex items-center gap-1.5 border-b border-gray-100 px-2.5 py-1.5 text-[11px] font-semibold text-navy-900">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> {m.liveMap}
                </p>
                <MapSketch />
              </div>
            </div>
          </div>
        </div>

        {/* Staff phone */}
        <div className="absolute -bottom-2 right-2 w-40 rounded-[1.6rem] border-[5px] border-navy-950 bg-navy-950 shadow-2xl sm:-bottom-6 sm:-left-6 sm:right-auto sm:w-48 lg:-left-10">
          <div className="overflow-hidden rounded-[1.2rem] bg-white">
            <div className="flex items-center justify-between bg-navy-800 px-3 pb-1.5 pt-2 text-[9px] text-white">
              <span className="tabular-nums">08:56</span>
              <span className="flex items-center gap-1">
                <Signal className="h-2.5 w-2.5" />
                <Wifi className="h-2.5 w-2.5" />
              </span>
            </div>
            <div className="bg-navy-800 px-3 pb-2.5 text-white">
              <p className="flex items-center gap-1 text-[10px] text-navy-100">
                <Clock className="h-3 w-3" /> {m.phoneShift}
              </p>
            </div>
            <div className="space-y-2 p-2.5">
              <div className="rounded-lg bg-emerald-50 p-2 ring-1 ring-emerald-200">
                <p className="flex items-center gap-1 text-[11px] font-semibold text-emerald-800">
                  <MapPin className="h-3 w-3" /> {m.phoneInside}
                </p>
                <p className="mt-0.5 text-[9px] text-emerald-700">{m.phoneAccuracy}</p>
              </div>
              <div className="flex items-center justify-center gap-1 rounded-lg bg-accent-600 py-1.5 text-[10px] font-semibold text-white">
                <Camera className="h-3 w-3" /> {m.phoneSelfie}
              </div>
              <div className="flex items-center gap-1.5 rounded-lg bg-navy-50 p-2 text-[10px] font-semibold text-navy-900">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" /> {m.phoneDone}
              </div>
            </div>
          </div>
        </div>

        {/* Verified badge */}
        <div className="absolute -top-4 right-4 hidden items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-navy-900 shadow-lg ring-1 ring-gray-200 sm:flex">
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-600 text-white">
            <Check className="h-3 w-3" strokeWidth={3} />
          </span>
          {m.phoneAccuracy}
        </div>
      </div>
      <figcaption className="absolute bottom-0 left-0 text-xs text-gray-500 sm:left-auto sm:right-0">{m.example}</figcaption>
    </figure>
  );
}
