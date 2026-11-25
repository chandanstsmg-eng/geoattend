/**
 * The lines of a pay estimate or payslip below basic pay: added (+) or taken (−). Statutory deductions
 * (PF, ESI, professional tax, TDS) and amounts carried forward from last month are lines of their own.
 * The API's `lines` are used when it sends them (the same lines as the employer's payslip); otherwise
 * they are rebuilt from the result, in the same order. Payslips approved before the statutory breakdown
 * lack its fields: anything missing counts as nothing and is not shown. Pure: tested in pay-lines.test.ts.
 */
export interface PayLineAdjustment {
  id?: string;
  kind: 'ADVANCE' | 'BONUS' | 'ALLOWANCE' | 'DEDUCTION' | 'REIMBURSEMENT';
  amount: number;
  note?: string | null;
  source?: 'MANUAL' | 'CARRY_FORWARD';
}

/** `lines` as the API sends them (API-CONTRACT-PAY.md › Payslip). */
export interface ServerPayLines {
  earnings: Array<{ code: string; label: string; amount: number; note?: string | null }>;
  deductions: Array<{ code: string; label: string; amount: number; note?: string | null }>;
  /** Only when there is one: paid with salary, added to net pay, not taxed. */
  reimbursements?: Array<{ code: string; label: string; amount: number; note?: string | null }>;
  /** Only when there is one: loan and advance instalments taken from pay (API-CONTRACT-LOANS.md). */
  loans?: Array<{ loanId: string; type: 'ADVANCE' | 'LOAN'; label: string; instalmentNo: number; instalments: number; principal: number; interest: number; amount: number; deferred: number }>;
}

const STATUTORY_CODES = new Set(['PF', 'ESI', 'PROFESSIONAL_TAX', 'TDS']);

export interface PayLine {
  key: string;
  label: string;
  /** Positive: added to pay; negative: taken from it. */
  amount: number;
}

const LABEL = { ADVANCE: 'Advance recovered', BONUS: 'Bonus', ALLOWANCE: 'Allowance', DEDUCTION: 'Deduction', REIMBURSEMENT: 'Reimbursement (not taxed)' } as const;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function payLines(result: object | null | undefined, adjustments: PayLineAdjustment[] | null | undefined, server?: ServerPayLines | null): PayLine[] {
  if (server && Array.isArray(server.earnings) && Array.isArray(server.deductions)) {
    const label = (l: ServerPayLines['earnings'][number]) => (l.code === 'CARRIED_FORWARD' && l.note ? l.note : `${l.label}${l.note ? ` (${l.note})` : ''}`);
    const deductions = server.deductions.map((l, i) => ({ key: `${l.code}-d${i}`, label: label(l), amount: -num(l.amount) }));
    const cut = server.deductions.filter((l) => STATUTORY_CODES.has(l.code)).length;
    // Loan instalments follow the statutory lines, as on the payslip: "Loan EMI 3/12 (incl. ₹1,000 interest)".
    const loans = (server.loans ?? []).map((l, i) => ({
      key: `LOAN-${l.loanId}-${i}`,
      label: `${l.label}${num(l.interest) > 0 ? ` (incl. ₹${num(l.interest).toLocaleString('en-IN')} interest)` : ''}`,
      amount: -num(l.amount),
    }));
    return [
      ...server.earnings.filter((l) => l.code !== 'BASIC').map((l, i) => ({ key: `${l.code}-${i}`, label: label(l), amount: num(l.amount) })),
      ...deductions.slice(0, cut),
      ...loans,
      ...deductions.slice(cut),
      ...(server.reimbursements ?? []).map((l, i) => ({ key: `${l.code}-r${i}`, label: `${LABEL.REIMBURSEMENT}${l.note ? ` (${l.note})` : ''}`, amount: num(l.amount) })),
    ].filter((l) => l.amount !== 0);
  }
  const r = (result ?? {}) as Record<string, unknown>;
  const list = adjustments ?? [];
  const manual = list.filter((a) => a.source !== 'CARRY_FORWARD');
  const carries = list.filter((a) => a.source === 'CARRY_FORWARD');
  const adj = (sign: 1 | -1) => (a: PayLineAdjustment, i: number): PayLine => ({
    key: a.id ?? `${a.kind}-${i}`,
    label: `${LABEL[a.kind] ?? a.kind}${a.note ? ` (${a.note})` : ''}`,
    amount: sign * num(a.amount),
  });
  const kinds = (...k: PayLineAdjustment['kind'][]) => manual.filter((a) => k.includes(a.kind));
  const days = num(r.lossOfPayDays);
  const carried = r.carriedForwardIn !== undefined ? num(r.carriedForwardIn) : carries.reduce((n, a) => n + num(a.amount), 0);
  const carryLabel = carries.length === 1 && carries[0]!.note ? carries[0]!.note : 'Carried forward from last month';
  const lines: PayLine[] = [
    { key: 'lop', label: `Loss of pay (${days} day${days === 1 ? '' : 's'})`, amount: -num(r.lossOfPay) },
    { key: 'overtime', label: 'Overtime pay', amount: num(r.overtimePay) },
    ...kinds('BONUS').map(adj(1)),
    ...kinds('ALLOWANCE').map(adj(1)),
    { key: 'pf', label: 'Provident Fund (employee)', amount: -num(r.pf) },
    { key: 'esi', label: 'ESI (employee)', amount: -num(r.esi) },
    { key: 'pt', label: 'Professional Tax', amount: -num(r.professionalTax) },
    { key: 'tds', label: 'TDS (income tax)', amount: -num(r.tds) },
    ...kinds('ADVANCE').map(adj(-1)),
    ...kinds('DEDUCTION').map(adj(-1)),
    { key: 'carried', label: carryLabel, amount: -carried },
    // Added to net pay after deductions; not part of gross.
    ...kinds('REIMBURSEMENT').map(adj(1)),
  ];
  return lines.filter((l) => l.amount !== 0);
}

/** PF + ESI + professional tax + TDS (0 when the result has none of them). */
export const statutoryTotal = (result: object | null | undefined) => {
  const r = (result ?? {}) as Record<string, unknown>;
  return num(r.pf) + num(r.esi) + num(r.professionalTax) + num(r.tds);
};

/** One line of "How deductions were calculated" as the API sends it (`basis`, payroll.service.ts statutoryBasis). */
export interface ServerBasisLine { code: string; label: string; applied: boolean; amount: number; text: string }

/** The API's basis lines, well-formed ones only (an older API sends none: nothing is shown). */
export function basisLines(basis: unknown): ServerBasisLine[] {
  if (!Array.isArray(basis)) return [];
  return basis
    .filter((b): b is ServerBasisLine => !!b && typeof b === 'object' && typeof (b as any).label === 'string' && typeof (b as any).text === 'string')
    .map((b) => ({ code: String(b.code), label: b.label, applied: !!b.applied, amount: num(b.amount), text: b.text }));
}
