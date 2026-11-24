/**
 * The employee's own pay details as shown on the Account screen (GET /me/pay-identity,
 * API-CONTRACT-CORE.md § 2). Every number is shown masked: only its last 4 characters.
 * Pure: tested in pay-identity.test.ts.
 */
export interface MyPayIdentity {
  pfNumber: string | null;
  uan: string | null;
  esiNumber: string | null;
  pan: string | null;
  aadhaarLast4: string | null;
  paymentMode: 'BANK' | 'CASH' | 'CHEQUE' | null;
  bankName: string | null;
  bankIfsc?: string | null;
  bankAccountLast4: string | null;
}

/** "•••• 1234", or "Not added". */
export function maskTail(v: string | null | undefined): string {
  const t = (v ?? '').replace(/\s+/g, '');
  if (!t) return 'Not added';
  return `•••• ${t.slice(-4)}`;
}

const MODE = { BANK: 'Bank transfer', CASH: 'Cash', CHEQUE: 'Cheque' } as const;

/** The rows of the Pay details card, in order. */
export function payDetailRows(p: MyPayIdentity): Array<{ label: string; value: string }> {
  const rows = [
    { label: 'PF number', value: maskTail(p.pfNumber) },
    { label: 'UAN', value: maskTail(p.uan) },
    { label: 'ESI number', value: maskTail(p.esiNumber) },
    { label: 'PAN', value: maskTail(p.pan) },
    { label: 'Aadhaar', value: maskTail(p.aadhaarLast4) },
    { label: 'Paid by', value: p.paymentMode ? MODE[p.paymentMode] ?? p.paymentMode : 'Bank transfer' },
  ];
  if (!p.paymentMode || p.paymentMode === 'BANK') rows.push({ label: 'Bank account', value: p.bankAccountLast4 ? `${p.bankName ? `${p.bankName} ` : ''}${maskTail(p.bankAccountLast4)}` : 'Not added' });
  return rows;
}
