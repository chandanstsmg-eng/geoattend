/**
 * Loan arithmetic (modules/loans/schedule.ts): reducing-balance EMI, the schedule, partial collection and skips.
 */
import { describe, expect, it } from 'vitest';
import { addMonths, afterCollection, collect, emiFor, freshState, nextInstalment, plan, project, sumRupees, type LoanTerms } from '../src/modules/loans/schedule.js';

describe('EMI', () => {
  it('matches the reducing-balance formula for known values', () => {
    expect(emiFor(100000, 12, 12)).toBe(8884.88);
    expect(emiFor(500000, 10, 60)).toBe(10623.52);
    expect(emiFor(200000, 9, 24)).toBe(9136.95);
    expect(emiFor(50000, 18, 6)).toBe(8776.26);
  });

  it('at 0% splits the amount equally, the last instalment absorbing the rounding', () => {
    expect(emiFor(100000, 0, 3)).toBe(33333.33);
    const p = plan(100000, 0, 3, '2026-12');
    expect(p.schedule.map((r) => r.emi)).toEqual([33333.33, 33333.33, 33333.34]);
    expect(p.totalInterest).toBe(0);
    expect(p.schedule.map((r) => r.month)).toEqual(['2026-12', '2027-01', '2027-02']);
  });

  it('builds the full schedule: principal adds up to exactly the amount, the last instalment takes the rest', () => {
    const p = plan(100000, 12, 12, '2027-01');
    expect(p.emi).toBe(8884.88);
    expect(p.schedule).toHaveLength(12);
    expect(p.schedule[0]).toEqual({ instalmentNo: 1, month: '2027-01', status: 'DUE', openingBalance: 100000, principal: 7884.88, interest: 1000, emi: 8884.88, paid: null, deferred: 0, closingBalance: 92115.12 });
    expect(p.schedule[1]).toMatchObject({ openingBalance: 92115.12, interest: 921.15, principal: 7963.73 });
    expect(sumRupees(p.schedule.map((r) => r.principal))).toBe(100000);
    expect(p.schedule.at(-1)!.closingBalance).toBe(0);
    for (const r of p.schedule.slice(0, -1)) expect(r.emi).toBe(8884.88);
    expect(p.schedule.at(-1)).toMatchObject({ instalmentNo: 12, month: '2027-12', openingBalance: 8796.88, principal: 8796.88, interest: 87.97, emi: 8884.85 });
    expect(p.totalInterest).toBe(sumRupees(p.schedule.map((r) => r.interest)));
    expect(p.totalInterest).toBe(6618.53);
    expect(p.totalPayable).toBe(106618.53);
  });

  it('a single instalment is the whole amount plus one month of interest', () => {
    expect(plan(10000, 12, 1, '2027-01').schedule).toEqual([
      { instalmentNo: 1, month: '2027-01', status: 'DUE', openingBalance: 10000, principal: 10000, interest: 100, emi: 10100, paid: null, deferred: 0, closingBalance: 0 },
    ]);
    expect(plan(7500, 0, 1, '2027-01').schedule.map((r) => r.emi)).toEqual([7500]);
  });

  it('months roll over the year', () => {
    expect(addMonths('2026-12')).toBe('2027-01');
    expect(addMonths('2026-01', 11)).toBe('2026-12');
    expect(addMonths('2026-11', 14)).toBe('2028-01');
  });
});

describe('collecting less than an instalment', () => {
  const terms: LoanTerms = { amount: 100000, annualRate: 12, instalments: 12, emi: 8884.88 };

  it('goes to interest first, defers the rest and adds one instalment', () => {
    const due = nextInstalment(terms, freshState(terms))!;
    const c = collect(due, 5000);
    expect(c).toEqual({ amount: 5000, principal: 4000, interest: 1000, interestCapitalized: 0, deferred: 3884.88 });
    const s = afterCollection(freshState(terms), c);
    expect(s).toEqual({ balance: 96000, slotsUsed: 1, shortfalls: 1 });
    const next = nextInstalment(terms, s)!;
    expect(next).toMatchObject({ instalmentNo: 2, instalments: 13, openingBalance: 96000, interest: 960, amount: 8884.88 });
    // Paid in full from then on, it ends at instalment 13 at the latest, principal still adding up to the amount.
    const rest = project(terms, s, '2027-02');
    expect(rest.length).toBeLessThanOrEqual(12);
    expect(sumRupees([4000, ...rest.map((r) => r.principal)])).toBe(100000);
  });

  it('interest not covered is added to the balance', () => {
    const due = nextInstalment(terms, freshState(terms))!;
    const c = collect(due, 300);
    expect(c).toEqual({ amount: 300, principal: 0, interest: 300, interestCapitalized: 700, deferred: 8584.88 });
    expect(afterCollection(freshState(terms), c).balance).toBe(100700);
    expect(collect(due, 0)).toMatchObject({ amount: 0, interestCapitalized: 1000, deferred: 8884.88 });
  });

  it('never collects more than is due', () => {
    const due = nextInstalment(terms, freshState(terms))!;
    expect(collect(due, 999999).amount).toBe(8884.88);
  });

  it('the last instalment, if short, leaves one more', () => {
    const t: LoanTerms = { amount: 3000, annualRate: 0, instalments: 1, emi: 3000 };
    const s1 = afterCollection(freshState(t), collect(nextInstalment(t, freshState(t))!, 1000));
    expect(nextInstalment(t, s1)).toMatchObject({ instalmentNo: 2, instalments: 2, amount: 2000 });
    expect(nextInstalment(t, afterCollection(s1, collect(nextInstalment(t, s1)!, 2000)))).toBeNull();
  });
});

describe('skips and lump sums', () => {
  const terms: LoanTerms = { amount: 30000, annualRate: 0, instalments: 3, emi: 10000 };

  it('a skipped month collects nothing and moves the instalments on', () => {
    const rows = project(terms, freshState(terms), '2027-01', new Set(['2027-02']));
    expect(rows.map((r) => [r.month, r.status, r.instalmentNo, r.emi])).toEqual([
      ['2027-01', 'DUE', 1, 10000],
      ['2027-02', 'SKIPPED', null, 0],
      ['2027-03', 'DUE', 2, 10000],
      ['2027-04', 'DUE', 3, 10000],
    ]);
  });

  it('a lump sum shortens the schedule, the EMI staying the same', () => {
    const rows = project(terms, { balance: 15000, slotsUsed: 1, shortfalls: 0 }, '2027-02');
    expect(rows.map((r) => r.emi)).toEqual([10000, 5000]);
    expect(project(terms, { balance: 0, slotsUsed: 1, shortfalls: 0 }, '2027-02')).toEqual([]);
  });
});
