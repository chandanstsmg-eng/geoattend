/**
 * The platform overview's data: a typed client for /api/v1/platform/insights/*, /preferences/dashboard and
 * /exports/*.csv (docs/platform-dash/BRIEF.md "API contract"), plus the pure helpers the widgets use (money
 * and axis labels, bucket labels, chart geometry, donut maths, widget order, renewal filters). The helpers
 * have no browser or React code, so they are tested directly (platform-insights.test.ts).
 *
 * Money is integer paise everywhere, as the API sends it. A null in a series means "not known for that
 * bucket" and is drawn as a gap, never as zero.
 */
import { pget, pput } from './platform-api';
import { fmtINR, fmtINRCompact } from './platform-billing';
import { filenameFromDisposition } from './download';
import { ApiError, failureMessage } from './api';
import { rangeQuery, type PlatformRangeValue } from './platform-shell';

export { fmtINR, fmtINRCompact };

// ── Shapes (contract) ──

export type Bucket = 'day' | 'week' | 'month';

export interface RevenuePoint {
  period: string;
  collectedPaise: number | null;
  invoicedPaise: number | null;
  mrrPaise: number | null;
  outstandingPaise: number | null;
}
export interface RevenueInsights {
  bucket: Bucket;
  series: RevenuePoint[];
  totals: Partial<Record<'collectedPaise' | 'invoicedPaise' | 'mrrPaise' | 'outstandingPaise', number | null>> & Record<string, unknown>;
  hasHistory: boolean;
  /** When billing records start (periods before are null). */
  historyStartsAt?: string | null;
  notes?: string[] | string | null;
  from?: string;
  to?: string;
  generatedAt: string;
}

export interface GrowthPoint {
  period: string;
  newCompanies: number | null;
  activeCompanies: number | null;
  employees: number | null;
  supervisors: number | null;
  activeUsers: number | null;
}
export interface GrowthInsights {
  bucket?: Bucket;
  series: GrowthPoint[];
  notes?: string[] | string | null;
  hasHistory?: boolean;
  generatedAt: string;
}

export interface SubscriptionInsights {
  active: number;
  trial: number;
  endingSoon: number;
  grace: number;
  expired: number;
  suspended: number;
  total: number;
  byEdition: Array<{ code: string; name: string; count: number }>;
  generatedAt: string;
}

export type PaymentStatusKey = 'successful' | 'pending' | 'failed' | 'refunded';
export interface PaymentRecent {
  id?: string;
  companyId?: string | null;
  orgId?: string | null;
  companyName?: string | null;
  company?: string | { id?: string; name?: string } | null;
  amountPaise: number;
  status: string;
  method?: string | null;
  at: string;
}
export interface RenewalRow {
  orgId: string;
  name: string;
  edition: string | { code: string; name: string } | null;
  status: string;
  endsOn: string | null;
  daysLeft: number | null;
  /** OVERDUE (past due), DUE (amount due), CLEAR (paid up), NO_PLAN (no billing subscription). */
  paymentStatus: 'OVERDUE' | 'DUE' | 'CLEAR' | 'NO_PLAN' | (string & {}) | null;
  amountDuePaise?: number;
  href?: string;
  autoRenew: boolean | null;
}
export interface PaymentsInsights {
  /** Status distribution for the range (count + paise each). */
  status?: Partial<Record<PaymentStatusKey, { count: number; paise?: number; amountPaise?: number }>>;
  distribution?: Partial<Record<PaymentStatusKey, { count: number; paise?: number; amountPaise?: number }>>;
  recent: PaymentRecent[];
  invoices: { issued: number; paid: number; overdue: number; outstandingPaise: number; overduePaise?: number };
  renewals: RenewalRow[];
  /** The API sends { month: 'YYYY-MM', instalments, scheduledPaise }. */
  forecast: Array<{ month: string; instalments?: number; scheduledPaise?: number; paise?: number; amountPaise?: number; count?: number }>;
  notes?: string[] | string | null;
  generatedAt: string;
}

export interface ActivityItem {
  id: string;
  at: string;
  kind: string;
  title: string;
  description?: string | null;
  companyId: string | null;
  companyName: string | null;
  actor: string | null;
  status: string | null;
}
export interface ActivityPage {
  items: ActivityItem[];
  nextCursor: string | null;
  generatedAt?: string;
}

