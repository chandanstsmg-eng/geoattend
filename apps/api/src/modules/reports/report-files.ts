/**
 * Excel and PDF versions of the report exports. Every export route takes `format=csv|xlsx|pdf` (default csv,
 * which keeps the CSV exactly as it was); for xlsx and pdf the route hands its headers and rows here, already
 * built for the CSV, so the three formats always hold the same rows. Column types come from lib/export.ts
 * (numbers stay numbers, IDs and codes stay text); `types` overrides them by header.
 *
 * The audit entry is the CSV's: action `report.export`, resourceType `<report>_<format>` (e.g. hours_xlsx),
 * with the filters, the format and the row count — written once the rows are known, before the file completes.
 */
import type { Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { DateTime } from 'luxon';
import { config } from '../../config.js';
import { z } from 'zod';
import { one } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import type { AuthUser } from '../../lib/auth.js';
import { orgTimezone } from '../../lib/dates.js';
import { employmentTypeLabel } from '../../lib/employment.js';
import { sendReport, type Column, type ColumnType, type Section } from '../../lib/export.js';

/** `format` of every export route. */
/**
 * Per signed-in user, for every report and export: each one reads the company's attendance (and PDF/Excel
 * files are built in memory), so one account, or a script holding its session, refreshing them in a loop
 * must not load the server for everyone. Generous for a person clicking, low for a loop.
 */
export const exportLimiter = rateLimit({
  windowMs: 60_000,
  limit: () => (config.isTest ? 100_000 : 60),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => `export|${(req as any).user?.id ?? ''}`,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many reports requested. Try again in a minute.' } },
});

export const exportFormat = z.enum(['csv', 'xlsx', 'pdf']).default('csv');
/** `format` of a route that answers JSON unless a file is asked for. */
export const jsonOrFile = z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json');

export type FileFormat = 'xlsx' | 'pdf';

export interface Ctx {
  user: AuthUser;
  req: Request;
  res: Response;
}

export const companyName = async (orgId: string) => ((await one('SELECT name FROM organizations WHERE id = $1', [orgId]))?.name as string | undefined) ?? null;

const day = (iso: string) => DateTime.fromISO(iso).toFormat('d LLL yyyy');

/** Human lines describing the filters of a report ("Period: …", "Workplace: …"), names looked up in the caller's company. */
export async function filterLines(orgId: string, query: Record<string, unknown>): Promise<string[]> {
  const lines: string[] = [];
  if (typeof query.from === 'string' && typeof query.to === 'string') lines.push(`Period: ${day(query.from)} – ${day(query.to)}`);
  if (typeof query.month === 'string') lines.push(`Month: ${DateTime.fromISO(`${query.month}-01`).toFormat('LLLL yyyy')}`);
  if (typeof query.date === 'string') lines.push(`Date: ${day(query.date)}`);
  const ids = [query.workplaceId, query.supervisorId, query.employeeId].map((v) => (typeof v === 'string' ? v : null));
  if (ids.some(Boolean)) {
    const n = await one(
      `SELECT (SELECT name FROM workplaces WHERE id = $1 AND org_id = $4) AS workplace,
              (SELECT full_name FROM users WHERE id = $2 AND org_id = $4) AS supervisor,
              (SELECT u.full_name || COALESCE(' (' || ep.employee_code || ')', '') FROM users u LEFT JOIN employee_profiles ep ON ep.user_id = u.id WHERE u.id = $3 AND u.org_id = $4) AS employee`,
      [...ids, orgId],
    );
    if (ids[0]) lines.push(`Workplace: ${n?.workplace ?? 'unknown'}`);
    if (ids[1]) lines.push(`Supervisor's team: ${n?.supervisor ?? 'unknown'}`);
    if (ids[2]) lines.push(`Employee: ${n?.employee ?? 'unknown'}`);
  }
  if (!ids[0]) lines.push('Workplace: all');
  if (query.employmentType === 'IN_HOUSE' || query.employmentType === 'CONTRACT') lines.push(`Employment type: ${employmentTypeLabel(query.employmentType)}`);
  if (typeof query.agency === 'string' && query.agency.trim()) lines.push(`Agency: ${query.agency.trim()}`);
  if (query.includeSimulated === 'true') lines.push('Includes simulated (demo) data');
  return lines;
}

/** Totals row summing the named columns (or every numeric column when `sum` is true). */
function sumRow(headers: string[], rows: unknown[][], sum: true | string[]) {
  const pick = sum === true ? null : new Set(sum);
  return headers.map((h, i) => {
    if (i === 0) return 'Total';
    if (pick && !pick.has(h)) return '';
    if (!pick && /\b(id|code|date|month)\b/i.test(h)) return '';
    let n = 0;
    for (const r of rows) {
      const v = r[i];
      if (v === '' || v === null || v === undefined) continue;
      const x = Number(v);
      if (!Number.isFinite(x)) return '';
      n += x;
    }
    return Math.round(n * 100) / 100;
  });
}

function withoutColumns(s: FileSpec, omit: string[]): FileSpec {
  const keep = s.headers.map((h, i) => (omit.includes(h) ? -1 : i)).filter((i) => i >= 0);
  const pick = (r: unknown[]) => keep.map((i) => r[i]);
  return { ...s, headers: keep.map((i) => s.headers[i]!), rows: s.rows?.map(pick), pieces: s.pieces?.map((p) => async () => (await p()).map(pick)) };
}

export interface FileSpec {
  /** Audit name of the report: the entry's resourceType is `<base>_<format>`. */
  base: string;
  format: FileFormat;
  /** Filters as received: recorded in the audit entry and summarised on the file. */
  query: Record<string, unknown>;
  filename: string;
  title: string;
  headers: string[];
  rows?: unknown[][];
  pieces?: Array<() => Promise<unknown[][]>>;
  /** Column types by header, where the automatic choice is not right (money, percentages). */
  types?: Record<string, ColumnType>;
  /** A totals row: `true` sums every numeric column, or name the headers to sum. Only for rows in memory. */
  sum?: true | string[];
  extraLines?: string[];
  /** More tables after the main one (the dashboard). */
  more?: Section[];
  /**
   * Columns left out of the PDF only (Excel keeps every column): the UTC copies of times also shown in local time, so a
   * 25-column export stays readable on A4.
   */
  pdfOmit?: string[];
}

/** Sends a report as Excel or PDF with its audit entry. */
export async function sendReportFile({ user, req, res }: Ctx, spec: FileSpec) {
  const s = spec.format === 'pdf' && spec.pdfOmit?.length ? withoutColumns(spec, spec.pdfOmit) : spec;
  const columns: Column[] = s.headers.map((header) => ({ header, type: s.types?.[header] ?? 'auto' }));
  const [company, lines, timezone] = await Promise.all([companyName(user.orgId), filterLines(user.orgId, s.query), orgTimezone(user.orgId).catch(() => undefined)]);
  return sendReport(res, {
    format: s.format,
    filename: s.filename,
    title: s.title,
    company,
    timezone,
    lines: [...lines, ...(s.extraLines ?? [])],
    sections: [{ title: s.title, columns, rows: s.rows, pieces: s.pieces, totals: s.sum && s.rows ? sumRow(s.headers, s.rows, s.sum) : undefined }, ...(s.more ?? [])],
    record: (rows) => audit({ actor: user, action: 'report.export', resourceType: `${s.base}_${s.format}`, after: { ...s.query, format: s.format, rows }, req }),
  });
}
