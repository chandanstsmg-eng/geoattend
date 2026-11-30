'use client';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { errorMessage } from '@/lib/platform-api';
import { fmtDateTime } from '@/lib/format';
import { apiOk, healthLevel, HEALTH_LABEL, jobStatusOk, relativeTime, type HealthLevel } from '@/lib/platform-shell';
import { cx } from '@/components/ui';
import { Popover } from './popover';
import { notYet, usePlatformHealth, type PlatformHealth } from './data';

const DOT: Record<HealthLevel, string> = {
  ok: 'bg-ps-success text-ps-success',
  degraded: 'bg-ps-warning text-ps-warning',
  down: 'bg-ps-danger text-ps-danger',
  unknown: 'bg-gray-400 text-gray-400',
};

export function HealthDot({ level, pulse }: { level: HealthLevel; pulse?: boolean }) {
  return <span aria-hidden className={cx('inline-block h-2 w-2 shrink-0 rounded-full', DOT[level], pulse && level !== 'unknown' && level !== 'ok' && 'ps-pulse')} />;
}

function Row({ name, level, value }: { name: string; level: HealthLevel; value: string }) {
  return (
    <li className="flex items-center gap-3 px-4 py-2">
      <HealthDot level={level} />
      <span className="flex-1 text-ps-text">{name}</span>
      <span className="text-right text-xs text-ps-muted">{value}</span>
    </li>
  );
}

const yes = (v: boolean | null | undefined): HealthLevel => (v === true ? 'ok' : v === false ? 'down' : 'unknown');

function Details({ h, now }: { h: PlatformHealth; now: Date }) {
  const jobs = h.jobs ?? [];
  const badJobs = jobs.filter((j) => j.overdue || (j.consecutiveFailures ?? 0) > 0 || !jobStatusOk(j.lastStatus));
  const email = h.email;
  const emailLevel: HealthLevel = !email || email.configured == null ? 'unknown' : !email.configured || email.sendsMail === false || (email.failures24h ?? 0) > 0 ? 'degraded' : 'ok';
  const backupLevel: HealthLevel = !h.backup || h.backup.ageHours == null ? 'unknown' : h.backup.maxAgeHours != null && h.backup.ageHours > h.backup.maxAgeHours ? 'degraded' : 'ok';
  return (
    <ul className="py-1">
      <Row name="API" level={apiOk(h.api) ? 'ok' : 'unknown'} value={apiOk(h.api) ? 'Answering' : 'Not verified'} />
      <Row name="Database" level={yes(h.database?.ok)} value={h.database?.ok ? (h.database.latencyMs != null ? `${Math.round(h.database.latencyMs)} ms` : 'Reachable') : h.database?.ok === false ? 'Check failed' : 'Not verified'} />
      <Row
        name="Background jobs"
        level={!h.jobs ? 'unknown' : badJobs.length ? 'degraded' : 'ok'}
        value={!h.jobs ? 'Not reported' : badJobs.length ? `${badJobs.length} need${badJobs.length === 1 ? 's' : ''} attention` : `${jobs.length} on schedule`}
      />
      <Row
        name="E-mail"
        level={emailLevel}
        value={!email || email.configured == null ? 'Not reported' : !email.configured ? 'Not set up' : email.sendsMail === false ? `${email.provider ?? 'Outbox'}: not sending` : (email.failures24h ?? 0) > 0 ? `${email.failures24h} failed (24 h)` : email.provider ?? 'Set up'}
      />
      <Row name="Backups" level={backupLevel} value={!h.backup || h.backup.ageHours == null ? 'No proven backup recorded' : `Last ${relativeTime(h.backup.lastAt, now) ?? (h.backup.lastAt ? fmtDateTime(h.backup.lastAt) : `${Math.round(h.backup.ageHours)} h ago`)}`} />
    </ul>
  );
}

/** The header's platform status: green only after the API's own checks said ok; anything unverified is grey. */
export function HealthIndicator({ now, compact }: { now: Date; compact?: boolean }) {
  const q = usePlatformHealth();
  const level: HealthLevel = q.error ? (notYet(q.error) ? 'unknown' : 'down') : healthLevel(q.data);
  const label = q.isLoading ? 'Checking…' : q.error && !notYet(q.error) ? 'Status check failed' : notYet(q.error) ? 'Status not available' : HEALTH_LABEL[level];
  return (
    <Popover
      label={`Platform status: ${label}`}
      width={320}
      triggerClassName={cx('inline-flex items-center gap-1.5 rounded-full text-xs font-medium text-ps-muted transition-colors hover:text-ps-text', compact ? 'h-8 px-2' : 'h-6 px-2 -mx-2')}
      trigger={
        <>
          <HealthDot level={q.isLoading ? 'unknown' : level} pulse />
          <span className={compact ? 'sr-only' : undefined}>{label}</span>
        </>
      }
    >
      <div className="border-b border-ps-line px-4 py-3">
        <div className="text-[13px] font-semibold text-ps-ink-800">Platform status</div>
        <div className="text-xs text-ps-muted">
          {q.data?.generatedAt ? `Checked ${relativeTime(q.data.generatedAt, now) ?? fmtDateTime(q.data.generatedAt)} · rechecks every minute` : 'From the API’s own checks, every minute'}
        </div>
      </div>
      {q.isLoading ? (
        <div className="px-4 py-6 text-center text-xs text-ps-muted" role="status">Checking…</div>
      ) : q.error ? (
        <div className="px-4 py-5 text-xs text-ps-muted">
          {notYet(q.error) ? 'This API does not report platform status yet.' : errorMessage(q.error)}
          {!notYet(q.error) && (
            <button type="button" onClick={() => q.refetch()} className="ml-1 font-medium text-ps-blue-600 hover:underline">Try again</button>
          )}
        </div>
      ) : q.data ? (
        <Details h={q.data} now={now} />
      ) : null}
      <Link href="/platform#health" className="flex items-center justify-between border-t border-ps-line px-4 py-2.5 text-xs font-medium text-ps-blue-600 hover:bg-ps-sunken">
        Health details on the overview <ArrowRight className="h-3.5 w-3.5" aria-hidden />
      </Link>
    </Popover>
  );
}
