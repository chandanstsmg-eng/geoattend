import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downloadError, exportUrl, filenameFromDisposition } from './download.ts';

test('a CSV from a .csv route keeps exactly the URL it always had (no format parameter)', () => {
  assert.equal(exportUrl('/reports/hours.csv', { from: '2026-11-01', to: '2026-11-20', workplaceId: '', includeSimulated: 'false' }, 'csv'), '/api/v1/reports/hours.csv?from=2026-11-01&to=2026-11-20&includeSimulated=false');
  assert.equal(exportUrl('/payroll/2026-11/salary.csv', {}, 'csv'), '/api/v1/payroll/2026-11/salary.csv');
});

test('Excel and PDF add the format; empty filters are left out', () => {
  assert.equal(exportUrl('/reports/hours.csv', { from: '2026-11-01', employeeId: null, supervisorId: undefined }, 'xlsx'), '/api/v1/reports/hours.csv?from=2026-11-01&format=xlsx');
  assert.equal(exportUrl('/payroll/2026-11/salary.csv', {}, 'pdf'), '/api/v1/payroll/2026-11/salary.csv?format=pdf');
});

test('JSON routes always name the format, CSV included', () => {
  assert.equal(exportUrl('/analytics/dashboard', { from: 'a' }, 'csv'), '/api/v1/analytics/dashboard?from=a&format=csv');
  assert.equal(exportUrl('/reports/employee-month/abc', { month: '2026-11' }, 'pdf'), '/api/v1/reports/employee-month/abc?month=2026-11&format=pdf');
});

test('the server file name is used: quoted, bare and RFC 5987 forms', () => {
  assert.equal(filenameFromDisposition('attachment; filename="attendance_2026-11-01_2026-11-20.csv"', 'x.csv'), 'attendance_2026-11-01_2026-11-20.csv');
  assert.equal(filenameFromDisposition('attachment; filename=hours.xlsx', 'x'), 'hours.xlsx');
  assert.equal(filenameFromDisposition(`attachment; filename="a.pdf"; filename*=UTF-8''statement_%E0%A4%85.pdf`, 'x'), 'statement_अ.pdf');
});

test('no header, an empty name or a path in the name fall back safely', () => {
  assert.equal(filenameFromDisposition(null, 'fallback.pdf'), 'fallback.pdf');
  assert.equal(filenameFromDisposition('attachment', 'fallback.pdf'), 'fallback.pdf');
  assert.equal(filenameFromDisposition('attachment; filename=""', 'fallback.pdf'), 'fallback.pdf');
  assert.equal(filenameFromDisposition('attachment; filename="../../etc/report.csv"', 'f'), 'report.csv');
  assert.equal(filenameFromDisposition("attachment; filename*=UTF-8''%E0%A4", 'f.csv'), 'f.csv');
});

test("a refused PDF keeps the API's code and message (the row cap is shown as the server words it)", async () => {
  const body = { error: { code: 'PDF_TOO_MANY_ROWS', message: 'This report has 2,400 rows. A PDF holds at most 2,000 — download Excel instead, or choose a shorter period.', details: { rows: 2400, limit: 2000 } } };
  const err = await downloadError(new Response(JSON.stringify(body), { status: 422, headers: { 'Content-Type': 'application/json' } }));
  assert.equal(err.status, 422);
  assert.equal(err.code, 'PDF_TOO_MANY_ROWS');
  assert.match(err.message, /at most 2,000/);
  assert.deepEqual(err.details, { rows: 2400, limit: 2000 });
});

test('an error without a JSON body still gets a readable message', async () => {
  const err = await downloadError(new Response('<html>Bad gateway</html>', { status: 502 }));
  assert.equal(err.code, 'HTTP_502');
  assert.match(err.message, /not responding/);
});
