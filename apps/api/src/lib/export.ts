/**
 * Report files in three formats from one table description: CSV (lib/csv.ts, unchanged), Excel (.xlsx, exceljs)
 * and PDF (pdfkit). A report describes its columns and rows once; `sendReport` writes the chosen format.
 *
 *   xlsx  one sheet per section: a title block (company, report, filters, generated time), a bold frozen
 *         header row, typed cells (numbers, hours with 2 decimals, dates, ₹ amounts, percentages), auto
 *         column widths and a bold totals row. Written as a stream, so a long export is never held in memory.
 *         Text is always written as a text cell in a Text-formatted column, never as a formula, so a value
 *         such as "=HYPERLINK(…)" or "+91 98…" is shown exactly as typed and cannot run.
 *   pdf   A4, landscape when the columns do not fit upright, iamin365 header (company, report, filters,
 *         generated time), the table header repeated on every page, zebra rows, wrapped text and
 *         "Page x of y". Uses the bundled DejaVu Sans Condensed (assets/fonts, Bitstream Vera licence): the
 *         PDF built-in Helvetica has no glyph for ₹ (pdfkit measures it as 0 wide and prints nothing).
 *         A PDF holds at most PDF_MAX_ROWS table rows; above that the request is refused before anything
 *         is written (422 PDF_TOO_MANY_ROWS) with a message to download Excel instead.
 *
 * `record` (the audit entry) runs once the rows are known and before the response completes, as streamCsv's
 * does, so a download never finishes without its audit entry.
 */
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { DateTime } from 'luxon';
import { HttpError } from './errors.js';
import { DEFAULT_TIMEZONE } from './dates.js';
import { yieldToEventLoop } from './busy.js';

export const EXPORT_FORMATS = ['csv', 'xlsx', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Largest PDF table (all sections together): about 70 landscape pages. Larger ranges: Excel. */
export const PDF_MAX_ROWS = 2000;
/**
 * Rows written (Excel) or laid out (PDF) between two turns of the event loop: building a file is synchronous work on
 * the API's only JavaScript thread, and a 300-sheet workbook held every other request for over a second
 * (docs/audit/PERFORMANCE_TEST_REPORT.md P2).
 */
const ROWS_PER_TURN = 200;
/** Excel's own limit is 1,048,576 rows per sheet; this leaves room for the title block. */
export const XLSX_MAX_ROWS = 1_000_000;

export const CONTENT_TYPES: Record<ExportFormat, string> = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};

export type ColumnType = 'text' | 'number' | 'hours' | 'date' | 'percent' | 'currency' | 'auto';

export interface Column {
  /** Property of an object row; array rows are read by position. */
  key?: string;
  header: string;
  /** Default 'auto': a number column when every value is a number, otherwise text (IDs and codes stay text). */
  type?: ColumnType;
  /** Width in characters (Excel). PDF widths follow the content. */
  width?: number;
}

type Row = unknown[] | Record<string, unknown>;

export interface Section {
  /** Sheet name (Excel) and section heading (PDF). */
  title?: string;
  /** Lines shown above this section's table (e.g. an employee's details). */
  lines?: string[];
  columns: Column[];
  rows?: Row[];
  /** Instead of `rows`: pieces read one after the other (a long attendance export, a date range at a time). */
  pieces?: Array<() => Promise<Row[]>>;
  /** Printed in bold under the rows. The first cell, when empty, reads "Total". */
  totals?: Row;
  /** PDF: start this section on a new page (default: only when it is not the first). */
  newPage?: boolean;
}

export interface ReportFile {
  format: Exclude<ExportFormat, 'csv'>;
  /** File name without extension. */
  filename: string;
  title: string;
  /** Filter summary lines ("Period: 1 Nov – 30 Nov 2026", "Workplace: all"). */
  lines?: string[];
  company?: string | null;
  generatedAt?: Date;
  /** Zone of the generated time (default India). */
  timezone?: string;
  sections: Section[];
  /** Runs with the number of rows before the response completes (the audit entry). */
  record?: (rows: number) => Promise<unknown>;
}

