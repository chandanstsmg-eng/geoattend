# Billing core — API contract (billing-core, branch `bl-core`)

Status: **implemented on `bl-core`** (see the reports in this folder for test results). UI agents build from this file;
read it with `git show bl-core:docs/billing/API-CONTRACT-CORE.md`. Breaking changes are announced in the Changelog at
the end.

Conventions

- Money is **integer paise** (`…Paise`, e.g. `200000` = ₹2,000.00). Never floats. Format on the client.
- Dates are `YYYY-MM-DD` (India time, Asia/Kolkata, for "today"); timestamps ISO-8601.
- Errors: `{ "error": { "code": "…", "message": "human text", "details"?: … } }` (as everywhere in the API).
- Platform routes: platform console session (cookies + `X-CSRF-Token` on writes, or bearer). Company tokens get 401.
- Company routes: signed-in company administrator. **Owner** for everything; **accountant** read-only (GETs only).
  Supervisors and managers: 403. Employees: 403. A company only ever sees its own billing (database row security).
- A company that is read-only (past its grace period) can still call every `/api/v1/billing/*` route (to pay and to
  fix its billing contact).
- Prices on plans are **excluding GST**. GST is added on invoices only when the seller GSTIN is configured.

## Shared shapes

```ts
type BillingType = 'MONTHLY' | 'QUARTERLY' | 'ANNUAL' | 'ANNUAL_MONTHLY_INSTALMENTS' | 'CUSTOM' | 'TRIAL';
type Frequency = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'ANNUAL' | 'CUSTOM' | 'NONE';
type SubscriptionStatus = 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'EXPIRED' | 'CANCELLED';
type InstalmentStatus = 'SCHEDULED' | 'DUE' | 'PARTIALLY_PAID' | 'PAID' | 'OVERDUE' | 'WAIVED' | 'CANCELLED';
type InvoiceStatus = 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'VOID';

interface Plan {
  id: string; code: string; name: string; description: string | null;
  billingType: BillingType; termMonths: number; trialDays: number | null;
  pricePaise: number;            // total for the term, excluding GST
  instalments: number;           // default number of instalments over the term
  editionCode: string;           // editions.code: modules come from the edition unless `features` is set
  features: { announcements: boolean; tasks: boolean; overtime: boolean; payroll: boolean } | null;
  employeeLimit: number | null; supervisorLimit: number | null;   // null = no limit
  gstRateBp: number;             // basis points: 1800 = 18 %
  sacCode: string | null;        // configured by the platform, never invented
  graceDays: number | null;      // null = platform default (settings.subscriptions.graceDays)
  autoRenew: boolean; renewalAdvanceDays: number;
  isActive: boolean; sortOrder: number; subscriptions: number; // companies on it (current)
  createdAt: string; updatedAt: string;
}

interface Instalment {
  id: string; seq: number; dueOn: string; periodFrom: string; periodTo: string;
  amountPaise: number;           // excluding GST
  paidPaise: number;             // excluding GST share settled
  creditedPaise: number;         // reduced by credit notes
  status: InstalmentStatus; invoiceId: string | null; invoiceNumber: string | null;
  invoiceTotalPaise: number | null; invoiceOutstandingPaise: number | null; waivedReason: string | null;
}

interface Figures {               // all derived in ONE place (modules/billing/subscriptions.ts figures())
  listPricePaise: number; discountPaise: number;
  commitmentPaise: number;       // total value = list − discount (excl. GST)
  amountPaidPaise: number;       // excl. GST; equals commitment only when every instalment is PAID
  creditedPaise: number; waivedPaise: number;
  remainingPaise: number;        // commitment − paid − credited − waived
  invoicedPaise: number;         // gross (incl. GST) of issued tax invoices, not void
  receivedPaise: number;         // gross money received and applied (net of refunds)
  outstandingPaise: number;      // gross unpaid on issued invoices
  overduePaise: number;          // gross unpaid on invoices past their due date
  creditBalancePaise: number;    // overpayments held as credit (applied to the next invoice)
  instalmentsTotal: number; instalmentsPaid: number; instalmentsRemaining: number;
  nextPayment: { instalmentId: string; seq: number; dueOn: string; amountPaise: number;
                 invoiceId: string | null; invoiceNumber: string | null; outstandingPaise: number } | null;
  pastDueSince: string | null;   // due date of the oldest overdue instalment
  readOnlyFrom: string | null;   // the day the company becomes read-only if still unpaid
  readOnly: boolean;
}

interface Subscription {
  id: string; status: SubscriptionStatus; current: boolean;
  plan: { id: string; code: string; name: string; billingType: BillingType; termMonths: number;
          editionCode: string; gstRateBp: number; sacCode: string | null };   // snapshot at assignment
  startsOn: string; endsOn: string; expiresOn: string;   // expiresOn = endsOn (last day covered)
  billingFrequency: Frequency; graceDays: number; autoRenew: boolean;
  discountPaise: number; discountReason: string | null;
  suspendedReason: string | null; cancelledAt: string | null;
  figures: Figures; createdAt: string;
}

interface Invoice {
  id: string; number: string; kind: 'TAX_INVOICE' | 'CREDIT_NOTE';
  title: 'Tax invoice' | 'Invoice' | 'Credit note';   // "Invoice" when no seller GSTIN is configured
  issueDate: string; dueDate: string | null; periodFrom: string | null; periodTo: string | null;
  seller: SellerProfile; buyer: Buyer;
  lines: Array<{ description: string; sacCode: string | null; quantity: number; ratePaise: number; taxablePaise: number }>;
  supplyType: 'INTRA_STATE' | 'INTER_STATE' | 'NO_GST'; placeOfSupply: string | null; placeOfSupplyName: string | null;
  gstRateBp: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number;
  paidPaise: number; creditedPaise: number; outstandingPaise: number;
  status: InvoiceStatus; overdue: boolean; relatedInvoiceId: string | null; relatedInvoiceNumber: string | null;
  reason: string | null; voidReason: string | null; payLink: string | null;   // dashboard /billing?invoice=<id>
  lastPayment: { reference: string; paidAt: string; method: string } | null;
}

interface SellerProfile {        // platform_settings 'billing' — every field null until configured
  legalName: string | null; tradeName: string | null; address: string | null; stateCode: string | null;
  gstin: string | null; pan: string | null; email: string | null; phone: string | null;
  paymentInstructions: string | null; bankDetails: string | null; supportEmail: string | null;
  supportPhone: string | null; signatory: string | null;
}
interface Buyer { name: string; address: string | null; stateCode: string | null; gstin: string | null; email: string | null; phone: string | null }

interface Receipt { id: string; number: string; invoiceId: string; invoiceNumber: string; paymentId: string;
  amountPaise: number; appliedPaise: number; creditPaise: number; method: string; provider: string;
  reference: string; paidAt: string; issuedAt: string }

interface LedgerEntry { id: string; kind: 'PAYMENT' | 'CREDIT' | 'CREDIT_APPLIED' | 'REFUND' | 'REFUND_CREDIT' | 'PAYMENT_FAILED' | 'ADJUSTMENT';
  invoiceId: string | null; invoiceNumber: string | null; amountPaise: number; paymentId: string | null; refundId: string | null;
  method: string | null; provider: string | null; reference: string | null; reason: string | null; occurredAt: string }
```

