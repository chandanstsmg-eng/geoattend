import { describe, expect, it } from 'vitest';
import { calculatePay, daysIn, rupee, NEW_COMPANY_SETTINGS, SETTINGS_NOT_SAVED, STATUTORY_OFF, EMPLOYEE_STATUTORY_DEFAULT, type StatutorySettings } from '../src/modules/payroll/calc.js';

const none = { advance: 0, bonus: 0, allowance: 0, deduction: 0 };
const month = (o: Partial<Parameters<typeof calculatePay>[1]> = {}) => ({
  daysInMonth: 30, scheduled: 26, present: 26, paidLeave: 0, unpaidLeave: 0, holidays: 0, absent: 0, workedMinutes: 26 * 480, overtimeMinutes: 0, ...o,
});

describe('payroll calculation', () => {
  it('pays a full monthly salary when nobody is absent', () => {
    const p = calculatePay({ payType: 'MONTHLY', amount: 15000, otMultiplier: 1, hoursPerDay: 8 }, month(), none);
    expect(p.net).toBe(15000);
    expect(p.payableDays).toBe(30);
  });

  it('cuts one day of pay per absent or unpaid-leave day, not for paid leave or holidays', () => {
    const p = calculatePay({ payType: 'MONTHLY', amount: 15000, otMultiplier: 1, hoursPerDay: 8 }, month({ present: 22, absent: 2, unpaidLeave: 1, paidLeave: 1, holidays: 1 }), none);
    expect(p.lossOfPayDays).toBe(3);
    expect(p.lossOfPay).toBe(1500); // 15000 / 30 × 3
    expect(p.net).toBe(13500);
  });

  it('pays overtime at the hourly equivalent times the multiplier', () => {
    // 15000 / (30 × 8) = 62.5 per hour; 3 h × 62.5 × 2 = 375
    const p = calculatePay({ payType: 'MONTHLY', amount: 15000, otMultiplier: 2, hoursPerDay: 8 }, month({ overtimeMinutes: 180 }), none);
    expect(p.overtimePay).toBe(375);
    expect(p.net).toBe(15375);
  });

  it('pays daily wages for days present plus paid leave', () => {
    const p = calculatePay({ payType: 'DAILY', amount: 600, otMultiplier: 1, hoursPerDay: 8 }, month({ present: 20, paidLeave: 1.5, absent: 4 }), none);
    expect(p.payableDays).toBe(21.5);
    expect(p.net).toBe(12900);
  });

  it('pays hourly staff for hours worked', () => {
    const p = calculatePay({ payType: 'HOURLY', amount: 100, otMultiplier: 1.5, hoursPerDay: 8 }, month({ workedMinutes: 90 * 60, overtimeMinutes: 60 }), none);
    expect(p.basic).toBe(9000);
    expect(p.overtimePay).toBe(150);
    expect(p.net).toBe(9150);
  });

  it('adds bonuses, subtracts advances, and never pays below zero', () => {
    const p = calculatePay({ payType: 'MONTHLY', amount: 10000, otMultiplier: 1, hoursPerDay: 8 }, month(), { advance: 3000, bonus: 500, allowance: 200, deduction: 100 });
    expect(p.net).toBe(7600);
    const q = calculatePay({ payType: 'DAILY', amount: 500, otMultiplier: 1, hoursPerDay: 8 }, month({ present: 2 }), { ...none, advance: 5000 });
    expect(q.net).toBe(0);
    expect(q.carryForward).toBe(4000);
  });

  it('reports the shortfall when deductions exceed earnings, including what was carried in', () => {
    const p = calculatePay({ payType: 'MONTHLY', amount: 10000, otMultiplier: 1, hoursPerDay: 8 }, month(), { ...none, advance: 8000, carriedForward: 3000 });
    expect(p.carriedForwardIn).toBe(3000);
    expect(p.deductions).toBe(11000);
    expect(p.net).toBe(0);
    expect(p.carryForward).toBe(1000);
  });

  it('knows the length of each month', () => {
    expect(daysIn('2026-02')).toBe(28);
    expect(daysIn('2028-02')).toBe(29);
    expect(daysIn('2026-10')).toBe(31);
  });
});