export interface HealthInsights {
  /** The API answers { ok: true, uptimeSeconds } (older shapes: 'ok' / boolean). */
  api: { ok: boolean; uptimeSeconds?: number } | 'ok' | string | boolean | null;
  status?: string;
  checkedAt?: string;
  notes?: string[] | string | null;
  database: { ok: boolean | null; latencyMs: number | null } | null;
  jobs: Array<{ name: string; lastRunAt: string | null; lastStatus: string | null; overdue: boolean | null; lastOkAt?: string | null; consecutiveFailures?: number | null; lastError?: string | null }> | null;
  email: { provider: string | null; configured: boolean | null; lastSentAt: string | null; failures24h: number | null } | null;
  payments: { gateway: string | null; mode: string | null } | null;
  backup: { lastAt: string | null; ageHours: number | null } | null;
  generatedAt: string;
}

export interface DashboardPrefs {
  order: string[];
  hidden: string[];
}

// ── Client ──

export const INSIGHT_PATHS = {
  revenue: '/insights/revenue',
  growth: '/insights/growth',
  subscriptions: '/insights/subscriptions',
  payments: '/insights/payments',
  activity: '/insights/activity',
  health: '/insights/health',
  prefs: '/preferences/dashboard',
} as const;

const withRange = (path: string, r: PlatformRangeValue) => `${path}?${rangeQuery(r)}`;

/** One react-query key per endpoint + range (the range part is the exact query string the API gets). */
export const insightKey = (name: string, r?: PlatformRangeValue) => (r ? ['platform', 'insights', name, rangeQuery(r)] : ['platform', 'insights', name]);

