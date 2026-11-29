/**
 * A few seconds of memory for an expensive read that many people ask for at once (the dashboard overview, which every
 * open overview page refreshes every minute): identical requests that arrive while one is being computed share its
 * answer, and the answer is reused for `ttlMs` (docs/audit/PERFORMANCE_TEST_REPORT.md P1).
 *
 * The caller builds the key, and it must hold everything the answer depends on: the company first, the caller's reach
 * (sites, supervisor scope) and every filter. Answers are never shared between keys, so never between companies.
 * Failures are not kept. Per process; bounded to `max` keys (the oldest go first).
 */
export class ShortCache<T> {
  private readonly entries = new Map<string, { at: number; value: Promise<T> }>();
  hits = 0;
  misses = 0;

  constructor(
    readonly ttlMs: number,
    readonly max = 500,
  ) {}

  get(key: string, compute: () => Promise<T>, ttlMs = this.ttlMs): Promise<T> {
    const now = Date.now();
    const e = this.entries.get(key);
    if (e && now - e.at < ttlMs) {
      this.hits++;
      return e.value;
    }
    this.misses++;
    const value = compute();
    this.entries.delete(key);
    this.entries.set(key, { at: now, value });
    value.catch(() => {
      if (this.entries.get(key)?.value === value) this.entries.delete(key);
    });
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
    return value;
  }

  clear() {
    this.entries.clear();
  }
}
