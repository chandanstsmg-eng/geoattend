'use client';
/**
 * Platform health from GET /insights/health. Each line shows what the API actually checked or recorded; a
 * value the API sent as null (or left out) reads "Not checked" in grey. Green only when the API said ok.
 */
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { AlertTriangle, CircleCheck, CircleHelp, CircleX, Database, HardDriveDownload, Info, Mail, Server, Timer, Wallet, type LucideIcon } from 'lucide-react';
import { cx } from '@/components/ui';
import { fmtDateTime } from '@/lib/format';
import { relativeTime } from '@/lib/platform-shell';
import { checkState, fetchHealth, humanise, insightKey, jobState, noteList, plural, type HealthInsights } from '@/lib/platform-insights';
import { useNow } from '../hooks';
import { css, Notes, Panel, PanelError, Shimmer } from '../primitives';

/** What the API sends beyond the shared client type (apps/api/src/modules/platform/insights.ts health()). */
type Health = Omit<HealthInsights, 'api' | 'email'> & {
  api: HealthInsights['api'] | { ok: boolean | null; uptimeSeconds?: number | null };
  email: (NonNullable<HealthInsights['email']> & { sendsMail?: boolean | null; queued?: number | null }) | null;
  notes?: string[] | string | null;
};

function uptime(sec: number): string {
  if (sec < 120) return `${Math.round(sec)} s`;
  if (sec < 7200) return `${Math.round(sec / 60)} min`;
  if (sec < 172800) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86400)} days`;
}
const ms = (v: number) => (v < 1 ? '< 1 ms' : `${Math.round(v)} ms`);

type State = 'ok' | 'warn' | 'fail' | 'info' | 'unknown';
const STATE: Record<State, { label: string; Icon: LucideIcon; dot: string; text: string }> = {
  ok: { label: 'Operational', Icon: CircleCheck, dot: 'bg-ps-success', text: 'text-ps-success-ink' },
  warn: { label: 'Needs attention', Icon: AlertTriangle, dot: 'bg-ps-warning', text: 'text-ps-warning-ink' },
  fail: { label: 'Failing', Icon: CircleX, dot: 'bg-ps-danger', text: 'text-ps-danger-ink' },
  info: { label: 'Configured', Icon: Info, dot: 'bg-ps-blue-600', text: 'text-ps-blue-700' },
  unknown: { label: 'Not checked', Icon: CircleHelp, dot: 'bg-gray-300', text: 'text-gray-500' },
};

interface Line {
  key: string;
  name: string;
  Icon: LucideIcon;
  state: State;
  /** Overrides the state's word (e.g. "Test mode"). */
  word?: string;
  detail: React.ReactNode;
  children?: Array<{ name: string; state: State; detail: React.ReactNode }>;
}

function When({ iso, now }: { iso: string | null | undefined; now: Date }) {
  if (!iso) return <>never recorded</>;
  return (
    <time dateTime={iso} title={fmtDateTime(iso)}>
      {relativeTime(iso, now) ?? fmtDateTime(iso)}
    </time>
  );
}

function lines(h: Health, now: Date): Line[] {
  const apiObj = h.api && typeof h.api === 'object' ? h.api : null;
  const apiOk = h.api === 'ok' || h.api === true || apiObj?.ok === true;
  const apiFail = h.api === false || apiObj?.ok === false;
  const db = h.database;
  const dbState: State = checkState(db?.ok) === 'ok' ? (db?.latencyMs != null && db.latencyMs > 500 ? 'warn' : 'ok') : checkState(db?.ok) === 'fail' ? 'fail' : 'unknown';

  const jobs = h.jobs ?? null;
  const jobStates = (jobs ?? []).map((j) => {
    const s = jobState(j);
    return { j, s: (s === 'warn' ? 'warn' : s) as State };
  });
  const jobsState: State = !jobs ? 'unknown' : jobStates.some((x) => x.s === 'fail') ? 'fail' : jobStates.some((x) => x.s === 'warn') ? 'warn' : jobs.length && jobStates.every((x) => x.s === 'ok') ? 'ok' : 'unknown';
  const badJobs = jobStates.filter((x) => x.s === 'fail' || x.s === 'warn').length;

  const e = h.email;
  const emailState: State = !e || e.configured == null ? 'unknown' : e.configured === false ? 'fail' : (e.failures24h ?? 0) > 0 ? 'warn' : e.sendsMail === false ? 'info' : 'ok';

  const p = h.payments;
  const mode = (p?.mode ?? '').toLowerCase();
  const payState: State = !p || !p.gateway ? 'unknown' : mode === 'live' ? 'ok' : mode ? 'info' : 'unknown';

  const b = h.backup;
  const backupState: State = !b || b.ageHours == null ? 'unknown' : b.ageHours > 26 ? 'warn' : 'ok';

  return [
    {
      key: 'api',
      name: 'API',
      Icon: Server,
      state: apiOk ? 'ok' : apiFail ? 'fail' : 'unknown',
      detail: apiOk ? (apiObj?.uptimeSeconds != null ? `Answering · up ${uptime(apiObj.uptimeSeconds)}` : 'Answered this check') : apiFail ? 'Reported a problem' : 'No result reported',
    },
    {
      key: 'db',
      name: 'Database',
      Icon: Database,
      state: dbState,
      detail: db?.ok === true ? (db.latencyMs != null ? `Round trip ${ms(db.latencyMs)}` : 'Reachable (latency not measured)') : db?.ok === false ? 'The check query failed' : 'No result reported',
    },
    {
      key: 'jobs',
      name: 'Background jobs',
      Icon: Timer,
      state: jobsState,
      detail: !jobs ? 'Not reported' : jobs.length === 0 ? 'No job runs recorded' : badJobs ? `${plural(badJobs, 'job')} need${badJobs === 1 ? 's' : ''} attention` : `${plural(jobs.length, 'job')} on schedule`,
      children: jobStates.map(({ j, s }) => ({
        name: humanise(j.name),
        state: s,
        detail: (
          <>
            {j.lastRunAt ? (
              <>
                Last run <When iso={j.lastRunAt} now={now} />
                {j.lastStatus ? ` · ${humanise(j.lastStatus)}` : ''}
              </>
            ) : (
              'No run recorded'
            )}
            {j.overdue === true && ' · overdue'}
          </>
        ),
      })),
    },
    {
      key: 'email',
      name: 'E-mail service',
      Icon: Mail,
      state: emailState,
      word: e?.configured === false ? 'Not configured' : emailState === 'info' ? 'Not sending (outbox)' : undefined,
      detail: !e ? (
        'Not reported'
      ) : (
        <>
          {e.provider ? humanise(e.provider) : 'Provider not reported'}
          {' · last sent '}
          <When iso={e.lastSentAt} now={now} />
          {e.failures24h != null && ` · ${plural(e.failures24h, 'failure')} in 24 h`}
          {e.queued ? ` · ${plural(e.queued, 'message')} queued` : ''}
        </>
      ),
    },
    {
      key: 'payments',
      name: 'Payments gateway',
      Icon: Wallet,
      state: payState,
      word: payState === 'ok' ? 'Live' : payState === 'info' ? `${humanise(mode)} mode` : undefined,
      detail: p?.gateway ? `${humanise(p.gateway)}${p.mode ? ` · ${p.mode.toLowerCase()} keys` : ' · mode not reported'}` : 'Not reported',
    },
    {
      key: 'backup',
      name: 'Last backup',
      Icon: HardDriveDownload,
      state: backupState,
      word: backupState === 'warn' ? 'Stale' : undefined,
      detail: !b || !b.lastAt ? (
        'No backup record'
      ) : (
        <>
          <When iso={b.lastAt} now={now} />
          {b.ageHours != null && ` · ${Math.round(b.ageHours)} h old`}
        </>
      ),
    },
  ];
}

/** Jobs that need attention are always listed; the rest fold away behind a toggle (there are ~20). */
function JobList({ name, jobs }: { name: string; jobs: NonNullable<Line['children']> }) {
  const [open, setOpen] = useState(false);
  const bad = jobs.filter((j) => j.state === 'fail' || j.state === 'warn');
  const shown = open ? jobs : bad;
  const rest = jobs.length - bad.length;
  return (
    <div className="mt-2">
      {shown.length > 0 && (
        <ul className="mb-1.5 space-y-1 border-l border-ps-line pl-3" aria-label={`${name}: ${open ? 'every job' : 'jobs needing attention'}`}>
          {shown.map((c) => (
            <li key={c.name} className={cx('flex flex-wrap items-baseline gap-x-2 text-xs', css.enter)}>
              <span className={cx('inline-block h-1.5 w-1.5 shrink-0 translate-y-[-1px] rounded-full', STATE[c.state].dot)} aria-hidden />
              <span className="font-medium text-ps-text">{c.name}</span>
              <span className="sr-only">{STATE[c.state].label}:</span>
              <span className="text-ps-muted">{c.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {rest > 0 && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="text-xs font-medium text-ps-blue-600 hover:text-ps-blue-700">
          {open ? 'Hide jobs on schedule' : `Show ${plural(rest, 'job')} on schedule`}
        </button>
      )}
    </div>
  );
}

function StateMark({ state, word }: { state: State; word?: string }) {
  const s = STATE[state];
  return (
    <span className={cx('inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium', s.text)}>
      <s.Icon className="h-3.5 w-3.5" aria-hidden />
      {word ?? s.label}
    </span>
  );
}

export default function PlatformHealthWidget() {
  const now = useNow();
  const q = useQuery({ queryKey: insightKey('health'), queryFn: fetchHealth as () => Promise<Health>, staleTime: 30_000, refetchInterval: 60_000 });
  const ls = q.data ? lines(q.data, now) : [];
  const counts = { ok: 0, info: 0, attention: 0, unknown: 0 };
  for (const l of ls) {
    if (l.state === 'ok') counts.ok++;
    else if (l.state === 'info') counts.info++;
    else if (l.state === 'unknown') counts.unknown++;
    else counts.attention++;
  }
  return (
    <div className={css.root}>
      <Panel
        id="health"
        eyebrow="System"
        title="Platform health"
        description={
          q.data ? (
            <>
              Checked <When iso={q.data.generatedAt} now={now} /> · refreshes every minute
            </>
          ) : (
            'Live checks from the API'
          )
        }
      >
        {q.isPending ? (
          <div role="status" aria-label="Loading platform health" className="space-y-2">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Shimmer key={i} className="h-11 w-full" />
            ))}
          </div>
        ) : q.error ? (
          <PanelError error={q.error} onRetry={() => q.refetch()} what="Platform health" />
        ) : (
          <>
            <p className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ps-muted" aria-live="polite">
              <span>
                <b className="tabular font-semibold text-ps-text">{counts.ok}</b> operational
              </span>
              {counts.info > 0 && (
                <span>
                  <b className="tabular font-semibold text-ps-text">{counts.info}</b> informational
                </span>
              )}
              <span>
                <b className={cx('tabular font-semibold', counts.attention ? 'text-ps-danger-ink' : 'text-ps-text')}>{counts.attention}</b> need attention
              </span>
              <span>
                <b className="tabular font-semibold text-ps-text">{counts.unknown}</b> not checked
              </span>
            </p>
            <ul className="divide-y divide-ps-line">
              {ls.map((l) => (
                <li key={l.key} className="py-2.5">
                  <div className="flex items-start gap-3">
                    <span className="relative mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-ps-sunken text-ps-muted" aria-hidden>
                      <l.Icon className="h-4 w-4" />
                      <span className={cx('absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white', STATE[l.state].dot)} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                        <span className="text-sm font-medium text-ps-text">{l.name}</span>
                        <StateMark state={l.state} word={l.word} />
                      </div>
                      <p className="mt-0.5 text-xs text-ps-muted">{l.detail}</p>
                      {!!l.children?.length && <JobList name={l.name} jobs={l.children} />}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <Notes notes={noteList(q.data.notes)} />
          </>
        )}
      </Panel>
    </div>
  );
}