export const fetchRevenue = (r: PlatformRangeValue) => pget<RevenueInsights>(withRange(INSIGHT_PATHS.revenue, r));
export const fetchGrowth = (r: PlatformRangeValue) => pget<GrowthInsights>(withRange(INSIGHT_PATHS.growth, r));
export const fetchSubscriptions = () => pget<SubscriptionInsights>(INSIGHT_PATHS.subscriptions);
export const fetchPayments = (r: PlatformRangeValue) => pget<PaymentsInsights>(withRange(INSIGHT_PATHS.payments, r));
export const fetchHealth = () => pget<HealthInsights>(INSIGHT_PATHS.health);
export const fetchActivity = (cursor: string | null, limit = 20) =>
  pget<ActivityPage>(`${INSIGHT_PATHS.activity}?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
export const fetchPrefs = () => pget<DashboardPrefs>(INSIGHT_PATHS.prefs);
export const savePrefs = (p: DashboardPrefs) => pput<DashboardPrefs>(INSIGHT_PATHS.prefs, p);

export const EXPORTS = [
  { key: 'companies', label: 'Companies', hint: 'Every company, status, edition and renewal date' },
  { key: 'subscriptions', label: 'Subscription summary', hint: 'Plans, terms and standing' },
  { key: 'payments', label: 'Revenue & payments', hint: 'Payments in the selected range' },
  { key: 'overdue', label: 'Overdue invoices', hint: 'Unpaid invoices past their due date' },
] as const;
export type ExportKey = (typeof EXPORTS)[number]['key'];
export const exportPath = (key: ExportKey, r: PlatformRangeValue) => `/api/v1/platform/exports/${key}.csv?${rangeQuery(r)}`;

/** Downloads a platform CSV export with the console's own session (refreshing it once on a 401). */
export async function downloadPlatformCsv(key: ExportKey, r: PlatformRangeValue): Promise<string> {
  const url = exportPath(key, r);
  const send = () => fetch(url, { credentials: 'same-origin' }).catch(() => {
    throw new ApiError(0, 'NETWORK', failureMessage({ network: true }));
  });
  let res = await send();
  if (res.status === 401) {
    const ok = await fetch('/api/v1/platform/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', credentials: 'same-origin' })
      .then((x) => x.ok)
      .catch(() => false);
    if (ok) res = await send();
  }
  if (!res.ok) {
    const json = await res.json().catch(() => null);
    throw new ApiError(res.status, json?.error?.code ?? `HTTP_${res.status}`, failureMessage({ status: res.status, apiMessage: json?.error?.message }));
  }
  const blob = await res.blob();
  const name = filenameFromDisposition(res.headers.get('Content-Disposition'), `timesync-${key}.csv`);
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
  return name;
}

// ── Money and numbers ──

/** Axis tick for paise: "₹0", "₹500", "₹12K", "₹1.5L", "₹2Cr" — short enough for a 44px gutter. */
export function inrTick(paise: number): string {
  const r = Math.abs(paise) / 100;
  const neg = paise < 0 ? '−' : '';
  const trim = (n: number) => (n >= 10 ? Math.round(n).toString() : n.toFixed(1).replace(/\.0$/, ''));
  if (r === 0) return '₹0';
  if (r >= 1e7) return `${neg}₹${trim(r / 1e7)}Cr`;
  if (r >= 1e5) return `${neg}₹${trim(r / 1e5)}L`;
  if (r >= 1e3) return `${neg}₹${trim(r / 1e3)}K`;
  return `${neg}₹${Math.round(r)}`;
}

/** Whole numbers with Indian grouping ("1,23,456"). */
export const fmtCount = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? '—' : new Intl.NumberFormat('en-IN').format(Math.round(n)));

/** "1 company", "3 companies". */
export const plural = (n: number, one: string, many = `${one}s`) => `${fmtCount(n)} ${n === 1 ? one : many}`;

/** 0 and about four round steps up to at least `max` (never a 0..0 axis); `integer` for counts. */
export function niceTicks(max: number, steps = 4, integer = false): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / steps;
  const mag = 10 ** Math.floor(Math.log10(raw));
  let step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  if (integer) step = Math.max(1, Math.ceil(step));
  const out: number[] = [];
  for (let v = 0; v < max + step * 0.999; v += step) out.push(Math.round(v * 1e6) / 1e6);
  if (out[out.length - 1]! < max) out.push(out[out.length - 1]! + step);
  return out;
}

/** The notes an answer carries, as a list (the API may send a string or an array). */
export const noteList = (n: string[] | string | null | undefined): string[] => (Array.isArray(n) ? n.filter(Boolean) : n ? [n] : []);

// ── Buckets ──

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function parts(period: string): { y: number; m: number; d: number | null } | null {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(period);
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: m[3] ? Number(m[3]) : null };
}

/** Short x-axis label: day "30 Nov", week "24 Nov" (its first day), month "Nov" (or "Nov 26" when years differ). */
export function bucketLabel(period: string, bucket: Bucket, opts: { withYear?: boolean } = {}): string {
  const p = parts(period);
  if (!p) return period;
  const mon = MONTHS[p.m - 1] ?? '';
  if (bucket === 'month') return opts.withYear ? `${mon} ${String(p.y).slice(2)}` : mon;
  return `${p.d ?? 1} ${mon}`;
}

/** Full label for a tooltip or table: "30 Nov 2026", "Week of 24 Nov 2026", "November 2026". */
export function bucketTitle(period: string, bucket: Bucket): string {
  const p = parts(period);
  if (!p) return period;
  const mon = MONTHS[p.m - 1] ?? '';
  if (bucket === 'month') return `${new Date(Date.UTC(p.y, p.m - 1, 1)).toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' })} ${p.y}`;
  const day = `${p.d ?? 1} ${mon} ${p.y}`;
  return bucket === 'week' ? `Week of ${day}` : day;
}

/** Whether a series spans more than one calendar year (then month labels carry the year). */
export const spansYears = (periods: string[]) => new Set(periods.map((p) => p.slice(0, 4))).size > 1;

// ── Chart geometry ──

export interface Pt {
  x: number;
  y: number | null;
}

/**
 * A smooth (monotone cubic, so it never overshoots between points) SVG path through the points; a null y
 * breaks the line, so missing data shows as a gap. A lone point between gaps becomes a tiny segment so it
 * is still visible with round caps.
 */
export function smoothPath(points: Pt[]): string {
  const runs: Array<Array<{ x: number; y: number }>> = [];
  let cur: Array<{ x: number; y: number }> = [];
  for (const p of points) {
    if (p.y === null || !Number.isFinite(p.y)) {
      if (cur.length) runs.push(cur);
      cur = [];
    } else cur.push({ x: p.x, y: p.y });
  }
  if (cur.length) runs.push(cur);
  return runs.map(monotone).join('');
}

function monotone(pts: Array<{ x: number; y: number }>): string {
  const f = (n: number) => Math.round(n * 100) / 100;
  if (pts.length === 1) return `M${f(pts[0]!.x)},${f(pts[0]!.y)}h0.01`;
  const n = pts.length;
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1]!.x - pts[i]!.x);
    m.push(dx[i]! === 0 ? 0 : (pts[i + 1]!.y - pts[i]!.y) / dx[i]!);
  }
  const t: number[] = [m[0]!];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1]! * m[i]! <= 0 ? 0 : (m[i - 1]! + m[i]!) / 2);
  t.push(m[n - 2]!);
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i]! / m[i]!;
    const b = t[i + 1]! / m[i]!;
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      t[i] = k * a * m[i]!;
      t[i + 1] = k * b * m[i]!;
    }
  }
  let d = `M${f(pts[0]!.x)},${f(pts[0]!.y)}`;
  for (let i = 0; i < n - 1; i++) {
    const p = pts[i]!;
    const q = pts[i + 1]!;
    const h = dx[i]! / 3;
    d += `C${f(p.x + h)},${f(p.y + t[i]! * h)} ${f(q.x - h)},${f(q.y - t[i + 1]! * h)} ${f(q.x)},${f(q.y)}`;
  }
  return d;
}

