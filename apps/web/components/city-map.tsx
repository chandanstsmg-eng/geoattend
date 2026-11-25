import type { Copy } from '@/lib/i18n';

// The live-workforce map at full width: a dark city plan with four workplaces and their geofences.
// Teal = inside, amber = stepped outside, dashed grey = phone silent. Positions drift slightly, as live ones do.
// Example data; the section's caption says so.

const SITES = [
  { x: 300, y: 205, r: 92, n: 0 },
  { x: 805, y: 150, r: 74, n: 1 },
  { x: 650, y: 390, r: 82, n: 2 },
  { x: 1010, y: 360, r: 60, n: -1 },
];

// People inside each site, as offsets from its centre.
const CREW: [number, number][][] = [
  [[-38, -22], [-12, -40], [22, -18], [40, 14], [-30, 28], [6, 36], [-52, 4], [30, -44], [-8, 6], [52, -10], [16, 56], [-22, -60], [44, 40], [-48, 46]],
  [[-26, -18], [18, -30], [30, 12], [-10, 26], [-36, 10], [8, -4], [34, -40], [-20, 40]],
  [[-30, -30], [20, -36], [34, 6], [-6, 30], [-40, 10], [10, -6], [44, 34], [-24, 50], [26, 54]],
  [[-18, -12], [16, 10], [-4, 22], [22, -22]],
];

export function CityMap({ d, className = '' }: { d: Copy['demo']; className?: string }) {
  const names = [d.sites[0], d.sites[1], d.sites[2], ''];
  return (
    <svg viewBox="0 0 1200 520" className={`block h-auto w-full ${className}`} preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <radialGradient id="cm-glow" cx="50%" cy="40%" r="70%">
          <stop offset="0" stopColor="#0f4a68" />
          <stop offset="1" stopColor="#062c40" />
        </radialGradient>
        <pattern id="cm-blocks" width="38" height="38" patternUnits="userSpaceOnUse" patternTransform="rotate(-8)">
          <rect width="38" height="38" fill="none" />
          <rect x="3" y="3" width="32" height="32" rx="3" fill="#ffffff" fillOpacity="0.025" />
        </pattern>
      </defs>
      <rect width="1200" height="520" fill="url(#cm-glow)" />
      <rect width="1200" height="520" fill="url(#cm-blocks)" />
      {/* Lake and parks */}
      <path d="M0 440 C120 410 220 470 360 452 S600 420 700 470 S900 520 1000 486 L1200 470 V520 H0Z" fill="#0b3a55" />
      <path d="M470 60 c40 -20 110 -12 130 22 s-20 70 -80 66 s-90 -60 -50 -88z" fill="#0d4a52" fillOpacity="0.55" />
      <rect x="930" y="40" width="140" height="90" rx="14" fill="#0d4a52" fillOpacity="0.5" />
      {/* Roads */}
      <g fill="none" stroke="#ffffff" strokeLinecap="round">
        <path d="M-10 300 C200 280 420 312 640 292 S1000 250 1210 268" strokeOpacity="0.16" strokeWidth="14" />
        <path d="M560 -10 C548 140 590 320 572 530" strokeOpacity="0.16" strokeWidth="12" />
        <path d="M-10 92 C260 110 520 70 800 86 S1080 110 1210 96" strokeOpacity="0.1" strokeWidth="7" />
        <path d="M150 -10 L196 530 M420 -10 L404 530 M720 -10 L760 530 M930 -10 L900 530 M1100 -10 L1120 530" strokeOpacity="0.08" strokeWidth="5" />
        <path d="M-10 190 L1210 168 M-10 404 L1210 380" strokeOpacity="0.08" strokeWidth="5" />
      </g>
      {/* Geofences */}
      {SITES.map((s, i) => (
        <g key={i}>
          <circle cx={s.x} cy={s.y} r={s.r} fill="#5eead4" fillOpacity="0.06" stroke="#9fd8e6" strokeOpacity="0.55" strokeWidth="1.5" strokeDasharray="6 6" />
          <rect x={s.x - 7} y={s.y - 7} width="14" height="14" rx="3" fill="#dde9f0" />
        </g>
      ))}
      {SITES.map((s, i) =>
        CREW[i].map(([dx, dy], j) => (
          <circle
            key={`${i}-${j}`}
            cx={s.x + dx}
            cy={s.y + dy}
            r="6"
            fill="#2dd4bf"
            stroke="#062c40"
            strokeWidth="2.5"
            className="drift"
            style={{ ['--t' as string]: `${6 + ((i + j) % 5)}s`, ['--dx' as string]: `${((i + j) % 3) - 1}px`, ['--dy' as string]: `${(j % 2 ? -1 : 1) * 1.5}px`, animationDelay: `${-(i * 3 + j) * 0.6}s` }}
          />
        )),
      )}
      {/* Stepped outside, and a silent phone */}
      <circle cx="455" cy="252" r="16" fill="#f59e0b" fillOpacity="0.3" className="ping-soft" />
      <circle cx="455" cy="252" r="7" fill="#f59e0b" stroke="#062c40" strokeWidth="2.5" />
      <circle cx="868" cy="118" r="7" fill="none" stroke="#94a3b8" strokeWidth="2.5" strokeDasharray="3 2.5" />
      {/* Site labels */}
      {SITES.map((s, i) =>
        names[i] ? (
          <text key={`t${i}`} x={s.x} y={s.y + s.r + 22} textAnchor="middle" fontSize="15" fontWeight="600" fill="#dde9f0" fontFamily="var(--font-manrope), system-ui">
            {names[i]}
          </text>
        ) : null,
      )}
    </svg>
  );
}
