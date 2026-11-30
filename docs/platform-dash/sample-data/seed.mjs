/**
 * Sample data for the platform-dash DISPOSABLE dev stack only (worktree D:\pd: API http://localhost:4741, embedded
 * Postgres on 54741, database geoattend_demo). Everything goes through the running API (real code paths: platform
 * company creation, billing plans and subscriptions, the billing job, the mock payment gateway, refunds, manual
 * transfers, suspension). Refuses to run against anything else.
 *
 *   node docs/platform-dash/sample-data/seed.mjs
 *
 * Platform admin: platform@timesync.test. The password is read from / written to data/platform-admin.txt (gitignored);
 * a first run takes the temporary password from data/platform-admin-temp.txt and changes it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '../../..');
const env = Object.fromEntries(
  fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const API = 'http://localhost:4741';
// ── Guard: this worktree's own stack, nothing else ──
if (env.PG_PORT !== '54741' || env.PG_DATABASE !== 'geoattend_demo' || env.API_PORT !== '4741' || env.DATABASE_URL || !/[\\/]pd$/i.test(ROOT)) {
  console.error(`Refusing: this script only runs on the D:\\pd worktree stack (PG_PORT 54741, PG_DATABASE geoattend_demo, API 4741). Found root ${ROOT}, port ${env.PG_PORT}, db ${env.PG_DATABASE}.`);
  process.exit(1);
}
const db = new pg.Client({ host: 'localhost', port: 54741, user: env.PG_USER || 'geoattend', password: env.PG_PASSWORD, database: 'geoattend_demo' });
await db.connect();
const who = (await db.query(`SELECT current_database() AS d, inet_server_port() AS p`)).rows[0];
if (who.d !== 'geoattend_demo' || String(who.p) !== '54741') {
  console.error(`Refusing: connected to ${who.d} on ${who.p}.`);
  process.exit(1);
}

// ── A tiny HTTP client with a cookie jar and the CSRF header ──
function client() {
  const jar = new Map();
  let csrf = null;
  async function call(method, url, body) {
    const headers = { 'content-type': 'application/json', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
    if (csrf && method !== 'GET') headers['x-csrf-token'] = csrf;
    const res = await fetch(API + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    if (json?.csrfToken) csrf = json.csrfToken;
    if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${text.slice(0, 300)}`);
    return json;
  }
  return { get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b), put: (u, b) => call('PUT', u, b), patch: (u, b) => call('PATCH', u, b) };
}

const strong = () => `Ts-${crypto.randomBytes(9).toString('base64url')}9a`;
const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const day = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// ── Platform admin sign-in ──
const P = client();
const EMAIL = 'platform@timesync.test';
const pwFile = path.join(ROOT, 'data/platform-admin.txt');
const tempFile = path.join(ROOT, 'data/platform-admin-temp.txt');
if (fs.existsSync(pwFile)) {
  await P.post('/api/v1/platform/auth/login', { email: EMAIL, password: fs.readFileSync(pwFile, 'utf8').match(/password:\s*(\S+)/)[1] });
} else {
  const temp = fs.readFileSync(tempFile, 'utf8').trim();
  await P.post('/api/v1/platform/auth/login', { email: EMAIL, password: temp });
  const pw = strong();
  await P.post('/api/v1/platform/auth/change-password', { currentPassword: temp, newPassword: pw });
  fs.writeFileSync(pwFile, `Platform admin for the D:\\pd dev stack (http://localhost:3741/platform/login)\nemail: ${EMAIL}\npassword: ${pw}\n`);
  fs.rmSync(tempFile);
  console.log('Platform admin password changed and saved to data/platform-admin.txt');
}

if ((await db.query(`SELECT 1 FROM organizations WHERE name = 'Northwind Traders'`)).rowCount) {
  // Already seeded. Employees missing (an earlier run): a second owner, added by the platform, adds them.
  const empty = (await db.query(`SELECT o.id, o.name FROM organizations o WHERE o.name IN ('Northwind Traders', 'Bluepeak Security', 'Harbor Clinics')
    AND NOT EXISTS (SELECT 1 FROM users u WHERE u.org_id = o.id AND u.role = 'EMPLOYEE')`)).rows;
  for (const o of empty) {
    const ownerEmail = `second-owner@${o.name.toLowerCase().replace(/[^a-z]+/g, '')}.test`;
    const r = await P.post(`/api/v1/platform/companies/${o.id}/owners`, { fullName: `${o.name.split(' ')[0]} Co-owner`, email: ownerEmail, delivery: 'temporary-password' });
    const c = { id: o.id, name: o.name, ownerEmail, temp: r.owner.temporaryPassword };
    await addPeople(c, await ownerSession(c), { 'Northwind Traders': 6, 'Bluepeak Security': 9, 'Harbor Clinics': 4 }[o.name]);
  }
  console.log(empty.length ? `Added employees to ${empty.length} companies.` : 'Sample data already present; nothing to do.');
  process.exit(0);
}

// ── Seller profile and plans ──
await P.put('/api/v1/platform/billing/settings/seller', {
  legalName: 'TimeSync Technologies Pvt Ltd', tradeName: 'TimeSync', address: '4th Floor, 12 MG Road, Bengaluru 560001', stateCode: '29', gstin: null, pan: null,
  email: 'billing@timesync.test', phone: '+91 80 4000 0000', paymentInstructions: 'Pay online from the invoice, or by bank transfer quoting the invoice number.', bankDetails: 'Sample Bank, A/c 000000000000, IFSC SMPL0000001',
  supportEmail: 'support@timesync.test', supportPhone: '+91 80 4000 0001', signatory: 'Accounts, TimeSync',
});
const plan = (b) => P.post('/api/v1/platform/billing/plans', { gstRateBp: 1800, sacCode: '998314', ...b });
const plans = {
  starter: await plan({ code: 'STARTER_MONTHLY', name: 'Starter monthly', billingType: 'MONTHLY', termMonths: 12, pricePaise: 12 * 2_499_00, editionCode: 'STARTER' }),
  pro: await plan({ code: 'PRO_ANNUAL', name: 'Professional annual', billingType: 'ANNUAL', termMonths: 12, pricePaise: 59_988_00, editionCode: 'PROFESSIONAL', autoRenew: true }),
  ent: await plan({ code: 'ENT_ANNUAL_EMI', name: 'Enterprise annual, monthly instalments', billingType: 'ANNUAL_MONTHLY_INSTALMENTS', termMonths: 12, pricePaise: 2_40_000_00, editionCode: 'ENTERPRISE' }),
  trial: await plan({ code: 'TRIAL_30', name: '30-day trial', billingType: 'TRIAL', termMonths: 0, trialDays: 30, pricePaise: 0, editionCode: 'STARTER' }),
};

// ── Companies ──
let n = 0;
async function company(name, editionCode, subscription, extra = {}) {
  const ownerEmail = `owner${++n}@${name.toLowerCase().replace(/[^a-z]+/g, '')}.test`;
  const r = await P.post('/api/v1/platform/companies', {
    name, editionCode, subscription, phone: '+91 98450 0000' + n,
    registration: { legalName: `${name} Pvt Ltd`, city: extra.city ?? 'Bengaluru', state: 'Karnataka', country: 'India', contactName: `Owner of ${name}`, contactEmail: ownerEmail, industry: extra.industry ?? 'Services' },
    owner: { fullName: extra.owner ?? `${name.split(' ')[0]} Owner`, email: ownerEmail, delivery: 'temporary-password' },
  });
  return { id: r.company.id, name, ownerEmail, temp: r.owner.temporaryPassword };
}
async function ownerSession(c) {
  const O = client();
  await O.post('/api/v1/auth/login', { email: c.ownerEmail, password: c.temp, client: 'web' });
  const pw = strong();
  await O.post('/api/v1/auth/change-password', { currentPassword: c.temp, newPassword: pw });
  await O.post('/api/v1/auth/login', { email: c.ownerEmail, password: pw, client: 'web' });
  return O;
}
const assign = (c, p, startsOn, extra = {}) => P.post(`/api/v1/platform/billing/companies/${c.id}/subscriptions`, { planId: p.id, startsOn, ...extra });
const openInvoices = async (c) => (await P.get(`/api/v1/platform/billing/companies/${c.id}`)).invoices.filter((i) => i.kind === 'TAX_INVOICE' && i.outstandingPaise > 0);
async function pay(O, invoiceId, outcome) {
  const s = await O.post(`/api/v1/billing/invoices/${invoiceId}/pay`, { mode: 'checkout' });
  const done = await O.post('/api/v1/billing/payments/mock/complete', { orderId: s.orderId, outcome });
  return O.post('/api/v1/billing/payments/verify', done);
}
async function addPeople(c, O, employees) {
  for (let i = 1; i <= employees; i++) {
    await O.post('/api/v1/employees', { employeeCode: `E${String(i).padStart(3, '0')}`, delivery: 'temporary-password', fullName: `Employee ${i} ${c.name.split(' ')[0]}`, email: `e${i}.${c.ownerEmail.split('@')[1].split('.')[0]}@staff.test` }).catch((e) => console.warn('employee skipped:', e.message.slice(0, 160)));
  }
}

const year = { status: 'ACTIVE', startsOn: day(-60), durationDays: 365 };
const northwind = await company('Northwind Traders', 'PROFESSIONAL', year, { industry: 'Distribution' });
const bluepeak = await company('Bluepeak Security', 'ENTERPRISE', year, { industry: 'Security services' });
const greenfield = await company('Greenfield Farms', 'STARTER', year, { industry: 'Agriculture', city: 'Mysuru' });
const harbor = await company('Harbor Clinics', 'PROFESSIONAL', year, { industry: 'Healthcare' });
const pinnacle = await company('Pinnacle Pharma', 'PROFESSIONAL', year, { industry: 'Pharmaceuticals', city: 'Hyderabad' });
const sunrise = await company('Sunrise Retail', 'STARTER', { status: 'TRIAL', startsOn: today, durationDays: 30 }, { industry: 'Retail' });
const metro = await company('Metro Builders', 'PROFESSIONAL', { status: 'ACTIVE', startsOn: day(-360), endsOn: day(5) }, { industry: 'Construction' });
const lakeside = await company('Lakeside Hotels', 'STARTER', { status: 'ACTIVE', startsOn: day(-368), endsOn: day(-3) }, { industry: 'Hospitality', city: 'Goa' });
const orbit = await company('Orbit Media', 'STARTER', { status: 'ACTIVE', startsOn: day(-400), endsOn: day(-40) }, { industry: 'Media', city: 'Mumbai' });
const crescent = await company('Crescent Textiles', 'PROFESSIONAL', year, { industry: 'Textiles', city: 'Tiruppur' });
const quill = await company('=Quill & Co', 'STARTER', { status: 'TRIAL', startsOn: today, durationDays: 14 }, { industry: 'Stationery' }); // formula-looking name: CSV export check

// Billing subscriptions (the billing job issues what is due in the same request).
await assign(northwind, plans.pro, today);
await assign(bluepeak, plans.ent, today);
await assign(greenfield, plans.starter, day(-29)); // first month already past due → an overdue invoice
await assign(harbor, plans.pro, today);
await assign(pinnacle, plans.pro, today);
await assign(sunrise, plans.trial, today);
await assign(crescent, plans.starter, today);

// Payments through the mock gateway (owner checkout), a failure, a refund and a bank transfer.
const nwO = await ownerSession(northwind);
for (const i of await openInvoices(northwind)) await pay(nwO, i.id, 'success');
const bpO = await ownerSession(bluepeak);
for (const i of await openInvoices(bluepeak)) await pay(bpO, i.id, 'success');
const gfO = await ownerSession(greenfield);
for (const i of await openInvoices(greenfield)) await pay(gfO, i.id, 'failure').catch((e) => console.warn('failed payment:', e.message.slice(0, 200)));
const hcO = await ownerSession(harbor);
for (const i of await openInvoices(harbor)) await pay(hcO, i.id, 'success');
const harborPayment = (await P.get(`/api/v1/platform/payments/?orgId=${harbor.id}&status=CAPTURED`)).items[0];
if (harborPayment) await P.post(`/api/v1/platform/payments/${harborPayment.id}/refund`, { amountPaise: 5_000_00, reason: 'Goodwill credit for onboarding delay' });
for (const i of await openInvoices(pinnacle)) {
  await P.post('/api/v1/platform/payments/manual', { invoiceId: i.id, amountPaise: i.outstandingPaise, reference: `UTR${Date.now()}`, receivedOn: today, proofNote: 'Bank statement line checked by accounts', method: 'bank_transfer' });
}
// Employees for a few companies (growth widget).
await addPeople(northwind, nwO, 6);
await addPeople(bluepeak, bpO, 9);
await addPeople(harbor, hcO, 4);

// Suspension (platform decision).
await P.post(`/api/v1/platform/companies/${crescent.id}/status`, { status: 'SUSPENDED', reason: 'Requested by the customer while their contract is reviewed' });
await P.post('/api/v1/platform/billing/run');

const sum = (await db.query(`SELECT (SELECT count(*) FROM organizations) orgs, (SELECT count(*) FROM subscriptions) subs, (SELECT count(*) FROM invoices) invoices,
  (SELECT count(*) FROM payments) payments, (SELECT count(*) FROM payments WHERE status='FAILED') failed, (SELECT count(*) FROM refunds) refunds,
  (SELECT count(*) FROM users WHERE role='EMPLOYEE') employees`)).rows[0];
console.log('Sample data created:', sum);
await db.end();