const fontPath = (name: string) => fileURLToPath(new URL(`../../assets/fonts/${name}`, import.meta.url));
const FONT = fontPath('DejaVuSansCondensed.ttf');
const FONT_BOLD = fontPath('DejaVuSansCondensed-Bold.ttf');
/** The bundled fonts (they have ₹), for documents laid out by hand (the payslip PDF). */
export const PDF_FONTS = { body: FONT, bold: FONT_BOLD };
export { generatedText as generatedLine };

const NUMERIC = /^-?(0|[1-9]\d*)(\.\d+)?$/;
const isNumeric = (v: unknown) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && NUMERIC.test(v));
const IDENTIFIER = /\b(id|code|phone|ifsc|account|pin)\b/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const cellOf = (row: Row, c: Column, i: number) => (Array.isArray(row) ? row[i] : row[c.key ?? c.header]);

/** Column types with 'auto' worked out from the rows (all of them when they are in memory, else the first piece). */
function resolveTypes(columns: Column[], sample: Row[]): Exclude<ColumnType, 'auto'>[] {
  return columns.map((c, i) => {
    if (c.type && c.type !== 'auto') return c.type;
    if (IDENTIFIER.test(c.header)) return 'text';
    const values = sample.map((r) => cellOf(r, c, i)).filter((v) => v !== null && v !== undefined && v !== '');
    if (!values.length) return 'text';
    if (values.every((v) => typeof v === 'string' && DAY.test(v)) && /date|day/i.test(c.header)) return 'date';
    if (!values.every(isNumeric)) return 'text';
    return /hours/i.test(c.header) ? 'hours' : 'number';
  });
}

const generatedText = (f: ReportFile) => {
  const zone = f.timezone ?? DEFAULT_TIMEZONE;
  const at = DateTime.fromJSDate(f.generatedAt ?? new Date(), { zone });
  return `Generated ${at.toFormat('d LLL yyyy, HH:mm')} ${zone === 'Asia/Kolkata' ? 'IST' : zone}`;
};

const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateTimeText = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ');

/** A cell as text, for PDF. */
function textOf(v: unknown, type: Exclude<ColumnType, 'auto'>): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return dateTimeText(v);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'object') return JSON.stringify(v);
  if (isNumeric(v)) {
    const n = Number(v);
    if (type === 'hours') return n.toFixed(2);
    if (type === 'currency') return `₹${inr.format(n)}`;
    if (type === 'percent') return `${n.toFixed(1)}%`;
  }
  return String(v);
}