## Company routes — `/api/v1/billing` (owner; accountant read-only)

| Method | Path | Role | Request | Response |
|---|---|---|---|---|
| GET | `/summary` | O, A | — | `{ subscription: Subscription \| null, banner: Banner \| null, paymentInstructions: string \| null, bankDetails: string \| null, support: { email, phone } }` |
| GET | `/schedule` | O, A | — | `{ subscriptionId: string \| null, instalments: Instalment[] }` (current subscription; `?subscriptionId=` for a past one) |
| GET | `/invoices` | O, A | `?status=open\|paid\|all&limit&offset` | `{ total, items: Invoice[] }` (tax invoices and credit notes) |
| GET | `/invoices/:id` | O, A | — | `Invoice & { receipts: Receipt[], creditNotes: Invoice[] }` (404 for another company's id) |
| GET | `/invoices/:id/pdf` | O, A | — | `application/pdf` (A4) |
| GET | `/receipts` | O, A | — | `{ items: Receipt[] }` |
| GET | `/receipts/:id/pdf` | O, A | — | `application/pdf` |
| GET | `/payments` | O, A | — | `{ items: LedgerEntry[], gatewayPayments: object[] }` (`gatewayPayments` read from the payments table when migration 052 is present, else `[]`) |
| GET | `/profile` | O, A | — | `BillingProfile` |
| PUT | `/profile` | O | `{ billingName, billingEmail, phone?, address?, stateCode?, gstin?, postalCode? }` | `BillingProfile` — audited (`billing.profile.update`); a changed billing e-mail also sends `account_security_notice` to the previous address |
| GET | `/payment-instructions` | O, A | — | `{ paymentInstructions, bankDetails, support }` |

```ts
interface Banner { kind: 'PAYMENT_DUE' | 'OVERDUE' | 'READ_ONLY' | 'SUSPENDED';
  message: string; amountDuePaise: number; dueOn: string | null; invoiceId: string | null; readOnlyFrom: string | null }
interface BillingProfile { billingName: string | null; billingEmail: string | null; phone: string | null; address: string | null;
  stateCode: string | null; stateName: string | null; postalCode: string | null; gstin: string | null; updatedAt: string | null }
```

Errors: `INVALID_GSTIN` (400; format, checksum, or the state code does not match), `UNKNOWN_STATE` (400), `OWNER_ONLY` /
`ACCESS_DENIED` (403), `NOT_FOUND` (404).

`/api/v1/auth/me` → `plan.subscription.billing` (no change to the auth route; it comes from the company standing):
`{ paymentPending: boolean, amountDuePaise: number, nextDueOn: string | null, pastDueSince: string | null, readOnly: boolean }`.
`plan.subscription.readOnly` is true when either the subscription end date is past grace **or** billing is past grace.

Payment (payments agent, `API-CONTRACT-PAYMENTS.md`): `POST /api/v1/billing/invoices/:id/pay`, `POST /api/v1/billing/payments/verify`.

## Platform routes — `/api/v1/platform/billing` (platform administrators)

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/dashboard` | — | `Dashboard` (below) |
| GET | `/plans` | `?active=true\|false` | `Plan[]` |
| POST | `/plans` | `PlanInput` | `Plan` (201) — `PLAN_CODE_TAKEN` 409 |
| GET | `/plans/:id` | — | `Plan` |
| PATCH | `/plans/:id` | partial `PlanInput` (not `code`) | `Plan` — affects new subscriptions only (subscriptions keep their snapshot) |
| GET | `/companies` | `?search&state=ok\|due\|overdue\|read_only\|no_plan&limit&offset` | `{ total, companies: CompanyBillingRow[] }` |
| GET | `/companies/:id` | — | `CompanyBilling` |
| POST | `/companies/:id/subscriptions` | `AssignInput` | `CompanyBilling` (201) |
| POST | `/companies/:id/subscription/extend` | `{ days?: number, endsOn?: date, reason: string }` | `CompanyBilling` |
| POST | `/companies/:id/subscription/renew` | `{ planId?: uuid, startsOn?: date, discountPaise?, discountReason?, reason?: string }` | `CompanyBilling` |
| POST | `/companies/:id/subscription/suspend` | `{ reason }` | `CompanyBilling` (company becomes read-only; data kept) |
| POST | `/companies/:id/subscription/reactivate` | `{ reason }` | `CompanyBilling` |
| POST | `/companies/:id/subscription/cancel` | `{ reason, endsOn?: date }` | `CompanyBilling` (future un-invoiced instalments CANCELLED) |
| PUT | `/companies/:id/billing-profile` | as company `PUT /profile` | `BillingProfile` |
| PATCH | `/companies/:id/instalments/:instalmentId` | `{ dueOn, reason }` | `CompanyBilling` — moves the due date, only before it is invoiced (audited). Amounts are not edited: waive, or void + credit note |
| POST | `/companies/:id/instalments/:instalmentId/waive` | `{ reason }` | `CompanyBilling` — not for invoiced instalments (void the invoice first) |
| POST | `/companies/:id/instalments/:instalmentId/invoice` | — | `Invoice` — issue its invoice now |
| POST | `/companies/:id/invoices/:invoiceId/void` | `{ reason, reissue?: boolean }` | `{ invoice: Invoice, creditNote: Invoice }` — only unpaid invoices; credit note for the full value; `reissue` puts the instalment back to be invoiced again (e.g. after the buyer's GSTIN is fixed) |
| POST | `/companies/:id/sync` | — | `CompanyBilling` (recomputes standing; normally automatic) |
| GET | `/invoices` | `?status=outstanding\|overdue\|all&format=json\|csv\|xlsx\|pdf` | JSON `{ items }` or a file (outstanding / overdue report) |
| GET | `/invoices/:id/pdf` | — | `application/pdf` |
| GET | `/receipts/:id/pdf` | — | `application/pdf` |
| GET | `/settings` | — | `{ seller: SellerProfile, reminders: Reminders, invoicing: Invoicing, missingSellerFields: string[] }` |
| PUT | `/settings/seller` | `SellerProfile` (every field, null to clear) | same as GET |
| PUT | `/settings/reminders` | `{ enabled: boolean, offsets: number[], notifyPlatformAdmins: boolean }` | same as GET |
| PUT | `/settings/invoicing` | `{ invoicePrefix, creditNotePrefix, receiptPrefix, issueAdvanceDays }` | same as GET |
| POST | `/run` | — | `{ ok: true, result }` — runs the daily billing job now (it also runs every hour on its own) |

```ts
interface PlanInput { code: string /* A-Z0-9_ */; name: string; description?: string | null; billingType: BillingType;
  termMonths: number; trialDays?: number | null; pricePaise: number; instalments?: number;
  editionCode: string; features?: Features | null; employeeLimit?: number | null; supervisorLimit?: number | null;
  gstRateBp: number; sacCode?: string | null; graceDays?: number | null; autoRenew?: boolean; renewalAdvanceDays?: number;
  isActive?: boolean; sortOrder?: number }

interface AssignInput { planId: string; startsOn: string; billingFrequency?: Frequency;
  discountPaise?: number; discountReason?: string /* required when discountPaise > 0 */;
  graceDays?: number | null; customSchedule?: Array<{ dueOn: string; amountPaise: number }>;
  applyPlanEntitlements?: boolean /* default true: copy edition, modules and limits onto the company */;
  replaceCurrent?: boolean /* required when the company already has a current subscription */; reason?: string }

interface Reminders { enabled: boolean; offsets: number[] /* days from due date, default [-7,-3,-1,0,1,3,7] */; notifyPlatformAdmins: boolean }
interface Invoicing { invoicePrefix: string /* default TS */; creditNotePrefix: string /* TSCN */; receiptPrefix: string /* TSRC */; issueAdvanceDays: number /* 7 */ }
// Numbers: `<prefix>/<yyyy of FY as 2627>/<6 digits>`, e.g. TS/2627/000001 — at most 16 characters (rule 46(b)); prefixes ≤ 4 chars A-Z 0-9 -.

interface Dashboard {
  companies: { total: number; active: number; trial: number; suspended: number; readOnly: number; withPlan: number };
  subscriptions: { active: number; trial: number; pastDue: number; suspended: number; expired: number; cancelled: number };
  users: { total: number; active30d: number };
  mrrPaise: number; arrPaise: number;                 // MRR = Σ commitment ÷ term months over current ACTIVE/PAST_DUE
  paymentsReceived: { thisMonthPaise: number; allTimePaise: number };
  outstanding: { invoices: number; amountPaise: number };
  overdue: { invoices: number; amountPaise: number; companies: number };
  upcomingRenewals: Array<{ orgId: string; name: string; endsOn: string; planName: string; autoRenew: boolean }>; // ends within 30 days
  failedPayments30d: number;
  generatedAt: string;
}

interface CompanyBillingRow { id: string; name: string; status: 'ACTIVE' | 'SUSPENDED';
  plan: { id: string; name: string; code: string } | null; subscriptionStatus: SubscriptionStatus | null;
  startsOn: string | null; endsOn: string | null; commitmentPaise: number; amountPaidPaise: number; remainingPaise: number;
  outstandingPaise: number; overduePaise: number; nextDueOn: string | null; pastDueSince: string | null; readOnly: boolean;
  billingEmail: string | null }

interface CompanyBilling { company: { id: string; name: string; status: string; editionCode: string };
  profile: BillingProfile; subscription: Subscription | null; history: Subscription[];
  schedule: Instalment[]; invoices: Invoice[]; receipts: Receipt[]; ledger: LedgerEntry[];
  pending: { outstandingPaise: number; overduePaise: number; nextPayment: Figures['nextPayment'] };
  reminders: Array<{ instalmentId: string; offsetDays: number; sentAt: string }>;
  audit: Array<{ action: string; reason: string | null; createdAt: string; adminName: string | null }> }
```

Errors (platform): `UNKNOWN_PLAN`, `PLAN_INACTIVE`, `PLAN_CODE_TAKEN` (409), `HAS_CURRENT_SUBSCRIPTION` (409, send
`replaceCurrent: true`), `DISCOUNT_REASON_REQUIRED`, `DISCOUNT_TOO_LARGE`, `BAD_SCHEDULE` (custom amounts must add up to
the commitment; due dates inside the term, in order), `BAD_FREQUENCY` (the term is not a whole number of periods),
`NO_SUBSCRIPTION` (404), `ALREADY_INVOICED` (409), `INVOICE_PAID` (409, cannot void a paid invoice — refund instead),
`BAD_PREFIX` (number would exceed 16 characters), `INVALID_GSTIN`, `UNKNOWN_STATE`, `STATE_REQUIRED`, `SAC_REQUIRED` (409: a seller GSTIN is set but the plan has no SAC — tax invoices are refused until the platform enters the CA-confirmed SAC), `NOT_SCHEDULED`, `INVOICE_VOID`.

## Ledger (TypeScript, for the payments agent) — `modules/billing/ledger.ts`

Signatures are exactly those in DESIGN.md. **Call them with an owner-login transaction**:
`asSystem(() => tx((db) => applyVerifiedPayment(db, {...})))`. They write invoices, receipts and the company standing,
which the restricted company login may only read; called on a company connection they throw `BILLING_NEEDS_SYSTEM`.

- `applyVerifiedPayment` → `{ applied: false }` when `paymentId` was already applied (idempotent). Partial payments are
  fine. **Overpayment is held as credit** (receipt shows `creditPaise`), applied automatically to the company's next
  invoice; a refund of that payment takes the unused credit first. Refuses (`HttpError` 409) a VOID invoice, another
  company's invoice (`NOT_FOUND`), and amounts ≤ 0.
- `applyRefund` → `{ creditNoteId }` (idempotent on `refundId`; same id on repeat). Refunds over the payment's amount
  (net of earlier refunds) are refused (`REFUND_TOO_LARGE`). When the refund comes entirely out of held credit, no
  credit note is needed and `creditNoteId` is `''`.
- `recordFailedPayment` → logs `PAYMENT_FAILED` (idempotent on `attemptId`) and queues `payment_failed` (dedupe key
  `billing-failed:<attemptId>`).

## E-mails queued (template names from DESIGN.md)

`invoice_generated` (invoice PDF attached), `payment_reminder` (offsets ≤ 0), `payment_overdue` (offsets > 0, and to
platform admins), `payment_successful` (receipt + invoice PDFs), `payment_failed`, `subscription_activated`,
`subscription_renewed`, `subscription_suspended` (also when billing makes the company read-only),
`subscription_reactivated`, `subscription_expiring`, `refund_processed` (credit note PDF), `account_security_notice`
(billing e-mail changed). Data keys: `company, plan, invoiceNumber, amountDuePaise, amountDue (₹ text), dueDate,
amountPaidPaise, amountPaid, outstandingPaise, outstanding, payLink, supportEmail, supportPhone, subject, text`.

## Changelog

- 2026-11-29: first version.
- 2026-11-29 (2): numbers `TS/2627/000001` (GST research); default prefixes TS / TSCN / TSRC; PATCH instalment moves the due date only; `SAC_REQUIRED`; plan SAC and GST rate apply at issue time (price and term stay as subscribed).
