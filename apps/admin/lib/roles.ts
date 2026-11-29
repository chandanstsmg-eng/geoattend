/**
 * Who may open which dashboard page. Pure (no React), so lib/roles.test.ts checks it; the sidebar and
 * the page gate in app/(dash)/layout.tsx both read it, so a hidden menu item is also a closed page.
 *
 * The API decides in the end; this only keeps people from landing on screens whose every request fails.
 */

export type AdminRole = 'OWNER' | 'MANAGER' | 'SUPERVISOR' | 'ACCOUNTANT';

export const ROLE_LABEL: Record<AdminRole, string> = { OWNER: 'Owner', MANAGER: 'Manager', SUPERVISOR: 'Supervisor', ACCOUNTANT: 'Accountant' };

/** What each role is for, as shown when choosing one. */
export const ROLE_HINT: Record<AdminRole, string> = {
  OWNER: 'Owner — everything, and the only one who approves payroll',
  MANAGER: 'Manager — their workplaces, all employees there, above supervisors',
  SUPERVISOR: 'Supervisor — their workplaces only',
  ACCOUNTANT: 'Accountant — pay matters only, whole company',
};

/** Roles that work on chosen workplaces (and so need the workplace picker). */
export const SITE_ROLES: readonly AdminRole[] = ['MANAGER', 'SUPERVISOR'];
export const needsSites = (r: string | null | undefined) => SITE_ROLES.includes(r as AdminRole);

/** A role as sent by the API; anything unknown is read as the narrowest role, never as owner. */
export function asRole(r: string | null | undefined): AdminRole {
  return r === 'OWNER' || r === 'MANAGER' || r === 'SUPERVISOR' || r === 'ACCOUNTANT' ? r : 'SUPERVISOR';
}

export const roleLabel = (r: string | null | undefined) => ROLE_LABEL[asRole(r)];

/** Owners and accountants handle pay identity (PF, UAN, bank…) and payroll settings. */
export const canSeePay = (r: AdminRole) => r === 'OWNER' || r === 'ACCOUNTANT';

const ALL: readonly AdminRole[] = ['OWNER', 'MANAGER', 'SUPERVISOR', 'ACCOUNTANT'];
const OPS: readonly AdminRole[] = ['OWNER', 'MANAGER', 'SUPERVISOR'];
const OWNER: readonly AdminRole[] = ['OWNER'];
const PAY: readonly AdminRole[] = ['OWNER', 'ACCOUNTANT'];

/**
 * Pages and who may open them. The longest matching prefix wins, so /payroll/payslip/… follows /payroll
 * and /reports/employee-month can differ from /reports. A page not listed is for operations roles
 * (owner, manager, supervisor): an accountant sees only what is listed for them.
 */
const PAGES: Record<string, readonly AdminRole[]> = {
  '/': OPS,
  '/map': OPS,
  '/accountant': PAY,
  '/employees': ALL,
  '/team': OWNER,
  '/workplaces': OWNER,
  '/shifts': OWNER,
  '/settings': OWNER,
  '/audit': OWNER,
  '/operations': OWNER,
  '/demo': OWNER,
  '/payroll': PAY,
  '/payroll/reports': PAY,
  // Advances and loans: each role acts at its own step of the approval chain (supervisor → manager → accountant).
  '/loans': ALL,
  '/reports': ALL,
  '/reports/employee-month': OPS,
  '/notifications': ALL,
  '/privacy': ALL,
  // Company billing: the owner pays; the accountant sees invoices and payments read-only (the API agrees).
  '/billing': PAY,
  '/account': ALL,
};

const matches = (href: string, path: string) => (href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`));

/** The roles allowed on a path (longest listed prefix; unlisted pages: operations roles). */
export function pageRoles(path: string): readonly AdminRole[] {
  const hit = Object.keys(PAGES)
    .filter((h) => matches(h, path))
    .sort((a, b) => b.length - a.length)[0];
  return hit ? PAGES[hit]! : OPS;
}

export const canOpen = (role: AdminRole, path: string) => pageRoles(path).includes(role);

/** Where a role starts: the accountant has their own dashboard instead of the attendance overview. */
export const homeFor = (role: AdminRole) => (role === 'ACCOUNTANT' ? '/accountant' : '/');
