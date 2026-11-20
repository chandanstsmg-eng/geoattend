/**
 * Pure helpers for the platform console: one clear status per company, filters, sorting, renewal previews,
 * second-factor input and audit-change summaries. No browser or React code here, so they are tested directly
 * (node --import tsx --test "lib/**\/*.test.ts").
 */

/** The parts of a company these helpers read (structurally compatible with Company in platform-api.ts). */
export interface CompanyLike {
  name: string;
  status: 'ACTIVE' | 'SUSPENDED';
  subscription: { status: 'TRIAL' | 'ACTIVE' | 'CANCELLED'; endsOn: string | null; state: 'ACTIVE' | 'TRIAL' | 'EXPIRING' | 'GRACE' | 'EXPIRED'; daysLeft: number | null; readOnly: boolean };
}

/**
 * The single status the console shows for a company, most serious first: suspended (nobody can sign in),
 * expired (administrators read-only), grace period, ending soon, trial, active.
 */
export type ConsoleStatus = 'SUSPENDED' | 'EXPIRED' | 'GRACE' | 'EXPIRING' | 'TRIAL' | 'ACTIVE';
export const CONSOLE_STATUSES: ConsoleStatus[] = ['ACTIVE', 'TRIAL', 'EXPIRING', 'GRACE', 'EXPIRED', 'SUSPENDED'];
export const CONSOLE_STATUS: Record<ConsoleStatus, { label: string; tone: 'green' | 'blue' | 'amber' | 'orange' | 'red' | 'gray'; hint: string }> = {
  ACTIVE: { label: 'Active', tone: 'green', hint: 'Paid subscription, full access' },
  TRIAL: { label: 'Trial', tone: 'blue', hint: 'Trial subscription, full access' },
  EXPIRING: { label: 'Ending soon', tone: 'amber', hint: 'Renewal date is close' },
  GRACE: { label: 'Grace period', tone: 'orange', hint: 'Past the renewal date, still full access' },
  EXPIRED: { label: 'Expired (read-only)', tone: 'red', hint: 'Administrators can view and export only' },
  SUSPENDED: { label: 'Suspended', tone: 'gray', hint: 'Nobody in the company can sign in' },
};

export function consoleStatus(c: CompanyLike): ConsoleStatus {
  if (c.status === 'SUSPENDED') return 'SUSPENDED';
  if (c.subscription.readOnly || c.subscription.state === 'EXPIRED') return 'EXPIRED';
  if (c.subscription.state === 'GRACE') return 'GRACE';
  if (c.subscription.state === 'EXPIRING') return 'EXPIRING';
  if (c.subscription.state === 'TRIAL' || c.subscription.status === 'TRIAL') return 'TRIAL';
  return 'ACTIVE';
}

/** How many companies are in each console status (every status present, zero when none). */
export function countByStatus(list: CompanyLike[]): Record<ConsoleStatus, number> {
  const out = Object.fromEntries(CONSOLE_STATUSES.map((s) => [s, 0])) as Record<ConsoleStatus, number>;
  for (const c of list) out[consoleStatus(c)]++;
  return out;
}

/**
 * The list filter as API query parameters. Suspended is the company status; the others are subscription
 * states of companies that are not suspended.
 */
export function statusFilterQuery(v: ConsoleStatus | ''): { status?: 'ACTIVE' | 'SUSPENDED'; subscription?: 'ACTIVE' | 'TRIAL' | 'EXPIRING' | 'GRACE' | 'EXPIRED' } {
  if (!v) return {};
  if (v === 'SUSPENDED') return { status: 'SUSPENDED' };
  return { status: 'ACTIVE', subscription: v };
}

/** Companies (not suspended) whose subscription ends within `days` days from today (0 = ends today), soonest first. */
export function endingWithin<T extends CompanyLike>(list: T[], days: number): T[] {
  return list
    .filter((c) => c.status === 'ACTIVE' && c.subscription.endsOn && c.subscription.daysLeft !== null && c.subscription.daysLeft >= 0 && c.subscription.daysLeft <= days)
    .sort((a, b) => (a.subscription.daysLeft ?? 0) - (b.subscription.daysLeft ?? 0) || a.name.localeCompare(b.name));
}

export type CompanySortKey = 'name' | 'endsOn';
/** Sorts by name, or by renewal date (no end date always last, whichever the direction); ties by name. */
export function sortCompanies<T extends CompanyLike>(list: T[], sort: { key: CompanySortKey; dir: 'asc' | 'desc' }): T[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  const byName = (a: T, b: T) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  return [...list].sort((a, b) => {
    if (sort.key === 'name') return sign * byName(a, b);
    const x = a.subscription.endsOn;
    const y = b.subscription.endsOn;
    if (x === y) return byName(a, b);
    if (!x) return 1;
    if (!y) return -1;
    return sign * (x < y ? -1 : 1) || byName(a, b);
  });
}

