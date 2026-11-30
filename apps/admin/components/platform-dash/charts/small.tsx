'use client';
/** Sparkline and donut, hand-written SVG. */
import { memo, useMemo } from 'react';
import { donutArcs, smoothPath, type Arc } from '@/lib/platform-insights';
import { css } from '../primitives';

/**
 * A tiny trend line from a real series (nulls are gaps). Renders nothing with fewer than two real points:
 * a sparkline is only drawn when there is history to show.
 */
export const Sparkline = memo(function Sparkline({ values, color = 'currentColor', width = 96, height = 28, label }: { values: Array<number | null>; color?: string; width?: number; height?: number; label: string }) {
  const d = useMemo(() => {
    const real = values.filter((v): v is number => typeof v === 'number');
    if (real.length < 2) return null;
    const min = Math.min(...real);
    const max = Math.max(...real);
    const span = max - min || 1;
    const pts = values.map((v, i) => ({ x: 2 + ((width - 4) * i) / Math.max(1, values.length - 1), y: v === null ? null : 3 + (height - 6) * (1 - (v - min) / span) }));
    return smoothPath(pts);
  }, [values, width, height]);
  if (!d) return null;
  return (
    <svg width={width} height={height} role="img" aria-label={label} className="block overflow-visible">
      <path d={d} pathLength={1} fill="none" stroke={color} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={css.draw} />
    </svg>
  );
});

/** Centre-line arc (for a stroked donut segment), 0 = 12 o'clock, clockwise. */
function arc(cx: number, cy: number, r: number, a0: number, a1: number) {
  const f = (n: number) => Math.round(n * 100) / 100;
  if (a1 - a0 >= Math.PI * 2 - 1e-3) a1 = a0 + Math.PI * 2 - 1e-3;
  const p = (a: number) => `${f(cx + r * Math.sin(a))},${f(cy - r * Math.cos(a))}`;
  return `M${p(a0)}A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)}`;
}

export interface DonutItem {
  key: string;
  label: string;
  value: number;
  color: string;
}

/**
 * Animated donut. Hovering (or focusing a legend row, via `active`) lifts one segment and shows its share in
 * the centre; otherwise the centre shows the total.
 */
export const Donut = memo(function Donut({
  items,
  size = 200,
  thickness = 22,
  active,
  onActive,
  centre,
  label,
}: {
  items: DonutItem[];
  size?: number;
  thickness?: number;
  active: string | null;
  onActive: (key: string | null) => void;
  centre: { value: string; caption: string };
  label: string;
}) {
  const arcs: Arc[] = useMemo(() => donutArcs(items.map((i) => ({ key: i.key, value: i.value })), 0.045), [items]);
  const c = size / 2;
  const r = c - thickness / 2 - 4;
  const act = active ? arcs.find((a) => a.key === active) : null;
  const actItem = act ? items.find((i) => i.key === act.key) : null;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} className="block max-w-full">
      <circle cx={c} cy={c} r={r} fill="none" stroke="#eef2f6" strokeWidth={thickness} />
      {arcs.map((a, i) => {
        const it = items.find((x) => x.key === a.key)!;
        const on = !active || active === a.key;
        return (
          <path
            key={a.key}
            d={arc(c, c, r, a.start, a.end)}
            pathLength={1}
            fill="none"
            stroke={it.color}
            strokeWidth={active === a.key ? thickness + 6 : thickness}
            strokeLinecap="butt"
            className={css.sweep}
            style={{ ['--d' as string]: `${i * 90}ms`, opacity: on ? 1 : 0.28, transition: 'opacity 160ms, stroke-width 160ms' }}
            onPointerEnter={() => onActive(a.key)}
            onPointerLeave={() => onActive(null)}
          >
            <title>{`${it.label}: ${a.value} (${a.pct}%)`}</title>
          </path>
        );
      })}
      <text x={c} y={c - 4} textAnchor="middle" fontSize={actItem ? 26 : 30} fontWeight={650} fill="var(--pd-ink)" className="tabular" aria-hidden>
        {actItem ? `${act!.pct}%` : centre.value}
      </text>
      <text x={c} y={c + 16} textAnchor="middle" fontSize={11} fill="var(--pd-muted)" aria-hidden>
        {actItem ? actItem.label : centre.caption}
      </text>
    </svg>
  );
});