/** The filled area under each unbroken run of a smooth line, down to `baseY`. */
export function areaPath(points: Pt[], baseY: number): string {
  const out: string[] = [];
  let run: Pt[] = [];
  const flush = () => {
    if (run.length > 1) {
      const line = smoothPath(run);
      out.push(`${line}L${run[run.length - 1]!.x},${baseY}L${run[0]!.x},${baseY}Z`);
    }
    run = [];
  };
  for (const p of points) {
    if (p.y === null || !Number.isFinite(p.y)) flush();
    else run.push(p);
  }
  flush();
  return out.join('');
}

/** Index of the bucket nearest to x (for a crosshair over evenly spaced points). */
export function nearestIndex(x: number, xs: number[]): number {
  if (!xs.length) return -1;
  let best = 0;
  for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i]! - x) < Math.abs(xs[best]! - x)) best = i;
  return best;
}

/** Whether any point of these series has a real (non-null) value above zero. */
export function seriesHasData<T extends object>(rows: T[], keys: Array<keyof T>): boolean {
  return rows.some((r) => keys.some((k) => typeof r[k] === 'number' && (r[k] as unknown as number) !== 0));
}

/** Whether a field is null in every bucket (cannot be reconstructed), so the chart says so instead of drawing 0. */
export const allNull = <T extends object>(rows: T[], key: keyof T) => rows.length > 0 && rows.every((r) => r[key] === null || r[key] === undefined);

// ── Donut ──

/**
 * Whole percentages for counts that add up to exactly 100 (largest remainder), so a legend never shows
 * 33 + 33 + 33. All zero → all zero.
 */
export function percentages(counts: number[]): number[] {
  const total = counts.reduce((a, b) => a + Math.max(0, b), 0);
  if (!total) return counts.map(() => 0);
  const raw = counts.map((c) => (Math.max(0, c) / total) * 100);
  const floor = raw.map(Math.floor);
  let left = 100 - floor.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, rem: r - floor[i]! })).sort((a, b) => b.rem - a.rem || counts[b.i]! - counts[a.i]!);
  for (const o of order) {
    if (left <= 0) break;
    if (counts[o.i]! > 0) {
      floor[o.i]!++;
      left--;
    }
  }
  return floor;
}

export interface Arc {
  key: string;
  value: number;
  /** Radians, 0 = 12 o'clock, clockwise. */
  start: number;
  end: number;
  pct: number;
}

/**
 * Donut segments for these values, clockwise from 12 o'clock, with a small gap between segments (none when
 * only one segment is non-zero). Zero values get no arc.
 */
export function donutArcs(items: Array<{ key: string; value: number }>, gap = 0.035): Arc[] {
  const total = items.reduce((a, b) => a + Math.max(0, b.value), 0);
  if (!total) return [];
  const pcts = percentages(items.map((i) => i.value));
  const live = items.filter((i) => i.value > 0).length;
  const g = live > 1 ? gap : 0;
  const out: Arc[] = [];
  let a = 0;
  items.forEach((it, idx) => {
    if (it.value <= 0) return;
    const span = (it.value / total) * Math.PI * 2;
    const start = a + g / 2;
    const end = a + span - g / 2;
    out.push({ key: it.key, value: it.value, start, end: Math.max(start + 0.001, end), pct: pcts[idx]! });
    a += span;
  });
  return out;
}

