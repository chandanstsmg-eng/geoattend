/**
 * File downloads (CSV, Excel, PDF) through an authenticated fetch, so the page can show that a file
 * is being prepared and say why one failed (a row cap, a missing module, a lost session) instead of
 * navigating to a JSON error page. Same cookies as every other request; GETs need no CSRF token.
 */
import { ApiError, failureMessage, refreshSession } from './api';

export type ExportFormat = 'csv' | 'xlsx' | 'pdf';

export const FORMAT_LABEL: Record<ExportFormat, string> = { csv: 'CSV', xlsx: 'Excel (.xlsx)', pdf: 'PDF' };
export const FORMAT_EXT: Record<ExportFormat, string> = { csv: 'csv', xlsx: 'xlsx', pdf: 'pdf' };

/** Waiting for the server to start answering; a long file may then take as long as it needs to arrive. */
export const DOWNLOAD_START_TIMEOUT_MS = 120_000;

/**
 * The file name the server chose (Content-Disposition), else the fallback. Handles the RFC 5987
 * `filename*=UTF-8''…` form, quoted and bare names, and strips any path the header might carry.
 */
export function filenameFromDisposition(header: string | null | undefined, fallback: string): string {
  if (!header) return fallback;
  let name: string | undefined;
  const star = header.match(/filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i);
  if (star?.[2]) {
    try {
      name = decodeURIComponent(star[2].trim().replace(/^"|"$/g, ''));
    } catch {
      name = undefined;
    }
  }
  if (!name) {
    const plain = header.match(/filename\s*=\s*("((?:[^"\\]|\\.)*)"|[^;]+)/i);
    if (plain) name = (plain[2] !== undefined ? plain[2].replace(/\\(.)/g, '$1') : plain[1]!).trim();
  }
  const clean = name?.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f]/g, '').trim();
  return clean || fallback;
}

type Params = Record<string, string | number | boolean | null | undefined>;

/**
 * The download URL of an API report in a format: `/api/v1<path>?<params>&format=…`. Empty parameters
 * are left out. A `.csv` route asked for CSV gets no `format` at all, so it stays exactly the URL
 * (and the file) it always was; JSON routes (daily summary, dashboard) always name the format.
 */
export function exportUrl(path: string, params: Params, format: ExportFormat): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  if (!(format === 'csv' && path.endsWith('.csv'))) s.set('format', format);
  const q = s.toString();
  return `/api/v1${path}${q ? `?${q}` : ''}`;
}

/** The API's message for a failed download, from a JSON error body when there is one. */
export async function downloadError(res: Response): Promise<ApiError> {
  const json = await res.json().catch(() => null);
  return new ApiError(res.status, json?.error?.code ?? 'HTTP_' + res.status, failureMessage({ status: res.status, apiMessage: json?.error?.message }), json?.error?.details);
}

/** Fetches `url` (same-origin, e.g. /api/v1/reports/hours?format=pdf) and saves it. Throws ApiError with a readable message. */
export async function downloadFile(url: string, fallbackName: string): Promise<string> {
  const send = async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_START_TIMEOUT_MS);
    try {
      return await fetch(url, { credentials: 'same-origin', signal: ctrl.signal });
    } catch {
      const timeout = ctrl.signal.aborted;
      throw new ApiError(0, timeout ? 'TIMEOUT' : 'NETWORK', failureMessage({ timeout, network: !timeout }));
    } finally {
      clearTimeout(timer);
    }
  };
  let res = await send();
  if (res.status === 401) {
    if (await refreshSession()) res = await send();
    if (res.status === 401) {
      if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
      throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in again.');
    }
  }
  if (!res.ok) throw await downloadError(res);
  let blob: Blob;
  try {
    blob = await res.blob();
  } catch {
    throw new ApiError(0, 'NETWORK', 'The download was interrupted. Try again.');
  }
  const name = filenameFromDisposition(res.headers.get('Content-Disposition'), fallbackName);
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
  return name;
}
