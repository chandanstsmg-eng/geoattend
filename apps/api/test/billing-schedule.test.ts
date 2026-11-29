/**
 * Billing rules that need no database (modules/billing/schedule.ts, money.ts): instalment schedules for every plan
 * type, the GST split, document numbers and GSTIN checks.
 */
import { describe, expect, it } from 'vitest';
import { buildSchedule, defaultFrequency, splitEvenly, type PlanTerms } from '../src/modules/billing/schedule.js';
import { documentNumber, financialYear, gstinCheckChar, gstinProblem, gstSplit, prefixFits, rupees, rupeesInWords } from '../src/modules/billing/money.js';

const plan = (p: Partial<PlanTerms>): PlanTerms => ({ billingType: 'ANNUAL', termMonths: 12, trialDays: null, pricePaise: 2_400_000, instalments: 1, ...p });
const sum = (xs: Array<{ amountPaise: number }>) => xs.reduce((n, x) => n + x.amountPaise, 0);

describe('instalment schedules', () => {
  it('annual ₹24,000 paid monthly: 12 instalments of ₹2,000, due on the first day of each month of the term', () => {
    const s = buildSchedule({ plan: plan({ billingType: 'ANNUAL_MONTHLY_INSTALMENTS', instalments: 12 }), startsOn: '2026-12-01' });
    expect(s.frequency).toBe('MONTHLY');
    expect(s.instalments).toHaveLength(12);
    expect(s.instalments.every((i) => i.amountPaise === 200_000)).toBe(true);
    expect(sum(s.instalments)).toBe(2_400_000);
    expect(s.commitmentPaise).toBe(2_400_000);
    expect(s.instalments[0]).toMatchObject({ seq: 1, dueOn: '2026-12-01', periodFrom: '2026-12-01', periodTo: '2026-12-31' });
    expect(s.instalments[11]).toMatchObject({ seq: 12, dueOn: '2027-11-01', periodTo: '2027-11-30' });
    expect(s.endsOn).toBe('2027-11-30');
  });

  it('a start on the 31st does not drift: each period counts from the start date', () => {
    const s = buildSchedule({ plan: plan({ billingType: 'ANNUAL_MONTHLY_INSTALMENTS', instalments: 12 }), startsOn: '2027-01-31' });
    expect(s.instalments.slice(0, 4).map((i) => i.dueOn)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
    expect(s.instalments[0]!.periodTo).toBe('2027-02-27');
  });

  it('annual paid once; quarterly; monthly', () => {
    const annual = buildSchedule({ plan: plan({}), startsOn: '2026-04-01' });
    expect(annual.instalments).toEqual([{ seq: 1, dueOn: '2026-04-01', periodFrom: '2026-04-01', periodTo: '2027-03-31', amountPaise: 2_400_000 }]);
    const quarterly = buildSchedule({ plan: plan({ billingType: 'QUARTERLY', termMonths: 3, pricePaise: 600_000 }), startsOn: '2026-04-01' });
    expect(quarterly.instalments).toHaveLength(1);
    expect(quarterly.endsOn).toBe('2026-06-30');
    const monthly = buildSchedule({ plan: plan({ billingType: 'MONTHLY', termMonths: 1, pricePaise: 250_000 }), startsOn: '2026-04-15' });
    expect(monthly.instalments).toEqual([{ seq: 1, dueOn: '2026-04-15', periodFrom: '2026-04-15', periodTo: '2026-05-14', amountPaise: 250_000 }]);
    // An annual plan billed quarterly by choice of the subscription.
    const annualQ = buildSchedule({ plan: plan({}), startsOn: '2026-04-01', frequency: 'QUARTERLY' });
    expect(annualQ.instalments.map((i) => [i.dueOn, i.amountPaise])).toEqual([['2026-04-01', 600_000], ['2026-07-01', 600_000], ['2026-10-01', 600_000], ['2027-01-01', 600_000]]);
  });

  it('amounts that do not divide: the remainder is on the last instalment and the total is exact', () => {
    const s = buildSchedule({ plan: plan({ billingType: 'ANNUAL_MONTHLY_INSTALMENTS', instalments: 12, pricePaise: 1_000_001 }), startsOn: '2026-04-01' });
    expect(s.instalments.slice(0, 11).every((i) => i.amountPaise === 83_333)).toBe(true);
    expect(s.instalments[11]!.amountPaise).toBe(83_338);
    expect(sum(s.instalments)).toBe(1_000_001);
    expect(splitEvenly(10, 3)).toEqual([3, 3, 4]);
  });

  it('a discount lowers the commitment and is split with it', () => {
    const s = buildSchedule({ plan: plan({ billingType: 'ANNUAL_MONTHLY_INSTALMENTS', instalments: 12 }), startsOn: '2026-04-01', discountPaise: 240_000 });
    expect(s).toMatchObject({ listPricePaise: 2_400_000, discountPaise: 240_000, commitmentPaise: 2_160_000 });
    expect(s.instalments.every((i) => i.amountPaise === 180_000)).toBe(true);
    expect(() => buildSchedule({ plan: plan({}), startsOn: '2026-04-01', discountPaise: 2_400_001 })).toThrow(/more than the plan price/);
  });

  it('custom amounts and dates must add up to the commitment and fall inside the term, in order', () => {
    const s = buildSchedule({ plan: plan({ billingType: 'CUSTOM', instalments: 2 }), startsOn: '2026-04-01', customSchedule: [{ dueOn: '2026-04-01', amountPaise: 1_400_000 }, { dueOn: '2026-10-01', amountPaise: 1_000_000 }] });
    expect(s.frequency).toBe('CUSTOM');
    expect(s.instalments.map((i) => [i.periodFrom, i.periodTo, i.amountPaise])).toEqual([['2026-04-01', '2026-09-30', 1_400_000], ['2026-10-01', '2027-03-31', 1_000_000]]);
    expect(() => buildSchedule({ plan: plan({ billingType: 'CUSTOM' }), startsOn: '2026-04-01', customSchedule: [{ dueOn: '2026-04-01', amountPaise: 1 }] })).toThrow(/add up/);
    expect(() => buildSchedule({ plan: plan({ billingType: 'CUSTOM' }), startsOn: '2026-04-01', customSchedule: [{ dueOn: '2027-06-01', amountPaise: 2_400_000 }] })).toThrow(/within the subscription term/);
    // Without a custom schedule, a custom plan splits evenly over its own instalments.
    expect(buildSchedule({ plan: plan({ billingType: 'CUSTOM', instalments: 4 }), startsOn: '2026-04-01' }).instalments).toHaveLength(4);
  });

  it('a trial: no charge, no instalments, ends after its days', () => {
    const s = buildSchedule({ plan: plan({ billingType: 'TRIAL', termMonths: 0, trialDays: 30, pricePaise: 0, instalments: 0 }), startsOn: '2026-11-29' });
    expect(s).toMatchObject({ frequency: 'NONE', commitmentPaise: 0, instalments: [], endsOn: '2026-12-28' });
  });

  it('refuses a frequency that does not divide the term', () => {
    expect(() => buildSchedule({ plan: plan({ termMonths: 5, pricePaise: 500 }), startsOn: '2026-04-01', frequency: 'QUARTERLY' })).toThrow(/whole number/);
    expect(defaultFrequency(plan({ billingType: 'ANNUAL_MONTHLY_INSTALMENTS', instalments: 12 }))).toBe('MONTHLY');
  });
});

describe('GST and documents', () => {
  const sellerGstin = `29ABCDE1234F1Z${gstinCheckChar('29ABCDE1234F1Z')}`;

  it('no seller GSTIN: no GST at all, whatever the rate', () => {
    expect(gstSplit(200_000, 1800, null, null, '29')).toMatchObject({ supplyType: 'NO_GST', cgst: 0, sgst: 0, igst: 0, rateBp: 0 });
  });
  it('same state: CGST + SGST at half the rate each; another state: IGST', () => {
    expect(gstSplit(200_000, 1800, sellerGstin, '29', '29')).toMatchObject({ supplyType: 'INTRA_STATE', placeOfSupply: '29', cgst: 18_000, sgst: 18_000, igst: 0 });
    expect(gstSplit(200_000, 1800, sellerGstin, '29', '27')).toMatchObject({ supplyType: 'INTER_STATE', placeOfSupply: '27', cgst: 0, sgst: 0, igst: 36_000 });
    // Unknown buyer state: the supplier's state (IGST Act s.12(2)(b)).
    expect(gstSplit(200_000, 1800, sellerGstin, '29', null)).toMatchObject({ supplyType: 'INTRA_STATE', placeOfSupply: '29' });
    // Rounded to the paisa per head.
    expect(gstSplit(83_333, 1800, sellerGstin, '29', '29')).toMatchObject({ cgst: 7_500, sgst: 7_500 });
    expect(gstSplit(83_333, 1800, sellerGstin, '29', '07').igst).toBe(15_000);
  });
  it('numbers: TS/2627/000001, at most 16 characters, per Indian financial year', () => {
    expect(financialYear('2026-11-29')).toBe('2026-27');
    expect(financialYear('2027-03-31')).toBe('2026-27');
    expect(financialYear('2027-04-01')).toBe('2027-28');
    expect(documentNumber('TS', '2026-27', 1)).toBe('TS/2627/000001');
    expect(documentNumber('TSCN', '2026-27', 123)).toBe('TSCN/2627/000123');
    expect(documentNumber('TSCN', '2026-27', 999_999)).toHaveLength(16);
    expect(() => documentNumber('TSCN', '2026-27', 1_000_000)).toThrow(/16 characters/);
    expect(prefixFits('TS')).toBe(true);
    expect(prefixFits('TSCNX')).toBe(false);
    expect(prefixFits('T/S')).toBe(false);
  });
  it('GSTIN checks: shape, state, check character, matching state', () => {
    expect(gstinProblem(sellerGstin)).toBeNull();
    expect(gstinProblem(sellerGstin, '29')).toBeNull();
    expect(gstinProblem(sellerGstin, '27')).toMatch(/belongs to state 29/);
    expect(gstinProblem(`${sellerGstin.slice(0, 14)}${sellerGstin[14] === 'A' ? 'B' : 'A'}`)).toMatch(/check character/);
    expect(gstinProblem('29ABCDE1234F1X5')).toMatch(/15 characters/);
    // A real, published GSTIN format example with a valid check character (GSTN's sample).
    expect(gstinCheckChar('27AAPFU0939F1Z')).toBe('V');
  });
  it('rupees in figures and words', () => {
    expect(rupees(14_741_290)).toBe('₹1,47,412.90');
    expect(rupeesInWords(236_000)).toBe('Rupees Two Thousand Three Hundred Sixty Only');
    expect(rupeesInWords(1_23_45_678_05)).toBe('Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Five Paise Only');
  });
});
