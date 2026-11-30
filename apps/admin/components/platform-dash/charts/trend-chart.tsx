'use client';
/**
 * Smooth line / area chart over time buckets, hand-written SVG. One y-axis (every series shares its unit).
 * A null value is a gap in the line, never a zero. Crosshair + tooltip over the nearest bucket (mouse, touch,
 * and arrow keys when the chart has focus). Lines draw in progressively on first show and on a range change
 * (the parent changes `animKey`); reduced motion shows them at once (CSS).
 */
import { memo, useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { areaPath, bucketLabel, bucketTitle, nearestIndex, niceTicks, smoothPath, spansYears, type Bucket } from '@/lib/platform-insights';
import { useWidth } from '../hooks';
import { css } from '../primitives';

export interface TrendSeries {
  key: string;
  label: string;
  color: string;
  /** Draw a soft gradient under the line. */
  area?: boolean;
  /** Dashed (a derived figure such as MRR). */
  dashed?: boolean;
}

type Row = { period: string } & Record<string, unknown>;
type RowIn = { period: string };

const PAD = { top: 14, right: 12, bottom: 28, left: 52 };

function TrendChartImpl({
  rows: rowsIn,
  series,
  bucket,
  format,
  tick,
  height = 260,
  label,
  animKey,
  bars,
  integer,
}: {
  rows: ReadonlyArray<RowIn>;
  series: TrendSeries[];
  bucket: Bucket;
  /** Tooltip value. */
  format: (v: number) => string;
  /** Axis tick. */
  tick: (v: number) => string;
  height?: number;
  label: string;
  animKey?: string;
  /** Draw the (single) series as bars instead of a line. */
  bars?: boolean;
  /** Whole-number axis (counts). */
  integer?: boolean;
}) {
  const rows = rowsIn as unknown as Row[];
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const gid = useId().replace(/:/g, '');

  const geo = useMemo(() => {
    const iw = Math.max(0, width - PAD.left - PAD.right);
    const ih = height - PAD.top - PAD.bottom;
    const values = rows.flatMap((r) => series.map((s) => r[s.key])).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const max = Math.max(0, ...values);
    const yt = niceTicks(max, 4, integer);
    const top = yt[yt.length - 1]!;
    const n = rows.length;
    const band = n ? iw / n : 0;
    const xs = rows.map((_, i) => (bars ? PAD.left + band * i + band / 2 : PAD.left + (n <= 1 ? iw / 2 : (iw * i) / (n - 1))));
    const y = (v: number) => PAD.top + ih - (top ? (v / top) * ih : 0);
    const withYear = bucket === 'month' && spansYears(rows.map((r) => r.period));
    const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(iw / 72))));
    const paths = series.map((s) => {
      const pts = rows.map((r, i) => ({ x: xs[i]!, y: typeof r[s.key] === 'number' ? y(r[s.key] as number) : null }));
      return { key: s.key, line: smoothPath(pts), area: s.area ? areaPath(pts, PAD.top + ih) : '' };
    });
    return { iw, ih, yt, xs, y, band, every, withYear, paths };
  }, [rows, series, width, height, bucket, bars, integer]);

  const move = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setHover(nearestIndex(e.clientX - box.left, geo.xs));
  };
  const keys = (e: KeyboardEvent<SVGSVGElement>) => {
    if (!rows.length) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const d = e.key === 'ArrowRight' ? 1 : -1;
      setHover((h) => Math.min(rows.length - 1, Math.max(0, (h ?? (d > 0 ? -1 : rows.length)) + d)));
    } else if (e.key === 'Escape') setHover(null);
  };

  const h = hover !== null ? rows[hover] : null;
  const hx = hover !== null ? geo.xs[hover]! : 0;
  const tipLeft = Math.min(Math.max(4, hx + 14), Math.max(4, width - 212));
  const flip = hx + 14 + 200 > width;

  return (
    <div ref={ref} className="relative w-full select-none" style={{ height }}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={`${label}. Use the left and right arrow keys to read each ${bucket}; a table view is available.`}
          tabIndex={0}
          className="block touch-pan-y outline-none focus-visible:ring-2 focus-visible:ring-ps-blue-600/40 rounded-md"
          onPointerMove={move}
          onPointerDown={move}
          onPointerLeave={() => setHover(null)}
          onKeyDown={keys}
          onBlur={() => setHover(null)}
        >
          <defs>
            {series
              .filter((s) => s.area)
              .map((s) => (
                <linearGradient key={s.key} id={`${gid}-${s.key}`} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor={s.color} stopOpacity={0.18} />
                  <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                </linearGradient>
              ))}
          </defs>
          <g aria-hidden>
            {geo.yt.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={PAD.left + geo.iw} y1={geo.y(t)} y2={geo.y(t)} stroke={t === 0 ? '#d3dbe5' : 'var(--pd-grid)'} />
                <text x={PAD.left - 8} y={geo.y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--pd-muted)" className="tabular">
                  {tick(t)}
                </text>
              </g>
            ))}
            {rows.map((r, i) =>
              i % geo.every === 0 ? (
                <text key={r.period} x={geo.xs[i]} y={height - 9} textAnchor={!bars && i === 0 && rows.length > 1 ? 'start' : 'middle'} fontSize={11} fill="var(--pd-muted)">
                  {bucketLabel(r.period, bucket, { withYear: geo.withYear })}
                </text>
              ) : null,
            )}
          </g>
          {hover !== null && <line x1={hx} x2={hx} y1={PAD.top} y2={PAD.top + geo.ih} stroke="#9aa7b7" strokeDasharray="3 3" aria-hidden />}
          <g key={animKey} aria-hidden>
            {bars
              ? series.slice(0, 1).map((s) =>
                  rows.map((r, i) => {
                    const v = r[s.key];
                    if (typeof v !== 'number' || v <= 0) return null;
                    const bw = Math.max(2, Math.min(28, geo.band - 4));
                    const y0 = geo.y(v);
                    const hgt = PAD.top + geo.ih - y0;
                    const x0 = geo.xs[i]! - bw / 2;
                    const rr = Math.min(4, bw / 2, hgt);
                    return (
                      <path
                        key={r.period}
                        className={css.growY}
                        style={{ ['--d' as string]: `${Math.min(i * 18, 400)}ms` }}
                        d={`M${x0},${y0 + hgt}V${y0 + rr}Q${x0},${y0} ${x0 + rr},${y0}H${x0 + bw - rr}Q${x0 + bw},${y0} ${x0 + bw},${y0 + rr}V${y0 + hgt}Z`}
                        fill={s.color}
                        opacity={hover === null || hover === i ? 1 : 0.55}
                      />
                    );
                  }),
                )
              : series.map((s, si) => {
                  const p = geo.paths.find((x) => x.key === s.key)!;
                  return (
                    <g key={s.key}>
                      {p.area && <path d={p.area} fill={`url(#${gid}-${s.key})`} className={css.fade} style={{ ['--d' as string]: `${300 + si * 80}ms` }} />}
                      <path
                        d={p.line}
                        pathLength={1}
                        fill="none"
                        stroke={s.color}
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className={s.dashed ? css.fade : css.draw}
                        strokeDasharray={s.dashed ? '0.012 0.008' : undefined}
                        style={{ ['--d' as string]: `${si * 90}ms` }}
                      />
                    </g>
                  );
                })}
          </g>
          {h && !bars &&
            series.map((s) => {
              const v = h[s.key];
              if (typeof v !== 'number') return null;
              return <circle key={s.key} cx={hx} cy={geo.y(v)} r={4} fill={s.color} stroke="#fff" strokeWidth={2} aria-hidden />;
            })}
        </svg>
      )}
      {h && (
        <div
          role="status"
          className="pointer-events-none absolute z-10 w-[200px] rounded-lg border border-ps-line bg-white/95 px-3 py-2 text-xs shadow-ps-float backdrop-blur"
          style={{ left: flip ? Math.max(4, hx - 214) : tipLeft, top: 6 }}
        >
          <div className="mb-1.5 font-semibold text-ps-ink-800">{bucketTitle(h.period, bucket)}</div>
          {series.map((s) => {
            const v = h[s.key];
            return (
              <div key={s.key} className="flex items-center gap-2 py-0.5 text-ps-muted">
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden />
                <span className="flex-1 truncate">{s.label}</span>
                <span className="tabular font-medium text-ps-text">{typeof v === 'number' ? format(v) : 'not known'}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export const TrendChart = memo(TrendChartImpl);

/** Legend buttons that toggle series on and off (at least one always stays on). */
export function SeriesLegend({ series, hidden, onToggle }: { series: Array<{ key: string; label: string; color: string; dashed?: boolean; note?: string }>; hidden: Set<string>; onToggle: (key: string) => void }) {
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Series">
      {series.map((s) => {
        const on = !hidden.has(s.key);
        const last = on && series.filter((x) => !hidden.has(x.key)).length === 1;
        return (
          <li key={s.key}>
            <button
              type="button"
              aria-pressed={on}
              disabled={last}
              title={last ? 'At least one series stays visible' : s.note ?? (on ? `Hide ${s.label}` : `Show ${s.label}`)}
              onClick={() => onToggle(s.key)}
              className={
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-default ' +
                (on ? 'border-ps-line bg-white text-ps-text hover:bg-slate-50' : 'border-dashed border-ps-line bg-transparent text-ps-muted line-through decoration-1 hover:bg-slate-50')
              }
            >
              <span
                className="h-2 w-3 rounded-full"
                style={on ? { background: s.color } : { border: `1.5px solid ${s.color}` }}
                aria-hidden
              />
              {s.label}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