/** SVG path of a ring segment between radii r0 < r1 from angle a0 to a1 (radians, 0 = 12 o'clock, clockwise). */
export function ringPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const f = (n: number) => Math.round(n * 100) / 100;
  const full = a1 - a0 >= Math.PI * 2 - 1e-6;
  if (full) a1 = a0 + Math.PI * 2 - 1e-4;
  const pt = (r: number, a: number) => [cx + r * Math.sin(a), cy - r * Math.cos(a)] as const;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = pt(r1, a0);
  const [x1, y1] = pt(r1, a1);
  const [x2, y2] = pt(r0, a1);
  const [x3, y3] = pt(r0, a0);
  return `M${f(x0)},${f(y0)}A${r1},${r1} 0 ${large} 1 ${f(x1)},${f(y1)}L${f(x2)},${f(y2)}A${r0},${r0} 0 ${large} 0 ${f(x3)},${f(y3)}Z`;
}

// ── Subscription health ──

export const HEALTH_SEGMENTS = [
  { key: 'active', label: 'Active', status: 'ACTIVE', color: 'var(--pd-success)' },
  { key: 'trial', label: 'Trial', status: 'TRIAL', color: 'var(--pd-blue)' },
  { key: 'endingSoon', label: 'Ending soon', status: 'EXPIRING', color: 'var(--pd-warning)' },
  { key: 'grace', label: 'Grace period', status: 'GRACE', color: 'var(--pd-orange)' },
  { key: 'expired', label: 'Expired', status: 'EXPIRED', color: 'var(--pd-danger)' },
  { key: 'suspended', label: 'Suspended', status: 'SUSPENDED', color: 'var(--pd-slate)' },
] as const;
export type HealthSegmentKey = (typeof HEALTH_SEGMENTS)[number]['key'];

/**
 * A one-line reading of the subscription counts: share in good standing (active + trial) and how many need
 * attention (ending soon, grace, expired, suspended). Computed only from the counts given.
 */
export function subscriptionSummary(s: Pick<SubscriptionInsights, HealthSegmentKey | 'total'>): { goodPct: number; attention: number; total: number; tone: 'good' | 'watch' | 'risk' | 'none' } {
  const total = s.total || HEALTH_SEGMENTS.reduce((n, g) => n + (s[g.key] ?? 0), 0);
  if (!total) return { goodPct: 0, attention: 0, total: 0, tone: 'none' };
  const good = (s.active ?? 0) + (s.trial ?? 0);
  const attention = (s.endingSoon ?? 0) + (s.grace ?? 0) + (s.expired ?? 0) + (s.suspended ?? 0);
  const goodPct = Math.round((good / total) * 100);
  const risk = (s.grace ?? 0) + (s.expired ?? 0) + (s.suspended ?? 0);
  return { goodPct, attention, total, tone: risk / total > 0.2 ? 'risk' : attention > 0 ? 'watch' : 'good' };
}

// ── Payments ──

export const PAYMENT_STATUSES: Array<{ key: PaymentStatusKey; label: string; color: string }> = [
  { key: 'successful', label: 'Successful', color: 'var(--pd-success)' },
  { key: 'pending', label: 'Pending', color: 'var(--pd-warning)' },
  { key: 'failed', label: 'Failed', color: 'var(--pd-danger)' },
  { key: 'refunded', label: 'Refunded', color: 'var(--pd-slate)' },
];

/** The status distribution whatever its key in the answer, every status present (zero when missing). */
export function paymentDistribution(p: Pick<PaymentsInsights, 'status' | 'distribution'> & Record<string, unknown>): Record<PaymentStatusKey, { count: number; paise: number }> {
  const src = (p.status ?? p.distribution ?? (p as Record<string, unknown>).statuses ?? {}) as PaymentsInsights['status'] & object;
  const out = {} as Record<PaymentStatusKey, { count: number; paise: number }>;
  for (const s of PAYMENT_STATUSES) {
    const v = src?.[s.key];
    out[s.key] = { count: v?.count ?? 0, paise: v?.paise ?? v?.amountPaise ?? 0 };
  }
  return out;
}