/** A cell for Excel: numbers as numbers, dates as dates, everything else as plain text (never a formula). */
function xlsxValue(v: unknown, type: Exclude<ColumnType, 'auto'>): ExcelJS.CellValue {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return v;
  if (type !== 'text' && type !== 'date' && isNumeric(v)) return type === 'percent' ? Number(v) / 100 : Number(v);
  if (type === 'date' && typeof v === 'string' && DAY.test(v)) return new Date(`${v}T00:00:00Z`);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

const NUM_FMT: Record<Exclude<ColumnType, 'auto'>, string> = {
  text: '@',
  number: 'General',
  hours: '0.00',
  date: 'yyyy-mm-dd',
  percent: '0.0%',
  currency: '"₹"#,##0.00',
};

const safeSheetName = (name: string, used: Set<string>) => {
  const base = (name.replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim() || 'Sheet').slice(0, 31);
  let n = base;
  for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base.slice(0, 31 - String(i).length - 1)} ${i}`;
  used.add(n.toLowerCase());
  return n;
};

const totalsRow = (s: Section): Row | undefined => {
  if (!s.totals) return undefined;
  if (Array.isArray(s.totals)) return s.totals.map((v, i) => (i === 0 && (v === '' || v == null) ? 'Total' : v));
  const first = s.columns[0]!;
  const k = first.key ?? first.header;
  return { ...s.totals, [k]: s.totals[k] ?? 'Total' };
};

function headersFor(res: any, format: ExportFormat, filename: string) {
  const name = filename.replace(/[^A-Za-z0-9._-]+/g, '_');
  res.setHeader('Content-Type', CONTENT_TYPES[format]);
  res.setHeader('Content-Disposition', `attachment; filename="${name}.${format}"`);
  res.setHeader('Cache-Control', 'no-store');
}

const tooMany = (format: 'pdf' | 'xlsx', rows: number, limit: number) =>
  new HttpError(
    422,
    format === 'pdf' ? 'PDF_TOO_MANY_ROWS' : 'XLSX_TOO_MANY_ROWS',
    format === 'pdf'
      ? `This report has ${rows.toLocaleString('en-IN')} rows. A PDF holds at most ${limit.toLocaleString('en-IN')} — download Excel instead, or choose a shorter period.`
      : `This report has more than ${limit.toLocaleString('en-IN')} rows, more than Excel can open. Choose a shorter period.`,
    { rows, limit },
  );

/** Writes the report in its format. Returns the number of data rows. */
export async function sendReport(res: any, f: ReportFile): Promise<number> {
  return f.format === 'xlsx' ? sendXlsx(res, f) : sendPdf(res, f);
}

/** One table: the common case. */
export function sendTable(res: any, f: Omit<ReportFile, 'sections'> & Omit<Section, 'title' | 'lines'>) {
  const { columns, rows, pieces, totals, ...file } = f;
  return sendReport(res, { ...file, sections: [{ title: f.title, columns, rows, pieces, totals }] });
}

// ───────────────────────────── Excel ─────────────────────────────

async function sendXlsx(res: any, f: ReportFile) {
  const inMemory = f.sections.reduce((n, s) => n + (s.rows?.length ?? 0), 0);
  if (inMemory > XLSX_MAX_ROWS) throw tooMany('xlsx', inMemory, XLSX_MAX_ROWS);
  headersFor(res, 'xlsx', f.filename);
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true, useSharedStrings: false });
  wb.creator = 'iamin365';
  wb.created = f.generatedAt ?? new Date();
  const used = new Set<string>();
  let total = 0;
  let written = 0;
  /** Every ROWS_PER_TURN rows (all sheets together): give other requests a turn, and wait while the client is behind. */
  const breathe = async () => {
    if (++written % ROWS_PER_TURN) return;
    if (res.writableNeedDrain && !res.destroyed) await new Promise<void>((resolve) => { res.once('drain', resolve); res.once('close', resolve); });
    await yieldToEventLoop();
  };
  for (const s of f.sections) {
    const pieces = s.pieces ?? [async () => s.rows ?? []];
    let first = pieces.length ? await pieces[0]!() : [];
    const types = resolveTypes(s.columns, first);
    const head = [f.company || null, f.sections.length > 1 && s.title && s.title !== f.title ? `${f.title} — ${s.title}` : f.title, ...(f.lines ?? []), ...(s.lines ?? []), generatedText(f)].filter((l): l is string => !!l);
    const headerRow = head.length + 2;
    const ws = wb.addWorksheet(safeSheetName(s.title ?? f.title, used), { views: [{ state: 'frozen', ySplit: headerRow }], properties: { defaultRowHeight: 15 } });
    ws.columns = s.columns.map((c, i) => {
      const longest = Math.max(c.header.length, ...first.slice(0, 2000).map((r) => textOf(cellOf(r, c, i), types[i]!).length));
      return { width: c.width ?? Math.min(50, Math.max(8, longest + 2)), style: { numFmt: NUM_FMT[types[i]!] } };
    });
    head.forEach((line, i) => {
      const row = ws.addRow([line]);
      row.getCell(1).numFmt = '@';
      row.font = { bold: i < 2, size: i === 0 ? 14 : i === 1 ? 12 : 10 };
      row.commit();
    });
    ws.addRow([]).commit();
    const hr = ws.addRow(s.columns.map((c) => c.header));
    hr.font = { bold: true };
    hr.eachCell((cell) => {
      cell.numFmt = '@';
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EEF5' } };
      cell.border = { bottom: { style: 'thin' } };
      cell.alignment = { vertical: 'middle', wrapText: true };
    });
    hr.commit();
    const write = (r: Row, bold = false) => {
      const row = ws.addRow(s.columns.map((c, i) => xlsxValue(cellOf(r, c, i), types[i]!)));
      s.columns.forEach((_, i) => (row.getCell(i + 1).numFmt = NUM_FMT[types[i]!]));
      if (bold) {
        row.font = { bold: true };
        row.eachCell((cell) => (cell.border = { top: { style: 'thin' } }));
      }
      row.commit();
    };
    for (let p = 0; p < pieces.length; p++) {
      if (res.destroyed) break;
      const batch = p === 0 ? first : await pieces[p]!();
      total += batch.length;
      if (total > XLSX_MAX_ROWS) {
        res.destroy(); // already streaming: a broken download, never a silently cut file
        throw tooMany('xlsx', total, XLSX_MAX_ROWS);
      }
      for (const r of batch) {
        write(r);
        await breathe();
      }
    }
    first = [];
    const t = totalsRow(s);
    if (t) write(t, true);
    ws.commit();
    await breathe();
  }
  try {
    await f.record?.(total);
  } catch (err) {
    res.destroy();
    throw err;
  }
  await wb.commit();
  return total;
}

// ───────────────────────────── PDF ─────────────────────────────

const MARGIN = { top: 34, bottom: 36, left: 28, right: 28 };
const PAD = 3;
const MAX_CELL_CHARS = 400;

async function sendPdf(res: any, f: ReportFile) {
  // Read everything first: a PDF is laid out as a whole (page count), and the size limit must be known before answering.
  const sections: Array<Section & { all: Row[] }> = [];
  let total = 0;
  for (const s of f.sections) {
    const all: Row[] = [...(s.rows ?? [])];
    for (const p of s.pieces ?? []) {
      all.push(...(await p()));
      if (total + all.length > PDF_MAX_ROWS) break;
    }
    total += all.length;
    if (total > PDF_MAX_ROWS) throw tooMany('pdf', total, PDF_MAX_ROWS);
    sections.push({ ...s, all });
  }
  const buffer = await renderPdf(f, sections);
  await f.record?.(total);
  headersFor(res, 'pdf', f.filename);
  res.setHeader('Content-Length', buffer.length);
  res.end(buffer);
  return total;
}

/** The PDF as bytes (exported for tests). */
export async function renderPdf(f: ReportFile, sections: Array<Section & { all: Row[] }>): Promise<Buffer> {
  const maxCols = Math.max(1, ...sections.map((s) => s.columns.length));
  const fontSize = maxCols <= 8 ? 8.5 : maxCols <= 14 ? 7.5 : maxCols <= 18 ? 6.5 : 5.6;
  // Upright when every section's columns fit at their natural width; otherwise landscape.
  const probe = new PDFDocument({ autoFirstPage: false });
  probe.registerFont('body', FONT);
  probe.registerFont('bold', FONT_BOLD);
  /** Per column: the narrowest width that breaks no word (`min`) and the width that fits the content on one line (`nat`). */
  const measure = (s: Section & { all: Row[] }, types: Exclude<ColumnType, 'auto'>[]) =>
    s.columns.map((c, i) => {
      probe.font('bold').fontSize(fontSize);
      const headWord = Math.max(...c.header.split(/\s+/).map((w) => probe.widthOfString(w)));
      const head = Math.max(probe.widthOfString(c.header) / 3, headWord); // a header may wrap to three lines
      probe.font('body').fontSize(fontSize);
      let body = 0;
      let bodyWord = 0;
      for (const r of s.all.slice(0, 300)) {
        const text = textOf(cellOf(r, c, i), types[i]!).slice(0, 80);
        body = Math.max(body, probe.widthOfString(text));
        for (const w of text.split(/\s+/)) bodyWord = Math.max(bodyWord, probe.widthOfString(w));
      }
      // The totals row is bold (wider) and often holds the longest amount: a column must not break it mid-number.
      const t = totalsRow(s);
      if (t) {
        probe.font('bold').fontSize(fontSize);
        const text = textOf(cellOf(t, c, i), types[i]!).slice(0, 80);
        body = Math.max(body, probe.widthOfString(text));
        for (const w of text.split(/\s+/)) bodyWord = Math.max(bodyWord, probe.widthOfString(w));
      }
      const min = Math.min(90, Math.max(headWord, bodyWord, 14)) + PAD * 2;
      return { min, nat: Math.max(min, Math.min(170, Math.max(head, body)) + PAD * 2) };
    });
  /** Fits the columns to `width`: shrink only the room above each minimum; below that, everything in proportion. */
  const fit = (m: { min: number; nat: number }[], width: number) => {
    const nat = m.reduce((a, c) => a + c.nat, 0);
    const min = m.reduce((a, c) => a + c.min, 0);
    if (nat <= width) return m.map((c) => Math.min(c.nat * 1.5, (c.nat / nat) * width));
    if (min >= width) return m.map((c) => (c.min / min) * width);
    const k = (width - min) / (nat - min);
    return m.map((c) => c.min + (c.nat - c.min) * k);
  };
  const typed = sections.map((s) => {
    const types = resolveTypes(s.columns, s.all);
    const m = measure(s, types);
    return { s, types, m, widths: m.map((c) => c.nat) };
  });
  const portraitWidth = 595.28 - MARGIN.left - MARGIN.right;
  const layout = typed.some((t) => t.m.reduce((a, c) => a + c.nat, 0) > portraitWidth) ? 'landscape' : 'portrait';

  const doc = new PDFDocument({
    size: 'A4',
    layout,
    margins: MARGIN,
    bufferPages: true,
    autoFirstPage: false,
    info: { Title: f.title, Author: 'iamin365', Creator: 'iamin365', Subject: [f.company, ...(f.lines ?? [])].filter(Boolean).join(' · ') },
  });
  doc.registerFont('body', FONT);
  doc.registerFont('bold', FONT_BOLD);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const generated = generatedText(f);
  let laidOut = 0;
  const pageWidth = () => doc.page.width - MARGIN.left - MARGIN.right;
  const bottom = () => doc.page.height - MARGIN.bottom;

  /** Full header on a section's first page; a one-line header on the pages after it. */
  const pageHeader = (s: Section, full: boolean) => {
    const x = MARGIN.left;
    let y = MARGIN.top;
    doc.font('bold').fontSize(full ? 9 : 7.5).fillColor('#083E5A').text('iamin365', x, y, { lineBreak: false });
    doc.font('body').fontSize(full ? 8 : 7).fillColor('#555555').text(full ? generated : `${f.company ?? ''}${f.company ? ' · ' : ''}${f.title}${s.title && s.title !== f.title ? ` — ${s.title}` : ''}`, x, y, { width: pageWidth(), align: 'right', lineBreak: false });
    y += full ? 14 : 12;
    if (full) {
      if (f.company) {
        doc.font('bold').fontSize(13).fillColor('#000000').text(f.company, x, y, { width: pageWidth() });
        y = doc.y + 1;
      }
      doc.font('bold').fontSize(11.5).fillColor('#000000').text(sections.length > 1 && s.title && s.title !== f.title ? `${f.title} — ${s.title}` : f.title, x, y, { width: pageWidth() });
      y = doc.y + 2;
      doc.font('body').fontSize(8).fillColor('#333333');
      for (const line of [...(f.lines ?? []), ...(s.lines ?? [])]) {
        doc.text(line, x, y, { width: pageWidth() });
        y = doc.y + 0.5;
      }
      y += 4;
    }
    doc.moveTo(x, y).lineTo(x + pageWidth(), y).lineWidth(0.5).strokeColor('#1F4E79').stroke();
    return y + 5;
  };

  for (const [si, { s, types, m }] of typed.entries()) {
    if (si === 0 || s.newPage !== false) doc.addPage();
    const widths = fit(m, pageWidth());
    const width = widths.reduce((a, b) => a + b, 0); // the table's own width (a short table does not span the page)
    const right = types.map((t) => t !== 'text' && t !== 'date');
    let y = si === 0 || s.newPage !== false ? pageHeader(s, true) : doc.y + 10;
    if (si > 0 && s.newPage === false && (s.title || s.lines?.length)) {
      // A section that continues the page: its title and its own lines (an employee's details) above its table,
      // on a new page when they and the first rows would not fit.
      if (y + 24 + 11 * (s.lines?.length ?? 0) + 40 > bottom()) {
        doc.addPage();
        y = pageHeader(s, false);
      }
      if (s.title) {
        doc.font('bold').fontSize(10).fillColor('#000000').text(s.title, MARGIN.left, y, { width: pageWidth() });
        y = doc.y + 2;
      }
      doc.font('body').fontSize(8).fillColor('#333333');
      for (const line of s.lines ?? []) {
        doc.text(line, MARGIN.left, y, { width: pageWidth() });
        y = doc.y + 0.5;
      }
      y += 2;
    }

    const rowHeight = (cells: string[], bold: boolean) => {
      doc.font(bold ? 'bold' : 'body').fontSize(fontSize);
      let h = 0;
      cells.forEach((c, i) => (h = Math.max(h, doc.heightOfString(c || ' ', { width: widths[i]! - PAD * 2 }))));
      return h + PAD * 2;
    };
    const drawRow = (cells: string[], opts: { bold?: boolean; fill?: string; header?: boolean; topRule?: boolean }) => {
      const h = rowHeight(cells, !!opts.bold);
      let x = MARGIN.left;
      if (opts.fill) doc.rect(x, y, width, h).fill(opts.fill);
      doc.font(opts.bold ? 'bold' : 'body').fontSize(fontSize).fillColor('#000000');
      cells.forEach((c, i) => {
        doc.text(c, x + PAD, y + PAD, { width: widths[i]! - PAD * 2, align: right[i] ? 'right' : 'left' });
        x += widths[i]!;
      });
      if (opts.topRule) doc.moveTo(MARGIN.left, y).lineTo(MARGIN.left + width, y).lineWidth(0.6).strokeColor('#333333').stroke();
      if (opts.header) doc.moveTo(MARGIN.left, y + h).lineTo(MARGIN.left + width, y + h).lineWidth(0.6).strokeColor('#1F4E79').stroke();
      y += h;
    };
    const headerCells = s.columns.map((c) => c.header);
    const tableHeader = () => drawRow(headerCells, { bold: true, header: true, fill: '#E8EEF5' });
    const fits = (h: number) => y + h <= bottom();
    if (!fits(rowHeight(headerCells, true) * 2)) {
      doc.addPage();
      y = pageHeader(s, false);
    }
    tableHeader();
    const body = s.all.map((r) => s.columns.map((c, i) => textOf(cellOf(r, c, i), types[i]!).slice(0, MAX_CELL_CHARS)));
    if (!body.length) {
      doc.font('body').fontSize(fontSize + 0.5).fillColor('#555555').text('No rows for this selection.', MARGIN.left + PAD, y + 6);
      y = doc.y + 4;
    }
    for (const [n, cells] of body.entries()) {
      if (!fits(rowHeight(cells, false))) {
        doc.addPage();
        y = pageHeader(s, false);
        tableHeader();
      }
      drawRow(cells, { fill: n % 2 ? '#F5F7FA' : undefined });
      if (++laidOut % ROWS_PER_TURN === 0) await yieldToEventLoop();
    }
    const t = totalsRow(s);
    if (t) {
      const cells = s.columns.map((c, i) => textOf(cellOf(t, c, i), types[i]!));
      if (!fits(rowHeight(cells, true))) {
        doc.addPage();
        y = pageHeader(s, false);
        tableHeader();
      }
      drawRow(cells, { bold: true, topRule: true, fill: '#EEF2E6' });
    }
    doc.y = y;
  }
  if (!typed.length) {
    doc.addPage();
    pageHeader({ columns: [] }, true);
  }

  // "Page x of y" in the bottom margin (with the margin lifted while writing, or pdfkit would start a new page).
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const keep = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font('body').fontSize(7).fillColor('#666666').text(`Page ${i - range.start + 1} of ${range.count}`, MARGIN.left, doc.page.height - MARGIN.bottom + 12, { width: pageWidth(), align: 'right', lineBreak: false });
    doc.text(f.company ? `${f.company} · ${f.title}` : f.title, MARGIN.left, doc.page.height - MARGIN.bottom + 12, { width: pageWidth() * 0.7, align: 'left', lineBreak: false });
    doc.page.margins.bottom = keep;
  }
  doc.end();
  return done;
}
