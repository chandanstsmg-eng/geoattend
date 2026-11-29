// One-time setup of the test actors on the e2e stack. Passwords are random and kept in state.local.json (not committed).
import crypto from 'node:crypto';
import { Client, as, env, saveState, sql, state } from './lib.mjs';

const pw = () => 'E2e-' + crypto.randomBytes(9).toString('base64url') + '9a';
const hash = (p) => {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(p, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
  return `scrypt$32768$8$3$${salt.toString('base64')}$${h.toString('base64')}`;
};
async function setPw(email, p) {
  await sql(`UPDATE users SET password_hash = $2, must_change_password = false WHERE lower(email) = lower($1)`, [email, hash(p)]);
}

const users = {};
// Platform administrator (by SQL, as the platform-ui agent did)
users.platform = { email: 'platform@e2e.test', password: pw() };
await sql(`INSERT INTO platform_admins (email, password_hash, full_name, must_change_password) VALUES ($1,$2,'E2E Platform Admin',false)
           ON CONFLICT (lower(email)) DO UPDATE SET password_hash = EXCLUDED.password_hash, must_change_password = false`, [users.platform.email, hash(users.platform.password)]);
// Company A = the seeded "Default organisation"
const A = '00000000-0000-0000-0000-000000000001';
await sql(`UPDATE organizations SET name = 'Alpha Traders (Company A)' WHERE id = $1`, [A]);
users.ownerA = { email: 'owner-a@e2e.test', password: env.ADMIN_PASSWORD };
users.employeeA = { email: 'demo.meera@example.test', password: env.DEMO_PASSWORD };

const p = new Client('platform');
await p.platformLogin(users.platform.email, users.platform.password);
async function company(name, email) {
  const ex = (await sql(`SELECT org_id FROM users WHERE lower(email) = lower($1)`, [email]))[0];
  if (ex) return ex.org_id;
  const r = await p.post('/api/v1/platform/companies', { name, editionCode: 'PROFESSIONAL', owner: { fullName: `Owner of ${name}`, email, delivery: 'temporary-password' } });
  if (r.status !== 201) throw new Error(JSON.stringify(r));
  return r.data.company.id;
}
const B = await company('Bravo Logistics (Company B)', 'owner-b@e2e.test');
const C = await company('Charlie Foods (Company C)', 'owner-c@e2e.test');
for (const k of ['ownerB', 'ownerC']) {
  users[k] = { email: k === 'ownerB' ? 'owner-b@e2e.test' : 'owner-c@e2e.test', password: pw() };
  await setPw(users[k].email, users[k].password);
}

saveState({ orgs: { A, B, C }, users });
const oa = await as('ownerA');
const site = (await sql(`SELECT id FROM workplaces WHERE org_id = $1 LIMIT 1`, [A]))[0].id;
for (const [k, access] of [['accountantA', 'ACCOUNTANT'], ['supervisorA', 'SUPERVISOR'], ['managerA', 'MANAGER']]) {
  const email = `${k.replace('A', '')}-a@e2e.test`;
  const ex = (await sql(`SELECT 1 FROM users WHERE lower(email) = lower($1)`, [email]))[0];
  if (!ex) {
    const r = await oa.post('/api/v1/team', { fullName: `${access} A`, email, access, siteIds: [site] });
    if (r.status !== 201) throw new Error(JSON.stringify(r));
  }
  users[k] = { email, password: pw() };
  await setPw(email, users[k].password);
}
saveState({ orgs: { A, B, C }, users, siteA: site });
console.log(JSON.stringify({ A, B, C, users: Object.fromEntries(Object.entries(users).map(([k, v]) => [k, v.email])) }, null, 2));