describe('statutory deductions (configurable; not filed returns)', () => {
  const ALL: StatutorySettings = { ...STATUTORY_OFF, pfEnabled: true, esiEnabled: true, ptEnabled: true };
  const emp = (o: Partial<typeof EMPLOYEE_STATUTORY_DEFAULT> = {}) => ({ ...EMPLOYEE_STATUTORY_DEFAULT, ...o });
  const monthly = (amount: number) => ({ payType: 'MONTHLY' as const, amount, otMultiplier: 1, hoursPerDay: 8 });

  it('are all off by default, with the documented defaults', () => {
    expect(STATUTORY_OFF).toEqual({
      pfEnabled: false, pfEmployeeRate: 12, pfApplyWageCeiling: true, pfWageCeiling: 15000, pfBasicSharePercent: 50,
      esiEnabled: false, esiEmployeeRate: 0.75, esiGrossThreshold: 21000, ptEnabled: false, ptMonthlyAmount: 200,
      // As before the client's rules: PT on everyone with earnings when turned on, TDS typed per employee.
      ptGrossThreshold: 0, tdsMode: 'MANUAL', tdsStandardDeduction: 75000,
    });
    expect(EMPLOYEE_STATUTORY_DEFAULT).toEqual({ pfOptOut: false, esiOptOut: false, ptOptOut: false, tdsMonthly: 0, tdsManual: false, basicMonthly: null });
  });

  it('change nothing while off: the same result as before statutory deductions existed', () => {
    const cases: Array<Parameters<typeof calculatePay>> = [
      [monthly(15000), month({ present: 22, absent: 2, unpaidLeave: 1, paidLeave: 1, holidays: 1 }), none],
      [{ payType: 'MONTHLY', amount: 15000, otMultiplier: 2, hoursPerDay: 8 }, month({ overtimeMinutes: 180 }), none],
      [{ payType: 'DAILY', amount: 600, otMultiplier: 1, hoursPerDay: 8 }, month({ present: 20, paidLeave: 1.5, absent: 4 }), none],
      [{ payType: 'HOURLY', amount: 100, otMultiplier: 1.5, hoursPerDay: 8 }, month({ workedMinutes: 90 * 60, overtimeMinutes: 60 }), none],
      [monthly(10000), month(), { advance: 3000, bonus: 500, allowance: 200, deduction: 100 }],
    ];
    for (const [pay, a, adj] of cases) {
      const before = calculatePay(pay, a, adj);
      expect(calculatePay(pay, a, adj, STATUTORY_OFF, emp())).toEqual(before);
      // Opt-outs and a separate basic have no effect while the company has the deductions off.
      expect(calculatePay(pay, a, adj, STATUTORY_OFF, emp({ pfOptOut: true, basicMonthly: 5000 })).net).toBe(before.net);
      expect(before).toMatchObject({ pf: 0, esi: 0, professionalTax: 0, tds: 0, statutoryTotal: 0 });
      expect(before.statutory.pf.reason).toBe('COMPANY_OFF');
    }
    // The figures pinned by the tests above are unchanged.
    expect(calculatePay(...cases[0]!).net).toBe(13500);
    expect(calculatePay(...cases[4]!).net).toBe(7600);
  });

  it('takes PF on the basic share of base pay, ESI on gross and a fixed Professional Tax', () => {
    const p = calculatePay(monthly(20000), month(), none, ALL, emp());
    expect(p.statutory.pf).toMatchObject({ applied: true, wages: 10000, rate: 12 });
    expect(p).toMatchObject({ gross: 20000, pf: 1200, esi: 150, professionalTax: 200, tds: 0, statutoryTotal: 1550, deductions: 1550, net: 18450 });
  });

  it('caps PF wages at the ceiling when that is on, and not when it is off', () => {
    expect(calculatePay(monthly(40000), month(), none, ALL, emp())).toMatchObject({ pf: 1800, esi: 0 });
    expect(calculatePay(monthly(40000), month(), none, ALL, emp()).statutory.pf.wages).toBe(15000);
    expect(calculatePay(monthly(40000), month(), none, { ...ALL, pfApplyWageCeiling: false }, emp()).pf).toBe(2400);
    expect(calculatePay(monthly(40000), month(), none, { ...ALL, pfWageCeiling: 25000 }, emp()).pf).toBe(2400);
  });

  it('skips ESI above the gross threshold and takes it at the threshold', () => {
    const above = calculatePay(monthly(40000), month(), none, ALL, emp());
    expect(above.statutory.esi).toMatchObject({ applied: false, reason: 'ABOVE_THRESHOLD' });
    const at = calculatePay(monthly(21000), month(), none, ALL, emp());
    expect(at.esi).toBe(158); // 157.50 rounds up
    expect(calculatePay(monthly(21001), month(), none, ALL, emp()).esi).toBe(0);
    expect(calculatePay(monthly(40000), month(), none, { ...ALL, esiGrossThreshold: 50000 }, emp()).esi).toBe(300);
  });

  it('uses a separate monthly basic for PF wages, prorated with loss of pay', () => {
    expect(calculatePay(monthly(30000), month(), none, ALL, emp({ basicMonthly: 12000 })).pf).toBe(1440);
    const lop = calculatePay(monthly(30000), month({ absent: 3 }), none, ALL, emp({ basicMonthly: 12000 }));
    expect(lop.baseEarned).toBe(27000);
    expect(lop.statutory.pf.wages).toBe(10800);
    expect(lop.pf).toBe(1296);
  });

  it('works out PF and ESI after loss of pay', () => {
    const p = calculatePay(monthly(20000), month({ absent: 2, unpaidLeave: 1 }), none, ALL, emp());
    expect(p.lossOfPay).toBe(2000);
    expect(p.statutory.pf.wages).toBe(9000);
    expect(p).toMatchObject({ pf: 1080, esi: 135, professionalTax: 200, net: 18000 - 1415 });
  });

  it('honours each per-employee opt-out on its own', () => {
    const all = calculatePay(monthly(20000), month(), none, ALL, emp({ pfOptOut: true, esiOptOut: true, ptOptOut: true }));
    expect(all).toMatchObject({ pf: 0, esi: 0, professionalTax: 0, net: 20000 });
    expect(all.statutory.pf.reason).toBe('OPTED_OUT');
    expect(calculatePay(monthly(20000), month(), none, ALL, emp({ pfOptOut: true }))).toMatchObject({ pf: 0, esi: 150, professionalTax: 200 });
    expect(calculatePay(monthly(20000), month(), none, ALL, emp({ esiOptOut: true }))).toMatchObject({ pf: 1200, esi: 0, professionalTax: 200 });
    expect(calculatePay(monthly(20000), month(), none, ALL, emp({ ptOptOut: true }))).toMatchObject({ pf: 1200, esi: 150, professionalTax: 0 });
  });

  it('applies to daily wages, leaving overtime out of PF wages but in ESI', () => {
    const daily = { payType: 'DAILY' as const, amount: 600, otMultiplier: 1.5, hoursPerDay: 8 };
    const p = calculatePay(daily, month({ present: 20, overtimeMinutes: 120 }), none, ALL, emp());
    expect(p).toMatchObject({ baseEarned: 12000, overtimePay: 225, gross: 12225, pf: 720, esi: 92, professionalTax: 200 });
    expect(p.net).toBe(12225 - 720 - 92 - 200);
  });

  it('applies to hourly pay', () => {
    const p = calculatePay({ payType: 'HOURLY', amount: 100, otMultiplier: 1, hoursPerDay: 8 }, month({ workedMinutes: 90 * 60 }), none, ALL, emp());
    expect(p).toMatchObject({ gross: 9000, pf: 540, esi: 68, professionalTax: 200, net: 8192 });
    // A separate basic is for monthly salaries only: hourly pay keeps the basic share.
    expect(calculatePay({ payType: 'HOURLY', amount: 100, otMultiplier: 1, hoursPerDay: 8 }, month({ workedMinutes: 90 * 60 }), none, ALL, emp({ basicMonthly: 1000 })).pf).toBe(540);
  });

  it('takes the TDS entered for the employee, whatever the company settings', () => {
    expect(calculatePay(monthly(50000), month(), none, STATUTORY_OFF, emp({ tdsMonthly: 2500 }))).toMatchObject({ tds: 2500, net: 47500 });
    expect(calculatePay(monthly(50000), month(), none, ALL, emp({ tdsMonthly: 2500 }))).toMatchObject({ pf: 1800, esi: 0, professionalTax: 200, tds: 2500, net: 45500 });
  });

  it('takes nothing statutory in a month without earnings', () => {
    const daily = { payType: 'DAILY' as const, amount: 600, otMultiplier: 1, hoursPerDay: 8 };
    const p = calculatePay(daily, month({ present: 0, absent: 26 }), none, ALL, emp({ tdsMonthly: 500 }));
    expect(p).toMatchObject({ gross: 0, pf: 0, esi: 0, professionalTax: 0, tds: 0, net: 0, carryForward: 0 });
    expect(p.statutory.tds.reason).toBe('NO_EARNINGS');
    expect(calculatePay(daily, month({ present: 0 }), { ...none, advance: 1000 }, ALL, emp()).carryForward).toBe(1000);
    // A whole month of loss of pay is no earnings either.
    expect(calculatePay(monthly(20000), month({ absent: 30 }), none, ALL, emp()).statutoryTotal).toBe(0);
  });

  it('caps statutory deductions at gross in the order PF, ESI, PT, TDS and never carries them forward', () => {
    const daily = { payType: 'DAILY' as const, amount: 500, otMultiplier: 1, hoursPerDay: 8 };
    const p = calculatePay(daily, month({ present: 1 }), none, ALL, emp({ tdsMonthly: 400 }));
    expect(p).toMatchObject({ gross: 500, pf: 30, esi: 4, professionalTax: 200, tds: 266, statutoryTotal: 500, deductions: 500, net: 0, carryForward: 0 });
    expect(p.statutory.tds).toMatchObject({ applied: true, due: 400, capped: true });
    expect(p.statutory.professionalTax).toMatchObject({ due: 200, capped: false });
  });

  it('never takes PF wages above the base pay earned (a basic above the salary)', () => {
    const p = calculatePay(monthly(20000), month(), none, { ...ALL, pfApplyWageCeiling: false }, emp({ basicMonthly: 30000 }));
    expect(p.statutory.pf.wages).toBe(20000);
    expect(p.pf).toBe(2400);
  });

  it('probe: ₹100 daily wage, one day present, only PT (₹200) and TDS (₹1,000) on', () => {
    const daily = { payType: 'DAILY' as const, amount: 100, otMultiplier: 1, hoursPerDay: 8 };
    const p = calculatePay(daily, month({ present: 1 }), none, { ...STATUTORY_OFF, ptEnabled: true }, emp({ tdsMonthly: 1000 }));
    expect(p).toMatchObject({ gross: 100, pf: 0, esi: 0, professionalTax: 100, tds: 0, statutoryTotal: 100, net: 0, carryForward: 0 });
    expect(p.statutory.professionalTax).toMatchObject({ due: 200, capped: true });
    expect(p.statutory.tds).toMatchObject({ due: 1000, capped: true });
    // With PF and ESI on too they come first: PF 6, ESI 1 (0.75), then PT 93, TDS 0.
    const all = calculatePay(daily, month({ present: 1 }), none, ALL, emp({ tdsMonthly: 1000 }));
    expect(all).toMatchObject({ pf: 6, esi: 1, professionalTax: 93, tds: 0, net: 0, carryForward: 0 });
  });

  it('takes advances after statutory and carries forward only their shortfall', () => {
    const daily = { payType: 'DAILY' as const, amount: 500, otMultiplier: 1, hoursPerDay: 8 };
    const p = calculatePay(daily, month({ present: 1 }), { ...none, advance: 300, deduction: 50 }, ALL, emp({ tdsMonthly: 100 }));
    // Statutory 30 + 4 + 200 + 100 = 334 fits in 500; the advance and deduction (350) find 166 left.
    expect(p).toMatchObject({ pf: 30, esi: 4, professionalTax: 200, tds: 100, statutoryTotal: 334, net: 0, carryForward: 184 });
    const carried = calculatePay(daily, month({ present: 1 }), { ...none, carriedForward: 1000 }, ALL, emp());
    expect(carried).toMatchObject({ statutoryTotal: 234, net: 0, carryForward: 734 });
  });

  it('rounds each deduction to the nearest rupee, half up, without floating-point slips', () => {
    expect([rupee(112.5), rupee(112.49), rupee(0.0075 * 15100), rupee(1.005 * 100), rupee(0)]).toEqual([113, 112, 113, 101, 0]);
    expect(calculatePay(monthly(15100), month(), none, ALL, emp()).esi).toBe(113); // 113.25
    expect(calculatePay(monthly(15125), month(), { ...none }, { ...ALL, pfApplyWageCeiling: false }, emp()).pf).toBe(908); // 907.50
  });

  it('works the documented example payslip end to end', () => {
    // ₹20,000 a month, 30-day month, 2 days loss of pay, 4 h overtime at 1.5×, ₹1,000 bonus, ₹2,000 advance,
    // ₹500 TDS, PF / ESI / PT on with the defaults (docs/STATUS.md and API-CONTRACT-PAY.md quote these numbers).
    const p = calculatePay(
      { payType: 'MONTHLY', amount: 20000, otMultiplier: 1.5, hoursPerDay: 8 },
      month({ absent: 2, overtimeMinutes: 240 }),
      { ...none, bonus: 1000, advance: 2000 },
      ALL,
      emp({ tdsMonthly: 500 }),
    );
    expect(p).toMatchObject({
      basic: 20000, lossOfPayDays: 2, lossOfPay: 1333.33, baseEarned: 18666.67, overtimePay: 500, gross: 20166.67,
      pf: 1120, esi: 151, professionalTax: 200, tds: 500, statutoryTotal: 1971, deductions: 3971, net: 16196, carryForward: 0,
    });
    expect(p.statutory.pf).toMatchObject({ applied: true, wages: 9333.33, rate: 12, ceiling: 15000 });
  });
});

