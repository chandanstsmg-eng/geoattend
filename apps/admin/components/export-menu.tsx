'use client';
/**
 * One export control for every report: CSV, Excel and PDF of the same report with the page's
 * current filters. The file is fetched with the session cookies, so the button can say it is being
 * prepared and give the API's reason when it is refused (too many rows for a PDF, module not in plan…).
 */
import { useId, useState, type ReactNode } from 'react';
import { Download, FileSpreadsheet, FileText, Loader2, Lock } from 'lucide-react';
import { ApiError, errorMessage } from '@/lib/api';
import { downloadFile, FORMAT_EXT, FORMAT_LABEL, type ExportFormat } from '@/lib/download';
import { Button, cx, Menu, Modal, type MenuItem } from './ui';
import { toast } from './toast';

export type ExportReport = {
  /** Shown above the formats when the menu offers more than one report. */
  label?: string;
  /** The same-origin URL of the file in a format (see exportUrl in lib/download). */
  url: (format: ExportFormat) => string;
  /** File name used when the server does not send one (without extension). */
  name: string;
  formats?: readonly ExportFormat[];
  disabled?: boolean;
};

const ICON: Record<ExportFormat, ReactNode> = { csv: <FileText />, xlsx: <FileSpreadsheet />, pdf: <FileText /> };
export const ALL_FORMATS: readonly ExportFormat[] = ['csv', 'xlsx', 'pdf'];

// The same look as Button / LinkButton of the same variant and size (components/ui.tsx).
const triggerCls = {
  secondary: 'border border-gray-300 bg-white font-medium text-gray-800 shadow-xs hover:border-gray-400 hover:bg-gray-50',
  primary: 'bg-accent-600 font-semibold text-white shadow-xs hover:bg-accent-700',
  ghost: 'font-medium text-gray-700 hover:bg-gray-100',
};
const sizeCls = { md: 'h-10 px-3.5 text-sm sm:h-9.5', sm: 'h-9 px-3 text-body-sm sm:h-8 sm:px-2.5' };

export type Job = { url: string; name: string; what: string; format: ExportFormat; excel?: () => void; /** A plainer reason for a refusal than the API's message (payroll reports: not approved, rate limit). */ explain?: (err: unknown) => string };

/**
 * Runs one download at a time and reports it. A PDF refused for its size opens a dialog with the
 * server's explanation and, when the report has one, an Excel download of the same data.
 */
export function useDownload() {
  const [busy, setBusy] = useState<string | null>(null);
  const [tooBig, setTooBig] = useState<{ message: string; excel?: () => void } | null>(null);
  const run = async (job: Job) => {
    if (busy) return;
    setBusy(job.what);
    try {
      const name = await downloadFile(job.url, job.name);
      toast(`Downloaded ${name}`);
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'PDF_TOO_MANY_ROWS' || err.code === 'TOO_MANY_EMPLOYEES')) setTooBig({ message: err.message, excel: err.code === 'PDF_TOO_MANY_ROWS' ? job.excel : undefined });
      // Payroll files of a month not approved yet (or reopened since the page loaded).
      else if (err instanceof ApiError && err.code === 'NOT_APPROVED') toast(`${job.what} is available after the owner approves this month.`, 'error');
      else toast(`${job.what} could not be downloaded. ${job.explain ? job.explain(err) : errorMessage(err)}`, 'error');
    } finally {
      setBusy(null);
    }
  };
  const dialog = (
    <Modal open={!!tooBig} onOpenChange={(o) => !o && setTooBig(null)} title="This file is too large" description={tooBig?.message}>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={() => setTooBig(null)}>Close</Button>
        {tooBig?.excel && (
          <Button variant="primary" onClick={() => { const x = tooBig.excel!; setTooBig(null); x(); }}>
            <FileSpreadsheet className="h-4 w-4" aria-hidden /> Download Excel instead
          </Button>
        )}
      </div>
    </Modal>
  );
  return { busy, run, dialog };
}

/**
 * The Export dropdown. With one report it lists the formats; with several, each report's formats
 * under its own heading. `heading` states what the files cover (period, filters).
 */
export function ExportMenu({ reports, heading, label = 'Export', variant = 'secondary', size = 'md', className, footer, blocked }: { reports: ExportReport[]; heading?: ReactNode; label?: string; variant?: keyof typeof triggerCls; size?: 'sm' | 'md'; className?: string; footer?: MenuItem[]; /** Why none of these files can be downloaded yet: the trigger is disabled and says so. */ blocked?: string | null }) {
  const { busy, run, dialog } = useDownload();
  const hintId = useId();
  if (blocked) {
    return (
      <span className={cx('inline-flex flex-col', className)} title={blocked}>
        <button type="button" disabled aria-describedby={hintId} className={cx('inline-flex w-full cursor-not-allowed items-center justify-center gap-1.5 whitespace-nowrap rounded-md opacity-60', sizeCls[size], triggerCls[variant])}>
          <Lock className="h-4 w-4" aria-hidden /> {label}
        </button>
        <span id={hintId} className="sr-only">{blocked}</span>
      </span>
    );
  }
  const job = (r: ExportReport, f: ExportFormat): Job => {
    const formats = r.formats ?? ALL_FORMATS;
    return {
      url: r.url(f),
      name: `${r.name}.${FORMAT_EXT[f]}`,
      what: `${r.label ?? label} (${FORMAT_LABEL[f]})`,
      format: f,
      excel: f === 'pdf' && formats.includes('xlsx') ? () => void run(job(r, 'xlsx')) : undefined,
    };
  };
  const items: MenuItem[] = [];
  if (heading) items.push({ heading });
  reports.forEach((r, i) => {
    if (reports.length > 1) {
      if (i > 0) items.push('separator');
      if (r.label) items.push({ heading: <span className="font-semibold text-gray-700">{r.label}</span> });
    }
    for (const f of r.formats ?? ALL_FORMATS) items.push({ label: FORMAT_LABEL[f], icon: ICON[f], disabled: r.disabled || !!busy, onSelect: () => void run(job(r, f)) });
  });
  if (footer?.length) items.push('separator', ...footer);
  return (
    <span className={cx('inline-flex', className)}>
      <Menu
        label={busy ? `${label}: preparing ${busy}` : `${label}: choose a format`}
        width={248}
        triggerClassName={cx('inline-flex w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-md', sizeCls[size], triggerCls[variant])}
        trigger={
          <>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />}
            {busy ? 'Preparing…' : label}
          </>
        }
        items={items}
      />
      <span className="sr-only" role="status" aria-live="polite">{busy ? `Preparing ${busy}…` : ''}</span>
      {dialog}
    </span>
  );
}
