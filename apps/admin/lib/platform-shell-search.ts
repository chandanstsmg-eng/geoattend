/**
 * Pure helpers for the platform header's notification centre and command palette
 * (components/platform-shell/notifications.tsx, command-palette.tsx), next to the normalisers in platform-shell.ts:
 * icon kind, day grouping, optimistic "mark read" on the cached answer, match highlighting, recent searches.
 */

// ── Notifications ──
export type NoticeKind = 'failed_payment' | 'renewal' | 'expired' | 'suspended' | 'overdue_invoice' | 'system' | 'admin' | 'other';

/** Maps the API's kind (or the id prefix, e.g. "failed_payment:…") to one of the kinds the bell draws an icon for. */
export function noticeKind(raw: string): NoticeKind {
  const k = raw.toLowerCase();
  if (/fail.*pay|pay.*fail/.test(k)) return 'failed_payment';
  if (/overdue|invoice/.test(k)) return 'overdue_invoice';
  if (/suspend/.test(k)) return 'suspended';
  if (/expir|grace|lapse/.test(k)) return 'expired';
  if (/renew|ending/.test(k)) return 'renewal';
  if (/job|email|mail|backup|system|health|database/.test(k)) return 'system';
  if (/admin|audit/.test(k)) return 'admin';
  return 'other';
}

/**
 * The cached GET /notifications answer after marking some (or all) rows read at `at` — the optimistic update
 * before the API confirms. Works on the raw body ({ notifications | items: [...] , unread? } or a bare list);
 * an `unread` total is adjusted. Anything else is returned unchanged.
 */
export function markRawRead<T>(body: T, which: { ids: string[] } | { all: true }, at: string): T {
  const ids = 'all' in which ? null : new Set(which.ids);
  const patch = (rows: unknown[]) =>
    rows.map((r) => {
      if (!r || typeof r !== 'object') return r;
      const o = r as Record<string, unknown>;
      return !o.readAt && (!ids || (typeof o.id === 'string' && ids.has(o.id))) ? { ...o, readAt: at } : o;
    });
  const unreadIn = (rows: unknown[]) => rows.filter((r) => r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string' && !(r as { readAt?: unknown }).readAt).length;
  if (Array.isArray(body)) return patch(body) as T;
  if (!body || typeof body !== 'object') return body;
  const b = body as Record<string, unknown>;
  const key = Array.isArray(b.notifications) ? 'notifications' : Array.isArray(b.items) ? 'items' : null;
  if (!key) return body;
  const before = b[key] as unknown[];
  const rows = patch(before);
  const next: Record<string, unknown> = { ...b, [key]: rows };
  // The API's total may count rows beyond the page it sent: subtract what was marked here, or 0 for "all".
  if (typeof b.unread === 'number') next.unread = ids ? Math.max(0, b.unread - (unreadIn(before) - unreadIn(rows))) : 0;
  return next as T;
}

const IST_OFFSET_MS = 330 * 60_000;
const istDay = (t: number) => new Date(t + IST_OFFSET_MS).toISOString().slice(0, 10);

/** Groups notifications by day in India: Today, Yesterday, Earlier (order kept, empty groups left out). */
export function groupNoticesByDay<T extends { at: string | null }>(items: T[], now: Date): Array<{ label: string; items: T[] }> {
  const today = istDay(now.getTime());
  const yesterday = istDay(now.getTime() - 86_400_000);
  const groups = new Map<string, T[]>();
  for (const n of items) {
    const t = n.at ? Date.parse(n.at) : NaN;
    const d = Number.isFinite(t) ? istDay(t) : null;
    const label = d === today ? 'Today' : d === yesterday ? 'Yesterday' : 'Earlier';
    const g = groups.get(label) ?? [];
    g.push(n);
    groups.set(label, g);
  }
  return ['Today', 'Yesterday', 'Earlier'].filter((l) => groups.has(l)).map((label) => ({ label, items: groups.get(label)! }));
}

// ── Search ──
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * Splits text into plain and matched parts for <mark>: each query word is matched case- and accent-insensitively,
 * overlapping matches are merged. Joining the parts gives the original text back.
 */
export function highlightParts(text: string, q: string): Array<{ text: string; match: boolean }> {
  const words = fold(q).split(/\s+/).filter(Boolean);
  // Folding can change a character's length (é → e + mark → e), so fold one character at a time and map back.
  const chars = Array.from(text);
  let folded = '';
  const startOf: number[] = [];
  chars.forEach((c, i) => {
    const f = fold(c);
    for (let k = 0; k < f.length; k++) startOf.push(i);
    folded += f;
  });
  const on = new Array<boolean>(chars.length).fill(false);
  for (const w of words) {
    for (let from = 0; ; ) {
      const at = folded.indexOf(w, from);
      if (at < 0) break;
      for (let k = at; k < at + w.length; k++) on[startOf[k]!] = true;
      from = at + 1;
    }
  }
  const parts: Array<{ text: string; match: boolean }> = [];
  chars.forEach((c, i) => {
    const last = parts[parts.length - 1];
    if (last && last.match === on[i]) last.text += c;
    else parts.push({ text: c, match: on[i]! });
  });
  return parts;
}

// ── Recent searches (per viewer, localStorage) ──
export const RECENT_MAX = 5;
const RECENT_MIN = 2;
export const recentKey = (viewerId: string | null | undefined) => `ts.platform.recentSearches.${viewerId || 'anon'}`;

/** Reads the stored list; anything that is not a list of strings → empty. */
export function parseRecent(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length >= RECENT_MIN).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** Puts a search at the front, dropping a case-insensitive duplicate, keeping at most RECENT_MAX. */
export function pushRecent(list: string[], q: string): string[] {
  const t = q.trim().replace(/\s+/g, ' ').slice(0, 100);
  if (t.length < RECENT_MIN) return list;
  return [t, ...list.filter((x) => x.toLowerCase() !== t.toLowerCase())].slice(0, RECENT_MAX);
}