/** A payment or invoice status from the API → one of the five tones the overview uses. */
export function paymentTone(status: string | null | undefined): 'successful' | 'pending' | 'failed' | 'overdue' | 'refunded' | 'neutral' {
  const s = (status ?? '').toLowerCase();
  if (/^(verified|succeeded|success|successful|paid|captured|completed|ok|current|paid_up)$/.test(s)) return 'successful';
  if (/(refund|reversed)/.test(s)) return 'refunded';
  if (/(overdue|past_due|read_only)/.test(s)) return 'overdue';
  if (/(fail|reject|declin|bounced|error|cancel)/.test(s)) return 'failed';
  if (/(pending|due|created|authori|processing|unverified|submitted|issued|open)/.test(s)) return 'pending';
  return 'neutral';
}

export const humanise = (s: string | null | undefined) => (s ? s.replace(/[_-]+/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : '—');

export const paymentCompany = (p: PaymentRecent): { id: string | null; name: string } => {
  if (p.company && typeof p.company === 'object') return { id: p.company.id ?? p.companyId ?? p.orgId ?? null, name: p.company.name ?? p.companyName ?? '—' };
  return { id: p.companyId ?? p.orgId ?? null, name: (typeof p.company === 'string' ? p.company : p.companyName) ?? '—' };
};

export const forecastPaise = (f: PaymentsInsights['forecast'][number]) => f.scheduledPaise ?? f.paise ?? f.amountPaise ?? 0;

// ── Renewals ──

export type RenewalFilter = 'all' | 'week' | 'month' | 'attention';
export const RENEWAL_FILTERS: Array<{ value: RenewalFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'week', label: '≤ 7 days' },
  { value: 'month', label: '≤ 30 days' },
  { value: 'attention', label: 'Grace · expired · suspended' },
];

/** How urgent a renewal is: past its date / suspended → critical, ≤7 days → soon, ≤30 → upcoming, else later. */
export function renewalUrgency(r: Pick<RenewalRow, 'status' | 'daysLeft'>): 'critical' | 'soon' | 'upcoming' | 'later' {
  const s = (r.status ?? '').toUpperCase();
  if (/GRACE|EXPIRED|SUSPENDED|PAST_DUE/.test(s) || (r.daysLeft !== null && r.daysLeft < 0)) return 'critical';
  if (r.daysLeft !== null && r.daysLeft <= 7) return 'soon';
  if (r.daysLeft !== null && r.daysLeft <= 30) return 'upcoming';
  return 'later';
}

