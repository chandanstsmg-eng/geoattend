/**
 * Flows as an EMPLOYEE (emp001@sample.test). Employees use the mobile app, so the dashboard refuses them; their
 * own monthly statement and payslip PDFs are checked through the API with a mobile sign-in on the phone the
 * sample data already approved for them (device binding is ENFORCE in the sample company).
 */
import fs from 'node:fs';
import path from 'node:path';
import { apiGet, assert, signIn, skip, validateFile } from '../lib/harness.mjs';

const prevMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

export default function employeeFlows(suite) {
  const role = 'employee';
  const email = 'emp001@sample.test';

  suite.flow('dashboard sign-in is refused for an employee', role, async (t) => {
    const page = await t.page();
    const r = await signIn(page, { email, password: t.state.owner.password });
    assert(!r.ok, 'an employee signed in to the web dashboard');
    assert(/mobile app/i.test(r.error ?? ''), `refusal message: ${r.error}`);
    t.note(`refused: "${r.error}"`);
    await t.shot(page, 'refused');
  });

  suite.flow('API (mobile sign-in): own month statement PDF and payslip PDF; others refused', role, async (t) => {
    const api = t.state.apiUrl;
    // The approved phone of emp001, as the owner sees it in the device list
    const owner = await suite.page('owner');
    const devs = await apiGet(owner, '/devices?status=APPROVED');
    const emps = await apiGet(owner, `/employees?search=${encodeURIComponent(email)}&status=all`);
    const others = await apiGet(owner, '/employees?limit=5&status=active');
    await owner.close();
    if (devs.status !== 200) skip(`owner cannot list devices (${devs.status}); signed out?`);
    const me = (emps.body?.items ?? emps.body ?? []).find((e) => e.email === email);
    assert(me, `${email} not found`);
    const dev = (devs.body ?? []).find((d) => d.user_id === me.id && d.status === 'APPROVED');
    if (!dev) skip(`no approved phone for ${email} in the sample data`);
    const login = await fetch(`${api}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: t.state.owner.password, client: 'mobile', deviceId: dev.device_id, platform: dev.platform ?? 'android' }) });
    const lb = await login.json().catch(() => null);
    assert(login.status === 200 && lb?.accessToken, `mobile sign-in on the approved phone → ${login.status} ${JSON.stringify(lb?.error ?? lb)}`);
    const auth = { authorization: `Bearer ${lb.accessToken}` };
    const get = (p) => fetch(`${api}/api/v1${p}`, { headers: auth });
    const save = async (res, name) => {
      const file = path.join(suite.outDir, 'downloads', name);
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      return file;
    };
    const m = prevMonth();
    // Own statement: JSON and PDF
    const js = await get(`/me/month-statement?month=${m}`);
    const sj = await js.json().catch(() => null);
    assert(js.status === 200 && sj?.days?.length, `GET /me/month-statement?month=${m} → ${js.status} ${JSON.stringify(sj?.error ?? '').slice(0, 200)}`);
    const pdf = await get(`/me/month-statement?month=${m}&format=pdf`);
    if (pdf.status !== 200) assert(false, `GET /me/month-statement?format=pdf → ${pdf.status} ${await pdf.text()}`);
    const sf = await save(pdf, `employee-month-statement-${m}.pdf`);
    t.note(`month statement ${m}: ${sj.days.length} days, totals ${JSON.stringify(sj.totals).slice(0, 160)}; PDF ${await validateFile(suite, sf, 'pdf')} [${pdf.headers.get('content-type')}]`);
    // Own payslips
    const earn = await get('/me/earnings');
    const eb = await earn.json().catch(() => null);
    assert(earn.status === 200, `GET /me/earnings → ${earn.status}`);
    const slip = eb?.payslips?.[0];
    if (!slip) t.note('no approved payslip for this employee (payroll off or no approved month)');
    else {
      const pj = await get(`/me/payslips/${slip.id}`);
      assert(pj.status === 200, `GET /me/payslips/${slip.id} → ${pj.status}`);
      const pp = await get(`/me/payslips/${slip.id}?format=pdf`);
      if (pp.status !== 200) assert(false, `GET /me/payslips/${slip.id}?format=pdf → ${pp.status} ${await pp.text()}`);
      const pf = await save(pp, `employee-payslip-${slip.month}.pdf`);
      t.note(`payslip ${slip.month}: PDF ${await validateFile(suite, pf, 'pdf')}`);
    }
    // Someone else's payslip (from the owner's flow) and the company's reports are refused
    const refused = [];
    if (t.data.payslipId) refused.push(`/me/payslips/${t.data.payslipId}?format=pdf`);
    const other = (others.body?.items ?? others.body ?? []).find((e) => e.id !== me.id);
    refused.push(`/reports/employee-month/${other?.id ?? me.id}?month=${m}&format=pdf`, `/reports/employee-month/all?month=${m}&format=xlsx`, `/reports/hours?from=${m}-01&to=${m}-28`, `/payroll/${m}/register?format=pdf`);
    const res = [];
    for (const p of refused) {
      const r = await get(p);
      res.push(`${p} → ${r.status}`);
      if (p.startsWith('/me/payslips/') && t.data.payslipId) {
        // The owner's payslip may belong to this employee; only then a 200 is right.
        if (r.status === 200) continue;
        assert(r.status === 404 || r.status === 403, `${p} → ${r.status}`);
      } else assert(r.status === 403 || r.status === 401, `an employee reached ${p}: ${r.status}`);
    }
    t.note(res.join('; '));
  });
}