describe("the client's statutory rules (PT above ₹25,000, automatic TDS above ₹12 lakh)", () => {
  const emp = (o: Partial<typeof EMPLOYEE_STATUTORY_DEFAULT> = {}) => ({ ...EMPLOYEE_STATUTORY_DEFAULT, ...o });
  const monthly = (amount: number) => ({ payType: 'MONTHLY' as const, amount, otMultiplier: 1, hoursPerDay: 8 });
  const NEW = NEW_COMPANY_SETTINGS;

  it('gives a new company PF and PT (₹200 above ₹25,000) on and TDS automatic', () => {
    expect(NEW).toEqual({ ...STATUTORY_OFF, pfEnabled: true, ptEnabled: true, ptGrossThreshold: 25000, tdsMode: 'AUTO' });
    expect(SETTINGS_NOT_SAVED).toEqual({ ...STATUTORY_OFF, ptGrossThreshold: 25000 });
  });

  it('takes PT only when the month’s gross is above the threshold', () => {
    const at = calculatePay(monthly(25000), month(), none, NEW, emp(), { month: '2026-11' });
    expect(at.professionalTax).toBe(0);
    expect(at.statutory.professionalTax).toMatchObject({ applied: false, reason: 'BELOW_THRESHOLD', threshold: 25000, amount: 200 });
    expect(calculatePay(monthly(25001), month(), none, NEW, emp(), { month: '2026-11' }).professionalTax).toBe(200);
    // Gross, not the salary rate: overtime or a bonus can lift a month above it, loss of pay below it.
    expect(calculatePay(monthly(24000), month(), { ...none, bonus: 2000 }, NEW, emp(), { month: '2026-11' }).professionalTax).toBe(200);
    expect(calculatePay(monthly(26000), month({ absent: 3 }), none, NEW, emp(), { month: '2026-11' }).professionalTax).toBe(0); // 23,400
    // Reimbursements are not gross.
    expect(calculatePay(monthly(25000), month(), { ...none, reimbursement: 5000 }, NEW, emp(), { month: '2026-11' }).professionalTax).toBe(0);
    // Threshold 0 (settings saved before the rule): everyone with earnings, as before.
    expect(calculatePay(monthly(10000), month(), none, { ...STATUTORY_OFF, ptEnabled: true }, emp()).professionalTax).toBe(200);
    expect(calculatePay(monthly(33000), month(), none, NEW, emp({ ptOptOut: true }), { month: '2026-11' }).statutory.professionalTax.reason).toBe('OPTED_OUT');
  });

  it('works the ₹33,000 example: PF on ₹15,000 (capped), PT ₹200, no TDS', () => {
    const p = calculatePay(monthly(33000), month(), none, NEW, emp(), { month: '2026-11' });
    expect(p).toMatchObject({ gross: 33000, pf: 1800, esi: 0, professionalTax: 200, tds: 0, net: 31000 });
    expect(p.statutory.pf).toMatchObject({ applied: true, source: 'BASIC_SHARE', basicShare: 50, wagesBeforeCeiling: 16500, wages: 15000, ceilingApplied: true, rate: 12 });
    // 33,000 × 5 months − 75,000 = 90,000 (no approved months yet this year): far below ₹12 lakh.
    expect(p.statutory.tds).toMatchObject({ applied: false, reason: 'BELOW_THRESHOLD', mode: 'AUTO' });
    expect(p.statutory.tds.basis).toMatchObject({ monthsLeft: 5, projectedGross: 165000, projectedTaxable: 90000, monthly: 0 });
    // With a separate basic of ₹12,000: PF wages 12,000, no ceiling.
    expect(calculatePay(monthly(33000), month(), none, NEW, emp({ basicMonthly: 12000 }), { month: '2026-11' }).statutory.pf).toMatchObject({ source: 'BASIC', wages: 12000, ceilingApplied: false });
    expect(calculatePay(monthly(33000), month(), none, NEW, emp({ pfOptOut: true }), { month: '2026-11' }).statutory.pf).toMatchObject({ applied: false, reason: 'OPTED_OUT', source: null });
  });

  it('works out TDS from the projected year: ₹1,50,000 a month', () => {
    // April, nothing approved yet: 18,00,000 − 75,000 = 17,25,000 → 1,45,000 + cess 5,800 = 1,50,800; ÷ 12 = 12,567.
    const april = calculatePay(monthly(150000), month(), none, NEW, emp(), { month: '2026-04' });
    expect(april.tds).toBe(12567);
    expect(april.statutory.tds).toMatchObject({ applied: true, mode: 'AUTO', due: 12567 });
    // November after seven approved months of the same pay with 12,567 withheld each: (1,50,800 − 87,969) ÷ 5 = 12,566.
    const nov = calculatePay(monthly(150000), month(), none, NEW, emp(), { month: '2026-11', ytd: { taxableGross: 1_050_000, tds: 87_969, months: 7 } });
    expect(nov.tds).toBe(12566);
    expect(nov.statutory.tds.basis).toMatchObject({ grossToDate: 1_050_000, tdsToDate: 87_969, projectedTaxable: 1_725_000, annual: { total: 150_800 } });
    expect(nov).toMatchObject({ pf: 1800, professionalTax: 200, net: 150000 - 1800 - 200 - 12566 });
  });

  it('takes no TDS up to ₹12 lakh taxable, and nothing more once the year is withheld', () => {
    // ₹1,06,250 a month all year: 12,75,000 − 75,000 = 12,00,000 → rebate, no TDS.
    expect(calculatePay(monthly(106250), month(), none, NEW, emp(), { month: '2026-04' }).statutory.tds).toMatchObject({ applied: false, reason: 'BELOW_THRESHOLD' });
    const done = calculatePay(monthly(150000), month(), none, NEW, emp(), { month: '2027-03', ytd: { taxableGross: 1_650_000, tds: 150_800, months: 11 } });
    expect(done.statutory.tds).toMatchObject({ applied: false, reason: 'ALREADY_DEDUCTED' });
    expect(calculatePay({ payType: 'DAILY', amount: 600, otMultiplier: 1, hoursPerDay: 8 }, month({ present: 0 }), none, NEW, emp(), { month: '2026-11' }).statutory.tds.reason).toBe('NO_EARNINGS');
  });

  it('keeps an employee’s manual TDS in automatic mode, and MANUAL mode exactly as before', () => {
    const manual = calculatePay(monthly(150000), month(), none, NEW, emp({ tdsManual: true, tdsMonthly: 5000 }), { month: '2026-11' });
    expect(manual.tds).toBe(5000);
    expect(manual.statutory.tds).toMatchObject({ mode: 'EMPLOYEE_MANUAL', basis: null });
    // A typed amount without the override flag is ignored in AUTO mode.
    expect(calculatePay(monthly(33000), month(), none, NEW, emp({ tdsMonthly: 5000 }), { month: '2026-11' }).tds).toBe(0);
    const old = calculatePay(monthly(150000), month(), none, { ...NEW, tdsMode: 'MANUAL' }, emp({ tdsMonthly: 2500 }));
    expect(old.tds).toBe(2500);
    expect(old.statutory.tds).toMatchObject({ mode: 'MANUAL', basis: null });
    expect(() => calculatePay(monthly(150000), month(), none, NEW, emp())).toThrow(/needs the month/);
  });

  it('caps automatic TDS at gross after PF and PT, never carried', () => {
    // A ₹30,00,000 projection from one big bonus month in March: tax far above the month's pay.
    const p = calculatePay(monthly(30000), month(), { ...none, bonus: 50000 }, NEW, emp(), { month: '2027-03', ytd: { taxableGross: 2_900_000, tds: 0, months: 11 } });
    expect(p.gross).toBe(80000);
    expect(p.statutory.tds.capped).toBe(true);
    expect(p).toMatchObject({ pf: 1800, professionalTax: 200, tds: 78000, net: 0, carryForward: 0 });
  });
});
