/**
 * The payment schedule of a subscription, worked out from its plan. Pure: tested on its own (billing-schedule.test.ts).
 *
 *  - Billed in advance: each instalment is due on the first day of the period it pays for.
 *  - The commitment (plan price − discount, excluding GST) is split evenly; paise that do not divide go on the last
 *    instalment, so the instalments always add up to the commitment exactly.
 *    Annual ₹24,000 paid monthly → 12 instalments of ₹2,000.
 *  - Periods are counted from the start date each time (start + i months), so a start on the 31st does not drift.
 *  - A trial has no instalments and no charge; it ends after the plan's trial days.
 */
import { HttpError } from '../../lib/errors.js';
import { addDays, addMonths } from './money.js';

export type BillingType = 'MONTHLY' | 'QUARTERLY' | 'ANNUAL' | 'ANNUAL_MONTHLY_INSTALMENTS' | 'CUSTOM' | 'TRIAL';
export type Frequency = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'ANNUAL' | 'CUSTOM' | 'NONE';
export const BILLING_TYPES = ['MONTHLY', 'QUARTERLY', 'ANNUAL', 'ANNUAL_MONTHLY_INSTALMENTS', 'CUSTOM', 'TRIAL'] as const;
export const FREQUENCIES = ['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'ANNUAL', 'CUSTOM', 'NONE'] as const;
const MONTHS: Partial<Record<Frequency, number>> = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, ANNUAL: 12 };

export interface PlanTerms {
  billingType: BillingType;
  termMonths: number;
  trialDays: number | null;
  pricePaise: number;
  instalments: number;
}

export interface ScheduleInput {
  plan: PlanTerms;
  startsOn: string;
  frequency?: Frequency;
  discountPaise?: number;
  customSchedule?: Array<{ dueOn: string; amountPaise: number }>;
}

export interface PlannedInstalment { seq: number; dueOn: string; periodFrom: string; periodTo: string; amountPaise: number }
export interface Schedule {
  startsOn: string;
  endsOn: string;
  frequency: Frequency;
  listPricePaise: number;
  discountPaise: number;
  commitmentPaise: number;
  instalments: PlannedInstalment[];
}

const bad = (code: string, message: string) => new HttpError(400, code, message);

/** The frequency a plan bills at when the subscription does not choose one. */
export function defaultFrequency(p: PlanTerms): Frequency {
  if (p.billingType === 'TRIAL') return 'NONE';
  if (p.billingType === 'CUSTOM') return 'CUSTOM';
  const months = p.termMonths / Math.max(1, p.instalments);
  return (Object.entries(MONTHS).find(([, m]) => m === months)?.[0] as Frequency | undefined) ?? 'CUSTOM';
}

/** Splits `total` into `n` parts that differ by nothing but the remainder, which goes on the last. */
export function splitEvenly(total: number, n: number) {
  const base = Math.floor(total / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? total - base * (n - 1) : base));
}

export function buildSchedule(input: ScheduleInput): Schedule {
  const { plan, startsOn } = input;
  const discount = input.discountPaise ?? 0;
  if (!Number.isInteger(discount) || discount < 0) throw bad('BAD_DISCOUNT', 'The discount must be a whole number of paise, zero or more.');
  if (discount > plan.pricePaise) throw bad('DISCOUNT_TOO_LARGE', 'The discount cannot be more than the plan price.');
  const commitment = plan.pricePaise - discount;

  if (plan.billingType === 'TRIAL') {
    if (input.customSchedule?.length) throw bad('BAD_SCHEDULE', 'A trial has no payments.');
    const days = plan.trialDays ?? 0;
    if (days < 1) throw bad('BAD_PLAN', 'A trial plan needs its number of days.');
    return { startsOn, endsOn: addDays(startsOn, days - 1), frequency: 'NONE', listPricePaise: 0, discountPaise: 0, commitmentPaise: 0, instalments: [] };
  }

  const endsOn = addDays(addMonths(startsOn, plan.termMonths), -1);
  if (commitment === 0) return { startsOn, endsOn, frequency: 'NONE', listPricePaise: plan.pricePaise, discountPaise: discount, commitmentPaise: 0, instalments: [] };

  // Custom amounts and dates (agreed with the customer).
  if (input.customSchedule?.length) {
    const rows = input.customSchedule;
    if (rows.some((r) => !Number.isInteger(r.amountPaise) || r.amountPaise <= 0)) throw bad('BAD_SCHEDULE', 'Each custom instalment needs an amount above zero, in whole paise.');
    if (rows.reduce((s, r) => s + r.amountPaise, 0) !== commitment) throw bad('BAD_SCHEDULE', `The custom instalments must add up to the commitment (${commitment} paise).`);
    for (let i = 0; i < rows.length; i++) {
      if (rows[i]!.dueOn < startsOn || rows[i]!.dueOn > endsOn) throw bad('BAD_SCHEDULE', 'Every custom due date must fall within the subscription term.');
      if (i > 0 && rows[i]!.dueOn <= rows[i - 1]!.dueOn) throw bad('BAD_SCHEDULE', 'Custom due dates must be in order, one per day at most.');
    }
    const instalments = rows.map((r, i) => ({
      seq: i + 1,
      dueOn: r.dueOn,
      periodFrom: i === 0 ? startsOn : r.dueOn,
      periodTo: i === rows.length - 1 ? endsOn : addDays(rows[i + 1]!.dueOn, -1),
      amountPaise: r.amountPaise,
    }));
    return { startsOn, endsOn, frequency: 'CUSTOM', listPricePaise: plan.pricePaise, discountPaise: discount, commitmentPaise: commitment, instalments };
  }

  const frequency = input.frequency ?? defaultFrequency(plan);
  if (frequency === 'NONE') throw bad('BAD_FREQUENCY', 'A paid plan needs a billing frequency.');
  let count: number;
  if (frequency === 'CUSTOM') {
    // Evenly over the plan's own number of instalments.
    count = Math.max(1, plan.instalments);
    if (plan.termMonths % count !== 0) throw bad('BAD_FREQUENCY', `${plan.termMonths} months do not divide into ${count} equal instalments; give the custom schedule instead.`);
  } else {
    const m = MONTHS[frequency]!;
    if (plan.termMonths % m !== 0) throw bad('BAD_FREQUENCY', `A ${plan.termMonths}-month term is not a whole number of ${frequency.toLowerCase().replace('_', '-')} periods.`);
    count = plan.termMonths / m;
  }
  const months = plan.termMonths / count;
  const amounts = splitEvenly(commitment, count);
  const instalments = amounts.map((amountPaise, i) => ({
    seq: i + 1,
    dueOn: addMonths(startsOn, i * months),
    periodFrom: addMonths(startsOn, i * months),
    periodTo: addDays(addMonths(startsOn, (i + 1) * months), -1),
    amountPaise,
  }));
  return { startsOn, endsOn, frequency, listPricePaise: plan.pricePaise, discountPaise: discount, commitmentPaise: commitment, instalments };
}