const DAY = 86_400_000;
const isoPlusDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/**
 * The renewal date a renewal would give, as the API computes it: from the current renewal date if it is today
 * or later, otherwise from yesterday (so "365 days" from an ended subscription covers today plus 364 days).
 * Returns null when it cannot be worked out (no end date and no explicit date).
 */
export function renewPreview(endsOn: string | null, today: string, opts: { days?: number; until?: string }): string | null {
  if (opts.until) return opts.until;
  if (!endsOn || !opts.days || opts.days < 1) return null;
  const from = endsOn >= today ? endsOn : isoPlusDays(today, -1);
  return isoPlusDays(from, opts.days);
}

/**
 * What was typed in the second sign-in step: six digits (spaces allowed) is an authenticator code,
 * anything else with 10 to 20 characters is taken as a recovery code.
 */
export function secondFactorInput(raw: string, mode: 'code' | 'recovery'): { code: string } | { recoveryCode: string } | null {
  const v = raw.trim();
  if (mode === 'code') {
    const digits = v.replace(/\s+/g, '');
    return /^\d{6}$/.test(digits) ? { code: digits } : null;
  }
  return v.length >= 10 && v.length <= 20 ? { recoveryCode: v } : null;
}

/** The recovery codes as a text file to keep somewhere safe. */
export function recoveryCodesText(email: string, codes: string[], createdAt = new Date()): string {
  return [
    'GeoAttend platform: recovery codes',
    `Account: ${email}`,
    `Created: ${createdAt.toISOString().slice(0, 10)}`,
    '',
    'Each code works once, in place of the authenticator code, if you lose your phone.',
    'Creating new codes makes these stop working.',
    '',
    ...codes,
    '',
  ].join('\n');
}

/** The QR code the API returns (its own SVG markup) as an image source, so it is shown and never run as markup. */
export const svgDataUri = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

const LABELS: Record<string, string> = {
  edition: 'Edition',
  editionCode: 'Edition',
  'limits.employees': 'Employee limit',
  employeeLimit: 'Employee limit',
  'limits.supervisors': 'Supervisor limit',
  supervisorLimit: 'Supervisor limit',
  'subscription.endsOn': 'Renewal date',
  endsOn: 'Renewal date',
  'subscription.startsOn': 'Start date',
  startsOn: 'Start date',
  'subscription.status': 'Subscription',
  subscriptionStatus: 'Subscription',
  status: 'Status',
  name: 'Name',
  phone: 'Phone',
};
const IGNORED = new Set(['subscription.state', 'subscription.daysLeft', 'subscription.readOnly']);

function flatten(v: unknown, prefix = '', out: Record<string, unknown> = {}, depth = 0) {
  if (v && typeof v === 'object' && !Array.isArray(v) && depth < 2) {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) flatten(x, prefix ? `${prefix}.${k}` : k, out, depth + 1);
  } else if (prefix) out[prefix] = v;
  return out;
}
const show = (v: unknown) => (v === null || v === undefined || v === '' ? 'none' : typeof v === 'boolean' ? (v ? 'on' : 'off') : typeof v === 'object' ? JSON.stringify(v) : String(v));

/**
 * Short "what changed" lines from an audit entry's before and after values, for the fields that matter here.
 * Keys may be named either way the API records them (limits.employees or employeeLimit); a pair is matched
 * by its label, so "Employee limit 25 → 50" comes out once.
 */
export function changeSummary(before: unknown, after: unknown, max = 6): string[] {
  const b = flatten(before);
  const a = flatten(after);
  const byLabel = (o: Record<string, unknown>) => {
    const m = new Map<string, unknown>();
    for (const [k, v] of Object.entries(o)) {
      if (IGNORED.has(k)) continue;
      const label = LABELS[k] ?? (k.startsWith('features.') ? `Module ${k.slice(9)}` : null);
      if (label && !m.has(label)) m.set(label, v);
    }
    return m;
  };
  const mb = byLabel(b);
  const ma = byLabel(a);
  const lines: string[] = [];
  for (const [label, next] of ma) {
    if (!mb.has(label)) continue;
    const prev = mb.get(label);
    if (JSON.stringify(prev) !== JSON.stringify(next)) lines.push(`${label}: ${show(prev)} → ${show(next)}`);
  }
  if (!lines.length && !Object.keys(b).length) for (const [label, next] of ma) if (label === 'Renewal date' || label === 'Status') lines.push(`${label}: ${show(next)}`);
  return lines.slice(0, max);
}

/**
 * Platform-specific wording for refusals whose API text is technical or missing. Everything else keeps the
 * API's own message (lib/api.ts failureMessage), which already says what is wrong.
 */
export function platformRefusal(status: number, code: string | undefined, message: string): string {
  if (code === 'CSRF_FAILED') return 'Your session needs refreshing. Reload the page and try again.';
  if (code === 'TWO_FACTOR_SETUP_REQUIRED') return 'Set up two-step sign-in (Account) before using the console.';
  if (status === 403 && /^Request failed/.test(message)) return 'You are not allowed to do this.';
  if (status === 409 && /^Request failed/.test(message)) return 'Someone changed this at the same time. Reload the page and try again.';
  return message;
}
