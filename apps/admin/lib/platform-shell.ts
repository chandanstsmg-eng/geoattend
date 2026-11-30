/**
 * Pure helpers for the platform console shell (components/platform-shell): the global date range, the greeting,
 * relative times and notification grouping. No browser or React code, so they are tested directly.
 */

export const RANGES = ['7d', '30d', '90d', '6m', '12m', 'custom'] as const;
export type PlatformRangeKey = (typeof RANGES)[number];
export const PRESET_RANGES = RANGES.filter((r): r is Exclude<PlatformRangeKey, 'custom'> => r !== 'custom');
export const RANGE_LABEL: Record<PlatformRangeKey, string> = {
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days',
  '6m': '6 months',
  '12m': '12 months',
  custom: 'Custom',
};
export const DEFAULT_RANGE: PlatformRangeKey = '30d';
/** The API refuses a custom range longer than this. */
export const MAX_RANGE_DAYS = 3 * 366;

export interface PlatformRangeValue {
  range: PlatformRangeKey;
  /** YYYY-MM-DD, only with range 'custom'. */
  from?: string;
  to?: string;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** A real calendar day written YYYY-MM-DD (2026-02-30 is not). */
export function isIsoDay(v: unknown): v is string {
  if (typeof v !== 'string' || !ISO_DAY.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v;
}

/** Why a custom range is refused, or null when it is fine. */
export function customRangeError(from: string | undefined, to: string | undefined): string | null {
  if (!from || !to) return 'Choose both a start and an end date.';
  if (!isIsoDay(from) || !isIsoDay(to)) return 'Use real dates.';
  if (from > to) return 'The start date is after the end date.';
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
  if (days > MAX_RANGE_DAYS) return 'A range can be at most 3 years.';
  return null;
}

/** Reads a range from anything shaped like { range, from, to } (URL parameters, stored JSON). Invalid → null. */
export function normaliseRange(input: { range?: unknown; from?: unknown; to?: unknown } | null | undefined): PlatformRangeValue | null {
  if (!input || typeof input !== 'object') return null;
  const r = input.range;
  if (r === 'custom' || (r === undefined && input.from !== undefined && input.to !== undefined)) {
    const from = typeof input.from === 'string' ? input.from : undefined;
    const to = typeof input.to === 'string' ? input.to : undefined;
    return customRangeError(from, to) ? null : { range: 'custom', from, to };
  }
  return typeof r === 'string' && (PRESET_RANGES as readonly string[]).includes(r) ? { range: r as PlatformRangeKey } : null;
}

/** A range from a URL query string (?range=90d or ?range=custom&from=…&to=…, or just from+to). */
export function rangeFromSearch(search: string): PlatformRangeValue | null {
  const p = new URLSearchParams(search);
  if (!p.has('range') && !(p.has('from') && p.has('to'))) return null;
  return normaliseRange({ range: p.get('range') ?? undefined, from: p.get('from') ?? undefined, to: p.get('to') ?? undefined });
}

/** The query string the insights API takes: "range=30d" or "from=2026-01-01&to=2026-03-31". */
export function rangeQuery(v: PlatformRangeValue): string {
  if (v.range === 'custom' && v.from && v.to) return `from=${v.from}&to=${v.to}`;
  return `range=${v.range === 'custom' ? DEFAULT_RANGE : v.range}`;
}

/** Writes the range into an existing query string, keeping the other parameters. */
export function searchWithRange(search: string, v: PlatformRangeValue): string {
  const p = new URLSearchParams(search);
  p.delete('range');
  p.delete('from');
  p.delete('to');
  p.set('range', v.range);
  if (v.range === 'custom' && v.from && v.to) {
    p.set('from', v.from);
    p.set('to', v.to);
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDay = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
};
/** "Last 30 days", or "1 Jan 2026 – 31 Mar 2026". */
export function rangeLabel(v: PlatformRangeValue): string {
  if (v.range === 'custom' && v.from && v.to) return `${shortDay(v.from)} – ${shortDay(v.to)}`;
  return `Last ${RANGE_LABEL[v.range === 'custom' ? DEFAULT_RANGE : v.range]}`;
}

// ── Time in India ──
const IST_OFFSET_MS = 330 * 60_000;
/** The hour (0–23) in India at this instant. */
export const istHour = (at: Date) => new Date(at.getTime() + IST_OFFSET_MS).getUTCHours();
/** Today's date in India, YYYY-MM-DD. */
export const istToday = (at: Date) => new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/** By the hour in India: morning 05–11, afternoon 12–16, evening 17–21, otherwise "Working late". */
export function greeting(at: Date): string {
  const h = istHour(at);
  if (h >= 5 && h < 12) return 'Good morning';
  if (h >= 12 && h < 17) return 'Good afternoon';
  if (h >= 17 && h < 22) return 'Good evening';
  return 'Working late';
}

/** First name for the greeting ("Asha" from "Asha Rao"); empty when there is none. */
export const firstName = (fullName: string | null | undefined) => (fullName ?? '').trim().split(/\s+/)[0] ?? '';

/** Up to two initials for an avatar. */
export function initials(fullName: string | null | undefined, email?: string): string {
  const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (email ?? '?').slice(0, 1).toUpperCase();
}

/** "just now", "4 min ago", "3 h ago", "2 days ago"; older than a week → null (show the date instead). */
export function relativeTime(iso: string | null | undefined, now: Date): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const s = Math.round((now.getTime() - t) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d <= 7) return `${d} day${d === 1 ? '' : 's'} ago`;
  return null;
}

// ── Health ──
export type HealthLevel = 'ok' | 'degraded' | 'down' | 'unknown';
export interface HealthLike {
  /** The API's own overall verdict: ok | warn | fail | unknown. */
  status?: string | null;
  api?: unknown;
  database?: { ok?: boolean | null } | null;
  jobs?: Array<{ lastStatus?: string | null; overdue?: boolean | null; consecutiveFailures?: number | null }> | null;
  email?: { configured?: boolean | null; sendsMail?: boolean | null; failures24h?: number | null } | null;
  backup?: { ageHours?: number | null } | null;
}

/** The API answered its own check: { ok: true, … } (current API) or the literal 'ok' / true. */
export const apiOk = (v: unknown) => v === 'ok' || v === true || (!!v && typeof v === 'object' && (v as { ok?: unknown }).ok === true);
/** A job status that is not a problem (OK, running, succeeded …). */
export const jobStatusOk = (s: string | null | undefined) => s == null || /^(ok|running|succeeded|success|done|completed)$/i.test(s);

/**
 * One level for the header dot. Green only when the API answered, the database check itself said ok and the API's
 * overall verdict (when it sends one) is ok; a failed database check is down; warnings are degraded; anything
 * not verified is unknown.
 */
export function healthLevel(h: HealthLike | null | undefined): HealthLevel {
  if (!h) return 'unknown';
  if (!apiOk(h.api)) return 'unknown';
  if (h.database?.ok === false || h.status === 'fail') return 'down';
  if (h.database?.ok !== true) return 'unknown';
  if (h.status === 'warn') return 'degraded';
  const jobs = Array.isArray(h.jobs) ? h.jobs : [];
  const failing = jobs.some((j) => j.overdue === true || (j.consecutiveFailures ?? 0) > 0 || !jobStatusOk(j.lastStatus));
  if (failing) return 'degraded';
  if ((h.email?.failures24h ?? 0) > 0 || h.email?.configured === false) return 'degraded';
  if (h.status != null) return h.status === 'ok' ? 'ok' : 'unknown';
  return 'ok';
}
export const HEALTH_LABEL: Record<HealthLevel, string> = {
  ok: 'All systems verified',
  degraded: 'Needs attention',
  down: 'Outage detected',
  unknown: 'Status not verified',
};

// ── Notifications (GET /notifications) ──
export type NotificationSeverity = 'critical' | 'warning' | 'info';
export interface PlatformNotification {
  id: string;
  kind: string;
  title: string;
  detail: string | null;
  at: string | null;
  href: string | null;
  readAt: string | null;
  severity: NotificationSeverity;
  companyName: string | null;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
/** Only links inside the console are followed from a notification or search result. */
export const safeConsoleHref = (v: unknown) => {
  const s = str(v);
  return s && s.startsWith('/platform') && !s.startsWith('//') ? s : null;
};

const SEVERITY_BY_KIND: Array<[RegExp, NotificationSeverity]> = [
  [/fail|suspend|expired|overdue|down|error/i, 'critical'],
  [/renew|grace|ending|warn|backup|job|email/i, 'warning'],
];
function severityOf(raw: Record<string, unknown>, kind: string): NotificationSeverity {
  const s = str(raw.severity) ?? str(raw.level) ?? str(raw.tone);
  if (s === 'critical' || s === 'danger' || s === 'error') return 'critical';
  if (s === 'warning' || s === 'warn') return 'warning';
  if (s === 'info') return 'info';
  return SEVERITY_BY_KIND.find(([re]) => re.test(kind))?.[1] ?? 'info';
}

/** Reads the notifications answer into one list, newest first, and counts the unread ones. Unknown shapes → empty. */
export function normaliseNotifications(body: unknown): { items: PlatformNotification[]; unread: number } {
  const b = (body ?? {}) as Record<string, unknown>;
  const raw = Array.isArray(b.notifications) ? b.notifications : Array.isArray(b.items) ? b.items : Array.isArray(body) ? (body as unknown[]) : [];
  const items: PlatformNotification[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const id = str(o.id);
    const title = str(o.title) ?? str(o.message);
    if (!id || !title) continue;
    const kind = str(o.kind) ?? str(o.type) ?? id.split(':')[0] ?? 'notice';
    items.push({
      id,
      kind,
      title,
      detail: str(o.detail) ?? str(o.description) ?? str(o.body),
      at: str(o.at) ?? str(o.createdAt) ?? str(o.occurredAt),
      href: safeConsoleHref(o.href ?? o.link),
      readAt: str(o.readAt),
      severity: severityOf(o, kind),
      companyName: str(o.companyName),
    });
  }
  items.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const counted = items.filter((n) => !n.readAt).length;
  const unread = typeof b.unread === 'number' && Number.isFinite(b.unread) ? b.unread : counted;
  return { items, unread };
}

// ── Global search (GET /search?q=) ──
export const SEARCH_GROUPS = ['companies', 'admins', 'subscriptions', 'invoices'] as const;
export type SearchGroup = (typeof SEARCH_GROUPS)[number];
export const SEARCH_GROUP_LABEL: Record<SearchGroup, string> = {
  companies: 'Companies',
  admins: 'Company administrators',
  subscriptions: 'Subscriptions',
  invoices: 'Invoices',
};
export interface SearchHit {
  group: SearchGroup;
  id: string;
  title: string;
  subtitle: string | null;
  href: string;
}
export const SEARCH_MIN_CHARS = 2;

const STATUS_TEXT: Record<string, string> = { ACTIVE: 'Active', TRIAL: 'Trial', EXPIRING: 'Ending soon', GRACE: 'Grace period', EXPIRED: 'Expired', SUSPENDED: 'Suspended', CANCELLED: 'Cancelled' };
const statusText = (v: unknown) => {
  const s = str(v);
  return s ? STATUS_TEXT[s] ?? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ') : null;
};

/** Flattens the search answer into rows the palette can show; rows without a console link are left out. */
export function normaliseSearch(body: unknown): SearchHit[] {
  const b = (body ?? {}) as Record<string, unknown>;
  const out: SearchHit[] = [];
  for (const group of SEARCH_GROUPS) {
    const list = Array.isArray(b[group]) ? (b[group] as unknown[]) : [];
    list.forEach((r, i) => {
      if (!r || typeof r !== 'object') return;
      const o = r as Record<string, unknown>;
      const href = safeConsoleHref(o.href);
      if (!href) return;
      const title = str(o.title) ?? str(o.number) ?? str(o.name) ?? str(o.fullName) ?? str(o.companyName) ?? str(o.email);
      if (!title) return;
      const company = str(o.companyName) ?? str(o.company);
      const bits = [
        title !== str(o.email) ? str(o.email) : null,
        title !== company ? company : null,
        str(o.subtitle),
        str(o.edition) ?? str((o.edition as Record<string, unknown> | null)?.name) ?? str(o.editionName),
        statusText(o.status),
      ].filter((x): x is string => !!x);
      out.push({ group, id: `${group}:${str(o.id) ?? i}`, title, subtitle: bits.length ? [...new Set(bits)].join(' · ') : null, href });
    });
  }
  return out;
}

/** Case- and accent-insensitive match of every word of the query against a text (quick actions and sections). */
export function matchesQuery(text: string, q: string): boolean {
  const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const hay = fold(text);
  return fold(q)
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}
