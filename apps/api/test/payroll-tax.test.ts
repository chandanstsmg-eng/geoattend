/**
 * Income tax, new regime FY 2025-26 (tax.ts): slabs, the 87A rebate up to ₹12 lakh, marginal relief just above it,
 * surcharge with its relief, 4% cess, and the monthly TDS spread over the financial year. Pure: no database.
 */
import { describe, expect, it } from 'vitest';
import { fyLabelOf, fyMonthsLeft, fyStartMonth, incomeTaxNewRegime, monthlyTds, NO_TAX_YEAR_TO_DATE, slabTax } from '../src/modules/payroll/tax.js';

describe('annual income tax, new regime', () => {
  it('is nil up to ₹12,00,000 (section 87A rebate)', () => {
    expect(incomeTaxNewRegime(0).total).toBe(0);
    expect(incomeTaxNewRegime(400_000).total).toBe(0);
    expect(incomeTaxNewRegime(1_200_000)).toEqual({ taxable: 1_200_000, slabTax: 60_000, rebate: 60_000, surcharge: 0, cess: 0, total: 0 });
  });

  it('applies the slabs', () => {
    expect(slabTax(400_000)).toBe(0);
    expect(slabTax(800_000)).toBe(20_000);
    expect(slabTax(1_200_000)).toBe(60_000);
    expect(slabTax(1_300_000)).toBe(75_000); // 20,000 + 40,000 + 15% of 1,00,000
    expect(slabTax(1_600_000)).toBe(120_000);
    expect(slabTax(2_000_000)).toBe(200_000);
    expect(slabTax(2_400_000)).toBe(300_000);
    expect(slabTax(3_000_000)).toBe(480_000); // + 30% of 6,00,000
  });

  it('adds 4% cess (13 L, 16 L, 24 L)', () => {
    // 13 L: slab 75,000; income above 12 L is 1,00,000, so no relief; + cess 3,000.
    expect(incomeTaxNewRegime(1_300_000)).toEqual({ taxable: 1_300_000, slabTax: 75_000, rebate: 0, surcharge: 0, cess: 3_000, total: 78_000 });
    expect(incomeTaxNewRegime(1_600_000)).toMatchObject({ slabTax: 120_000, cess: 4_800, total: 124_800 });
    expect(incomeTaxNewRegime(2_400_000)).toMatchObject({ slabTax: 300_000, cess: 12_000, total: 312_000 });
  });

  it('gives marginal relief just above ₹12 lakh: tax never more than the income above it', () => {
    // 12,10,000: slab 61,500, but only 10,000 above 12 L → 10,000 + cess 400.
    expect(incomeTaxNewRegime(1_210_000)).toEqual({ taxable: 1_210_000, slabTax: 61_500, rebate: 51_500, surcharge: 0, cess: 400, total: 10_400 });
    expect(incomeTaxNewRegime(1_200_001).total).toBe(1);
    // Relief ends where 60,000 + 15% of x = x, i.e. x ≈ 70,588.
    expect(incomeTaxNewRegime(1_270_000).total).toBe(Math.round(70_000 * 1.04));
    expect(incomeTaxNewRegime(1_271_000)).toMatchObject({ slabTax: 70_650, rebate: 0 });
  });

  it('adds surcharge above ₹50 lakh with its marginal relief', () => {
    // 60 L: slab 3,00,000 + 30% of 36 L = 13,80,000; surcharge 10% = 1,38,000; cess 4% of 15,18,000 = 60,720.
    expect(incomeTaxNewRegime(6_000_000)).toMatchObject({ slabTax: 1_380_000, surcharge: 138_000, cess: 60_720, total: 1_578_720 });
    // 50,10,000: tax 10,83,000; 10% would be 1,08,300, but tax + surcharge may exceed the tax at 50 L (10,80,000) by 10,000 only.
    expect(incomeTaxNewRegime(5_010_000)).toMatchObject({ slabTax: 1_083_000, surcharge: 7_000 });
    expect(incomeTaxNewRegime(5_000_000).surcharge).toBe(0);
  });
});

describe('financial year', () => {
  it('counts the months left including this one, April to March', () => {
    expect(['2026-04', '2026-09', '2026-11', '2026-12', '2027-01', '2027-03'].map(fyMonthsLeft)).toEqual([12, 7, 5, 4, 3, 1]);
    expect(fyStartMonth('2026-11')).toBe('2026-04');
    expect(fyStartMonth('2027-02')).toBe('2026-04');
    expect(fyStartMonth('2026-04')).toBe('2026-04');
    expect(fyLabelOf('2027-03')).toBe('2026-27');
  });
});

describe('monthly TDS', () => {
  it('is nil when the projected taxable income is not above ₹12 lakh', () => {
    // ₹1,00,000 a month from April: 12,00,000 − 75,000 = 11,25,000.
    const t = monthlyTds('2026-04', 100_000, NO_TAX_YEAR_TO_DATE, 75_000);
    expect(t).toMatchObject({ fy: '2026-27', monthsLeft: 12, projectedGross: 1_200_000, projectedTaxable: 1_125_000, monthly: 0 });
    expect(t.annual.total).toBe(0);
  });

  it('spreads the year’s tax over the months left', () => {
    // ₹1,50,000 a month from April: 18,00,000 − 75,000 = 17,25,000 → slab 1,20,000 + 20% of 1,25,000 = 1,45,000; + cess = 1,50,800.
    const april = monthlyTds('2026-04', 150_000, NO_TAX_YEAR_TO_DATE, 75_000);
    expect(april).toMatchObject({ projectedTaxable: 1_725_000, monthly: Math.round(150_800 / 12) });
    expect(april.annual).toMatchObject({ slabTax: 145_000, cess: 5_800, total: 150_800 });
    // November with seven approved months (10,50,000 paid, 87,969 withheld): same projection, the rest over 5 months.
    const nov = monthlyTds('2026-11', 150_000, { taxableGross: 1_050_000, tds: 87_969, months: 7 }, 75_000);
    expect(nov).toMatchObject({ monthsLeft: 5, grossToDate: 1_050_000, tdsToDate: 87_969, projectedGross: 1_800_000, projectedTaxable: 1_725_000 });
    expect(nov.monthly).toBe(Math.round((150_800 - 87_969) / 5));
  });

  it('catches up when nothing was withheld earlier, and never goes negative', () => {
    // A raise in November: 7 months at 80,000 already paid, no TDS; now 1,50,000 a month.
    const raise = monthlyTds('2026-11', 150_000, { taxableGross: 560_000, tds: 0, months: 7 }, 75_000);
    expect(raise.projectedTaxable).toBe(560_000 + 750_000 - 75_000);
    // 12,35,000: slab 65,250, marginal relief keeps it to the 35,000 above 12 L; + cess 1,400.
    expect(raise.annual).toMatchObject({ slabTax: 65_250, rebate: 30_250, total: 36_400 });
    expect(raise.monthly).toBe(Math.round(36_400 / 5));
    // Over-withheld (a pay cut): nothing more this month.
    expect(monthlyTds('2027-03', 10_000, { taxableGross: 1_650_000, tds: 200_000, months: 11 }, 75_000).monthly).toBe(0);
  });
});