export function filterRenewals<T extends Pick<RenewalRow, 'status' | 'daysLeft'>>(list: T[], f: RenewalFilter): T[] {
  const u = (r: T) => renewalUrgency(r);
  const keep = f === 'all' ? () => true : f === 'attention' ? (r: T) => u(r) === 'critical' : f === 'week' ? (r: T) => r.daysLeft !== null && r.daysLeft >= 0 && r.daysLeft <= 7 : (r: T) => r.daysLeft !== null && r.daysLeft >= 0 && r.daysLeft <= 30;
  return list.filter(keep).sort((a, b) => (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
}

/** "Today", "Tomorrow", "in 12 days", "3 days ago", or "—". */
export function daysText(d: number | null | undefined): string {
  if (d === null || d === undefined) return '—';
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  if (d === -1) return 'Yesterday';
  return d > 0 ? `in ${d} days` : `${-d} days ago`;
}

export const editionName = (e: RenewalRow['edition']) => (e && typeof e === 'object' ? e.name : e ?? '—');

// ── Editions ──

/** Editions sorted by count (then name), each with its whole-number share that adds up to 100. */
export function editionShares(list: Array<{ code: string; name: string; count: number }>): Array<{ code: string; name: string; count: number; pct: number; ratio: number }> {
  const sorted = [...list].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const pcts = percentages(sorted.map((e) => e.count));
  const max = Math.max(0, ...sorted.map((e) => e.count));
  return sorted.map((e, i) => ({ ...e, pct: pcts[i]!, ratio: max ? e.count / max : 0 }));
}

// ── Widgets and preferences ──

export const WIDGETS = ['kpis', 'revenue', 'subscriptions', 'growth', 'finance', 'health', 'activity', 'renewals', 'editions'] as const;
export type WidgetId = (typeof WIDGETS)[number];
export const WIDGET_LABEL: Record<WidgetId, string> = {
  kpis: 'Executive overview',
  revenue: 'Revenue',
  subscriptions: 'Subscription health',
  growth: 'Growth',
  finance: 'Financial command centre',
  health: 'Platform health',
  activity: 'Activity',
  renewals: 'Upcoming renewals',
  editions: 'Editions',
};
export const DEFAULT_PREFS: DashboardPrefs = { order: [...WIDGETS], hidden: [] };

/**
 * Saved preferences made safe to render: unknown ids dropped, duplicates removed, any widget missing from the
 * saved order (added since) put back at its default position, hidden limited to known ids.
 */
export function normalisePrefs(p: Partial<DashboardPrefs> | null | undefined): { order: WidgetId[]; hidden: WidgetId[] } {
  const known = new Set<string>(WIDGETS);
  const seen = new Set<string>();
  const order: WidgetId[] = [];
  for (const id of Array.isArray(p?.order) ? p!.order : []) if (known.has(id) && !seen.has(id)) (seen.add(id), order.push(id as WidgetId));
  WIDGETS.forEach((id, i) => {
    if (seen.has(id)) return;
    // Insert after the nearest earlier default neighbour that is present.
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = order.indexOf(WIDGETS[j]!);
      if (k >= 0) {
        at = k + 1;
        break;
      }
    }
    order.splice(at, 0, id);
    seen.add(id);
  });
  const hidden = [...new Set((Array.isArray(p?.hidden) ? p!.hidden : []).filter((id) => known.has(id)))] as WidgetId[];
  return { order, hidden };
}

/** Moves a widget one place up (-1) or down (+1); out of bounds leaves the order unchanged. */
export function moveWidget<T>(order: T[], id: T, dir: -1 | 1): T[] {
  const i = order.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= order.length) return order;
  const next = [...order];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/** Moves `id` to where `target` is (drag and drop). */
export function moveWidgetTo<T>(order: T[], id: T, target: T): T[] {
  const i = order.indexOf(id);
  const j = order.indexOf(target);
  if (i < 0 || j < 0 || i === j) return order;
  const next = [...order];
  next.splice(i, 1);
  next.splice(j, 0, id);
  return next;
}

export const samePrefs = (a: DashboardPrefs, b: DashboardPrefs) => a.order.join() === b.order.join() && [...a.hidden].sort().join() === [...b.hidden].sort().join();

// ── Activity ──

/** The activity kind → an icon family the timeline draws. */
export function activityFamily(kind: string): 'company' | 'subscription' | 'payment' | 'suspend' | 'expire' | 'invoice' | 'admin' | 'user' | 'other' {
  const k = kind.toLowerCase();
  if (/suspend/.test(k)) return 'suspend';
  if (/expir/.test(k)) return 'expire';
  if (/payment|refund|receipt/.test(k)) return 'payment';
  if (/invoice|credit/.test(k)) return 'invoice';
  if (/subscription|renew|plan|trial|extend|activat/.test(k)) return 'subscription';
  if (/signup|sign_up|company|org/.test(k)) return 'company';
  if (/admin|setting|edition|platform|auth|login/.test(k)) return 'admin';
  if (/user|employee|owner|invite/.test(k)) return 'user';
  return 'other';
}

/** Merges pages of activity newest first without duplicates (a poll may overlap a loaded page). */
export function mergeActivity(pages: ActivityItem[][]): ActivityItem[] {
  const seen = new Set<string>();
  const out: ActivityItem[] = [];
  for (const it of pages.flat()) {
    if (seen.has(it.id)) continue;
    seen.add(it.id);
    out.push(it);
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

// ── Health ──

/** A tri-state for one health check: true → ok, false → failing, null/undefined → unknown (never assumed ok). */
export const checkState = (v: boolean | null | undefined): 'ok' | 'fail' | 'unknown' => (v === true ? 'ok' : v === false ? 'fail' : 'unknown');

export function jobState(j: { lastStatus: string | null; overdue: boolean | null; lastRunAt: string | null }): 'ok' | 'fail' | 'warn' | 'unknown' {
  if (j.lastStatus && !/^(ok|succeeded|success|done|completed)$/i.test(j.lastStatus)) return 'fail';
  if (j.overdue === true) return 'warn';
  if (j.lastStatus && j.overdue === false) return 'ok';
  if (j.lastStatus && j.lastRunAt) return 'ok';
  return 'unknown';
}
