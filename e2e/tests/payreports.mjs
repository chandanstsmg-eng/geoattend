/**
 * Payroll reports (/payroll/reports, API-CONTRACT-REP): monthly payslips (one PDF, ZIP), YTD, reimbursement, PF and
 * IT statements in each format offered. Each download: HTTP 200, the right file type and a sane size; PDFs, CSVs
 * and Excel files are read to check that no full Aadhaar or bank account number is in them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { apiGet, assert, open, settle, skip, validateFile, visible } from '../lib/harness.mjs';
import { pdfText, xlsxText, zipEntries, zipRead } from '../lib/files.mjs';
import { maskProblems } from './payident.mjs';

const monthsAgo = (n) => {
  const d = new Date(Date.now() + 5.5 * 3600_000);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 7);
};
const kindOfLabel = (name) => (/as One PDF$|as PDF$/.test(name) ? 'pdf' : /as ZIP/.test(name) ? 'zip' : /as Excel$/.test(name) ? 'xlsx' : /as CSV$/.test(name) ? 'csv' : null);

export default function payrollReportFlows(suite) {
  suite.flow('payroll reports: payslips (PDF, ZIP), YTD, reimbursement, PF and IT statements in every format; masking', 'accountant', async (t) => {
    if (!suite.data.rel?.accountant) skip('no accountant (roles flow did not run)');
    const page = await t.page();
    await open(page, '/payroll/reports', { heading: 'Payroll reports' });
    if (await visible(page.getByText('Payroll is not part of this release'), 800)) skip('payroll is switched off on this server');
    // A month with an official run: last month (approved in the approval flows), else the one before
    let month = null;
    for (const m of [monthsAgo(1), monthsAgo(2)]) {
      const r = await apiGet(page, `/payroll/${m}`);
      if (r.body?.run) {
        month = m;
        break;
      }
    }
    assert(month, 'neither of the last two months has an approved payroll run');
    const pay = page.locator('#report-payslips');
    await pay.getByLabel('Month', { exact: true }).fill(month);
    await settle(page, 5000);
    await pay.getByText(/^(Paid|Approved)$/).first().waitFor({ timeout: 15_000 });
    const id = suite.data.rel?.identity;
    const failures = [];
    const notes = [];
    const files = [];
    for (const key of ['payslips', 'ytd', 'reimbursements', 'pf', 'it']) {
      const c = page.locator(`#report-${key}`);
      await c.scrollIntoViewIfNeeded();
      const buttons = c.getByRole('button', { name: /^Download / });
      const names = await buttons.evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')));
      assert(names.length > 0, `no download buttons on the ${key} card`);
      for (const name of names) {
        const kind = kindOfLabel(name);
        const btn = c.getByRole('button', { name, exact: true });
        await btn.waitFor({ timeout: 10_000 });
        await page.waitForFunction((el) => !el.disabled, await btn.elementHandle(), { timeout: 60_000 }).catch(() => undefined);
        const respP = page.waitForResponse((r) => /\/api\/v1\/payroll\/reports\//.test(r.url()) && r.request().resourceType() === 'fetch', { timeout: 60_000 }).catch(() => null);
        const dlP = page.waitForEvent('download', { timeout: 60_000 }).catch((e) => ({ error: e }));
        await btn.click();
        const [resp, dl] = await Promise.all([respP, dlP]);
        const what = `${key} ${name.replace(/^Download /, '')}`;
        if (!resp || resp.status() !== 200 || dl?.error) {
          const body = resp ? (await resp.text().catch(() => '')).slice(0, 300) : '';
          const shot = await t.shot(page, `report-failed-${key}-${kind}`);
          failures.push(`${what}: HTTP ${resp?.status() ?? '—'} ${resp ? new URL(resp.url()).pathname + new URL(resp.url()).search : ''} ${body} ${dl?.error ? `no download (${dl.error.message.split('\n')[0]})` : ''} [${path.relative(suite.outDir, shot)}]`);
          await page.keyboard.press('Escape').catch(() => undefined);
          continue;
        }
        const fname = dl.suggestedFilename();
        const file = path.join(suite.outDir, 'downloads', `payroll-report-${key}-${fname}`.replace(/[^a-z0-9._-]+/gi, '-'));
        await dl.saveAs(file);
        const type = resp.headers()['content-type'] ?? '';
        const size = fs.statSync(file).size;
        try {
          let info;
          if (kind === 'zip') {
            const buf = fs.readFileSync(file);
            assert(buf[0] === 0x50 && buf[1] === 0x4b, `${fname} is not a ZIP`);
            const entries = zipEntries(buf);
            assert(entries.length > 0 && entries.every((e) => /\.pdf$/i.test(e.name)), `${fname}: entries ${entries.map((e) => e.name).slice(0, 5).join(', ')}`);
            const first = zipRead(buf, entries[0]);
            assert(first.subarray(0, 4).toString() === '%PDF', `${fname}: ${entries[0].name} is not a PDF`);
            info = `${size} B, ${entries.length} PDFs (e.g. ${entries[0].name})`;
            assert(/zip/.test(type), `${fname}: content-type ${type}`);
          } else {
            info = await validateFile(suite, file, kind);
            assert(new RegExp(`\\.${kind}$`, 'i').test(fname), `${fname} does not end in .${kind}`);
            const typeOk = kind === 'pdf' ? /pdf/.test(type) : kind === 'xlsx' ? /spreadsheetml|excel/.test(type) : /csv|text/.test(type);
            assert(typeOk, `${fname}: content-type ${type}`);
          }
          assert(size > (kind === 'csv' ? 40 : 200), `${fname} is only ${size} bytes`);
          files.push({ key, kind, file, fname });
          notes.push(`${what}: ${fname} — ${info} [${type}]`);
        } catch (e) {
          failures.push(`${what}: ${e.message}`);
        }
        await page.waitForTimeout(300);
      }
    }
    // Contents: masking everywhere; the bulk payslip PDF shows the masked numbers of the employee whose details were saved
    const texts = [];
    for (const f of files) {
      try {
        if (f.kind === 'pdf') {
          const { text, pages } = await pdfText(f.file);
          texts.push({ ...f, text });
          if (f.key === 'payslips') notes.push(`payslips PDF: ${pages} pages`);
        } else if (f.kind === 'csv') texts.push({ ...f, text: fs.readFileSync(f.file, 'utf8') });
        else if (f.kind === 'xlsx') texts.push({ ...f, text: xlsxText(f.file) });
        else if (f.kind === 'zip') {
          const buf = fs.readFileSync(f.file);
          for (const e of zipEntries(buf).slice(0, 60)) {
            const tmp = path.join(suite.outDir, 'downloads', `zip-${path.basename(e.name)}`);
            fs.writeFileSync(tmp, zipRead(buf, e));
            texts.push({ ...f, fname: `${f.fname}/${e.name}`, text: (await pdfText(tmp)).text });
          }
        }
      } catch (e) {
        failures.push(`${f.fname}: could not be read (${e.message.split('\n')[0]})`);
      }
    }
    if (id) {
      for (const x of texts) failures.push(...maskProblems(x.text, id, x.fname));
      const slips = texts.find((x) => x.key === 'payslips' && x.kind === 'pdf');
      if (slips) {
        const flat = slips.text.replace(/\s+/g, ' ');
        if (flat.includes(id.name)) {
          for (const s of [`XXXX XXXX ${id.aadhaarLast4}`, `XXXXXX${id.accountLast4}`, id.pan]) if (!flat.includes(s)) failures.push(`bulk payslips PDF: ${id.name}'s page lacks "${s}"`);
        } else notes.push(`${id.name} is not in the ${month} payslips`);
      }
      const rb = suite.data.appr?.paid ? suite.data.appr.reimbursement : null; // only when this run approved the month
      const rc = texts.find((x) => x.key === 'reimbursements' && x.kind === 'csv');
      if (rb && rc && !rc.text.includes(rb.note)) failures.push(`reimbursement CSV lacks the approved month's reimbursement "${rb.note}"`);
      const pf = texts.find((x) => x.key === 'pf' && x.kind === 'csv');
      if (pf && pf.text.includes(id.name) && !pf.text.includes(id.uan)) failures.push(`PF statement CSV lists ${id.name} without the UAN ${id.uan}`);
    } else notes.push('no saved pay identity: masking not checked');
    for (const n of notes) t.note(n);
    t.note(`month ${month}; ${files.length} files read, ${texts.length} texts checked for masking`);
    await t.shot(page, 'reports');
    assert(!failures.length, `${failures.length} payroll report problem(s):\n${failures.join('\n')}`);
  }, { timeout: 420_000 });

  suite.flow('payroll reports: supervisors and managers are refused (403) in every format', 'supervisor', async (t) => {
    const page = await t.page();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const m = monthsAgo(1);
    const fy = (() => {
      const [y, mo] = m.split('-').map(Number);
      const s = mo >= 4 ? y : y - 1;
      return `${s}-${String((s + 1) % 100).padStart(2, '0')}`;
    })();
    const wrong = [];
    const res = [];
    for (const p of [`/payroll/reports/payslips/${m}.pdf`, `/payroll/reports/payslips/${m}.zip`, ...['json', 'pdf', 'xlsx', 'csv'].flatMap((f) => [`/payroll/reports/ytd?fy=${fy}&format=${f}`, `/payroll/reports/pf-statement?fy=${fy}&format=${f}`, `/payroll/reports/it-statement?fy=${fy}&format=${f}`, `/payroll/reports/reimbursements?format=${f}`])]) {
      const r = await apiGet(page, p);
      res.push(`${p} → ${r.status}`);
      if (r.status !== 403) wrong.push(`${p} → ${r.status}`);
    }
    t.note(res.slice(0, 6).join('; '));
    assert(!wrong.length, `payroll reports a supervisor reached:\n${wrong.join('\n')}`);
  });
}
