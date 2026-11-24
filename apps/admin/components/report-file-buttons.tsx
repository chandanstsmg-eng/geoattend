'use client';
/**
 * A row of download buttons for one payroll report, one per format the API offers (PDF, Excel, CSV,
 * ZIP). Same download path as the Export menu (components/export-menu.tsx › useDownload): the file is
 * fetched with the session cookies, the pressed button says "Preparing…", and a refusal is explained
 * in plain words (month not approved, too many downloads, too many rows for a PDF).
 */
import { FileArchive, FileSpreadsheet, FileText, Loader2 } from 'lucide-react';
import { downloadProblem } from '@/lib/payroll-reports';
import { Button, cx } from './ui';
import { useDownload } from './export-menu';

export type FileKind = 'pdf' | 'xlsx' | 'csv' | 'zip';

const KIND_LABEL: Record<FileKind, string> = { pdf: 'PDF', xlsx: 'Excel', csv: 'CSV', zip: 'ZIP' };
const KIND_ICON: Record<FileKind, typeof FileText> = { pdf: FileText, xlsx: FileSpreadsheet, csv: FileText, zip: FileArchive };

export type ReportFile = {
  kind: FileKind;
  url: string;
  /** Fallback file name, with extension. */
  name: string;
  /** Visible text; defaults to the format ("PDF"). */
  label?: string;
};

/**
 * `what` names the report for screen readers and messages ("YTD pay statement, all employees, FY 2026-27").
 * A PDF refused for too many rows offers the Excel file of the same report when there is one.
 */
export function ReportFileButtons({ what, files, disabled, size = 'sm', className, primary }: { what: string; files: ReportFile[]; disabled?: boolean; size?: 'sm' | 'md'; className?: string; primary?: FileKind }) {
  const { busy, run, dialog } = useDownload();
  const excel = files.find((f) => f.kind === 'xlsx');
  const start = (f: ReportFile) => {
    const job = (x: ReportFile) => ({
      url: x.url,
      name: x.name,
      what: `${what} (${KIND_LABEL[x.kind]})`,
      format: x.kind === 'xlsx' ? ('xlsx' as const) : x.kind === 'csv' ? ('csv' as const) : ('pdf' as const),
      explain: downloadProblem,
    });
    void run({ ...job(f), excel: f.kind === 'pdf' && excel ? () => void run(job(excel)) : undefined });
  };
  return (
    <div className={cx('flex flex-wrap gap-2', className)}>
      {files.map((f) => {
        const label = `${what} (${KIND_LABEL[f.kind]})`;
        const mine = busy === label;
        const Icon = KIND_ICON[f.kind];
        return (
          <Button
            key={`${f.kind}-${f.url}`}
            size={size}
            variant={f.kind === primary ? 'primary' : 'secondary'}
            disabled={disabled || (!!busy && !mine)}
            aria-busy={mine || undefined}
            aria-label={mine ? `Preparing ${label}` : `Download ${what} as ${f.label ?? KIND_LABEL[f.kind]}`}
            onClick={() => !busy && start(f)}
          >
            {mine ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Icon className="h-4 w-4" aria-hidden />}
            {mine ? 'Preparing…' : (f.label ?? KIND_LABEL[f.kind])}
          </Button>
        );
      })}
      <span className="sr-only" role="status" aria-live="polite">{busy ? `Preparing ${busy}…` : ''}</span>
      {dialog}
    </div>
  );
}
