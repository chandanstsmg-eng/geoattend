/**
 * A new company's payroll settings, written when the company is created (self sign-up, the platform console, the demo
 * company): PF on, Professional Tax on (₹200 a month above ₹25,000 gross) and TDS worked out automatically (calc.ts
 * NEW_COMPANY_SETTINGS). Companies created before these rules have no such row and keep everything off until their
 * owner changes it (payroll.service.ts getPayrollSettings). Kept apart from payroll.service.ts so sign-up does not load payroll.
 */
import { q, type Queryable } from '../../db/pool.js';
import { NEW_COMPANY_SETTINGS } from './calc.js';

export async function writeNewCompanyPayrollSettings(orgId: string, db?: Queryable) {
  const s = NEW_COMPANY_SETTINGS;
  await q(
    `INSERT INTO payroll_settings (org_id, pf_enabled, pf_employee_rate, pf_apply_wage_ceiling, pf_wage_ceiling, pf_basic_share_percent,
       esi_enabled, esi_employee_rate, esi_gross_threshold, pt_enabled, pt_monthly_amount, pt_gross_threshold, tds_mode, tds_standard_deduction)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT (org_id) DO NOTHING`,
    [orgId, s.pfEnabled, s.pfEmployeeRate, s.pfApplyWageCeiling, s.pfWageCeiling, s.pfBasicSharePercent, s.esiEnabled, s.esiEmployeeRate, s.esiGrossThreshold, s.ptEnabled, s.ptMonthlyAmount, s.ptGrossThreshold, s.tdsMode, s.tdsStandardDeduction],
    db,
  );
}
