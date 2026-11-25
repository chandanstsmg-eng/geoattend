/**
 * Income tax on salary under India's NEW tax regime (section 115BAC), FY 2025-26 onwards, and the monthly TDS that
 * spreads it over the financial year (April–March). Pure: no database, no clock.
 *
 * Annual tax on taxable income T (after the standard deduction):
 *   slabs        0–4 L nil · 4–8 L 5% · 8–12 L 10% · 12–16 L 15% · 16–20 L 20% · 20–24 L 25% · above 24 L 30%
 *   rebate 87A   T ≤ ₹12,00,000 → no tax
 *   marginal relief just above 12 L: the tax is never more than the income above ₹12,00,000
 *   surcharge    above ₹50 L 10%, above ₹1 Cr 15%, above ₹2 Cr 25% (the new regime's highest), each with marginal
 *                relief (tax + surcharge never more than the tax at the threshold + the income above it)
 *   cess         4% health and education cess on tax + surcharge
 *   rounded to the nearest rupee at the end.
 *
 * Monthly TDS (section 192, the employer's estimate):
 *   projected taxable = taxable gross already paid in approved months of the FY
 *                     + this month's gross × months left in the FY including this one − standard deduction
 *   monthly TDS       = max(0, (annual tax − TDS already deducted this FY) ÷ months left including this one), to the rupee
 * Not modelled: other income, a previous employer's salary, deductions or exemptions an employee declares (the new
 * regime allows few), the old regime, and section 288A/B rounding of income and tax to the nearest ten rupees.
 */

export const NEW_REGIME_SLABS: ReadonlyArray<{ upTo: number; rate: number }> = [
  { upTo: 400_000, rate: 0 },
  { upTo: 800_000, rate: 5 },
  { upTo: 1_200_000, rate: 10 },
  { upTo: 1_600_000, rate: 15 },
  { upTo: 2_000_000, rate: 20 },
  { upTo: 2_400_000, rate: 25 },
  { upTo: Infinity, rate: 30 },
];
/** Section 87A: no tax up to this taxable income (new regime, FY 2025-26). */
export const REBATE_LIMIT = 1_200_000;
export const CESS_PERCENT = 4;
export const STANDARD_DEDUCTION_DEFAULT = 75_000;
/** Surcharge thresholds and rates of the new regime (capped at 25%). */
const SURCHARGE: ReadonlyArray<{ above: number; rate: number }> = [
  { above: 20_000_000, rate: 25 },
  { above: 10_000_000, rate: 15 },
  { above: 5_000_000, rate: 10 },
];

/** Tax by the slabs alone (no rebate, relief, surcharge or cess). */
export function slabTax(taxable: number) {
  let tax = 0;
  let from = 0;
  for (const s of NEW_REGIME_SLABS) {
    if (taxable <= from) break;
    tax += ((Math.min(taxable, s.upTo) - from) * s.rate) / 100;
    from = s.upTo;
  }
  return tax;
}

/** Slab tax after the 87A rebate and the marginal relief just above it. */
function taxAfterRebate(taxable: number) {
  if (taxable <= REBATE_LIMIT) return 0;
  return Math.min(slabTax(taxable), taxable - REBATE_LIMIT);
}

/** Tax + surcharge at `income`, with marginal relief on the surcharge. */
function withSurcharge(income: number): { tax: number; surcharge: number } {
  const tax = taxAfterRebate(income);
  const band = SURCHARGE.find((b) => income > b.above);
  if (!band) return { tax, surcharge: 0 };
  const atThreshold = withSurcharge(band.above);
  const most = atThreshold.tax + atThreshold.surcharge + (income - band.above);
  return { tax, surcharge: Math.max(0, Math.min((tax * band.rate) / 100, most - tax)) };
}

export interface AnnualTax {
  taxable: number;
  /** Tax by the slabs alone. */
  slabTax: number;
  /** What the 87A rebate or the marginal relief took off the slab tax. */
  rebate: number;
  surcharge: number;
  cess: number;
  /** Tax + surcharge + cess, to the rupee. */
  total: number;
}

/** Annual income tax on `taxable` (already after the standard deduction), new regime. */
export function incomeTaxNewRegime(taxable: number): AnnualTax {
  const t = Math.max(0, taxable);
  const slab = slabTax(t);
  const { tax, surcharge } = withSurcharge(t);
  const cess = ((tax + surcharge) * CESS_PERCENT) / 100;
  const round2 = (n: number) => Math.round(n * 100) / 100;
  return { taxable: round2(t), slabTax: round2(slab), rebate: round2(slab - tax), surcharge: round2(surcharge), cess: round2(cess), total: Math.round(tax + surcharge + cess) };
}

/** Months of the financial year left from `month` (YYYY-MM), counting it: April → 12, November → 5, March → 1. */
export const fyMonthsLeft = (month: string) => {
  const m = Number(month.slice(5, 7));
  return m >= 4 ? 16 - m : 4 - m;
};
/** The first month of the financial year `month` is in: "2026-11" → "2026-04", "2027-02" → "2026-04". */
export const fyStartMonth = (month: string) => {
  const y = Number(month.slice(0, 4));
  return `${Number(month.slice(5, 7)) >= 4 ? y : y - 1}-04`;
};
/** "2026-27" */
export const fyLabelOf = (month: string) => {
  const start = Number(fyStartMonth(month).slice(0, 4));
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
};

/** What the approved months of the financial year before this one paid and withheld (frozen payslips). */
export interface TaxYearToDate {
  /** Gross (taxable: reimbursements are never in gross) of approved months of the FY before this month. */
  taxableGross: number;
  /** TDS withheld in those months. */
  tds: number;
  /** How many approved months that is. */
  months: number;
}
export const NO_TAX_YEAR_TO_DATE: TaxYearToDate = { taxableGross: 0, tds: 0, months: 0 };

export interface MonthlyTds {
  fy: string;
  monthsLeft: number;
  grossToDate: number;
  tdsToDate: number;
  monthGross: number;
  /** grossToDate + monthGross × monthsLeft */
  projectedGross: number;
  standardDeduction: number;
  /** projectedGross − standardDeduction (not below 0) */
  projectedTaxable: number;
  annual: AnnualTax;
  /** TDS this month (before the cap at the month's gross). */
  monthly: number;
}

/** This month's TDS: the projected year's tax, less what was already withheld, over the months left. */
export function monthlyTds(month: string, monthGross: number, ytd: TaxYearToDate, standardDeduction: number): MonthlyTds {
  const monthsLeft = fyMonthsLeft(month);
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const projectedGross = round2(ytd.taxableGross + Math.max(0, monthGross) * monthsLeft);
  const projectedTaxable = round2(Math.max(0, projectedGross - standardDeduction));
  const annual = incomeTaxNewRegime(projectedTaxable);
  const monthly = Math.max(0, Math.round((annual.total - ytd.tds) / monthsLeft));
  return { fy: fyLabelOf(month), monthsLeft, grossToDate: round2(ytd.taxableGross), tdsToDate: round2(ytd.tds), monthGross: round2(monthGross), projectedGross, standardDeduction, projectedTaxable, annual, monthly };
}
