# Salary advances and loans

A worker asks for a salary advance or a loan from the phone; it goes up an approval chain, the accountant sets the
terms, and payroll deducts the instalments from the approved month on. Code: `apps/api/src/modules/loans`
(`schedule.ts` the arithmetic, `loans.service.ts` the chain and the state of a loan, `loans.routes.ts` the API),
`modules/payroll/calc.ts` (collection), migration 038. API shapes: `GET /api/v1/openapi.json` (tag `loans`).

## Kinds

| | Advance | Loan |
|---|---|---|
| Instalments | 1–3 (usually 1) | 1–60 |
| Interest | never | annual %, 0 allowed; set by the accountant at approval (company default: `GET/PUT /loans/settings`, 0 unless changed) |

The older one-month "Advance" adjustment of payroll (`POST /payroll/adjustments`, kind ADVANCE) is unchanged and separate.

## The approval chain

```
worker ──► SUPERVISOR ──► MANAGER ──► ACCOUNTANT ──► approved (ACTIVE)
             │               │            │
             └── reject ─────┴── reject ──┴── reject ──► REJECTED, back to the worker and everyone who acted
```

- **SUPERVISOR**: the employee's own supervisor (`employee_profiles.supervisor_id`), active, with the employee's current
  workplace among their sites.
- **MANAGER**: any active manager whose sites include that workplace.
- **ACCOUNTANT**: any active accountant. Their approval is **final**: it sets the interest rate (loans), the disbursement
  date (default today) and the **first deduction month** (default the month after today; not in the past, not an
  approved month). The EMI is fixed then.
- A level with nobody is **skipped** (a `SKIPPED` step on the timeline): no supervisor → manager; no manager → accountant;
  no accountant → the **OWNER**'s step, which is then final.
- **Owners may act at any step.** At a supervisor's or manager's step an owner's approval moves the request on.
- At each step: approve, optionally **lowering** the amount or the number of instalments and adding a comment; or reject
  with a reason (required), which ends the request.
- A request raised by an administrator for a worker (`POST /loans`) starts above the raiser: a supervisor's goes to the
  manager's step, a manager's or owner's to the accountant's, an accountant's to the **owner's** step (the accountant's
  step is recorded as `SKIPPED`, "Raised by the accountant"), which is then final.
- **Separation of duties.** Whoever raised a request never approves it, at any step, even after their role changes
  (403 `SELF_APPROVAL`), and nobody approves two steps of one request (403 `SELF_APPROVAL`). They are not asked to
  (`LOAN_REQUESTED` skips the raiser; `atMyStep` and `canAct` leave the request out). Owners, the top authority, are
  exempt: an owner may approve a request they raised; the step says "Approved by the owner who raised this request" and
  the audit entry has `ownRequest: true`.
- The worker may withdraw a request while it is pending; an accountant or owner may cancel a pending request.

**Who sees what.** Supervisors: their own team at their sites; managers: their sites; accountants: the company. Within that
scope every request is visible at every stage; each acts only at their own step (owners at any). Owners see everything. The employee sees only their own
(`GET /me/loans`).

**Pay privacy.** Supervisors and managers have no pay access, and what payroll collected for a loan would show a worker's
take-home pay (a partly collected instalment is all of it). For them `GET /loans` and `GET /loans/:id` return the status,
the amounts asked and approved, the number of instalments, the EMI and the timeline, with `payHidden: true` and without
`schedule`, `repayments`, `outstanding`, `repaid`, `nextInstalment` and `writtenOff`; repayment and close steps carry
no amount. Owners, accountants and the employee (their own) get everything. Notifications carry only the terms.

**The employee's view follows their payslips.** `/me/loans` shows only processed months (payslips published,
`POST /payroll/:month/process`), as `/me/earnings` and `/me/payslips`: an approved month that is not yet processed has
collected nothing as far as the employee can see. Its repayments are left out (the instalment shows as upcoming, `DUE`),
a loan it paid off is still `ACTIVE` without its `CLOSED` step, and outstanding and next instalment are worked out
without it. Administrators see the approved month at once.

Every `/me/loans` route needs payroll switched on and in the company's plan, as `/me/payslips` and
`/me/reports` (404 otherwise); administrators' `/loans` routes answer `FEATURE_NOT_IN_PLAN`.

**Notifications.** `LOAN_REQUESTED` to each person who can act at the new step (addressed to them alone:
`notifications.recipient_id`, so nobody else's bell shows it; accountants receive these although they receive no
attendance alerts). `LOAN_DECIDED` on the final decision (approval, rejection, cancellation) to the worker's phone and to
every administrator who raised or approved it. Push / e-mail follow the company's alert settings for those types.

**Audit.** Every step is in `audit_logs` (`loan.request`, `loan.approve`, `loan.reject`, `loan.withdraw`, `loan.cancel`,
`loan.skip_month`, `loan.unskip_month`, `loan.repayment`, `loan.close`, `loan.settings`) and on the request's own
timeline (`loan_steps`). Payroll approval and reopening record how many loan repayments they posted or voided.

## EMI (reducing balance)

```
r   = annual rate / 12 / 100
EMI = P · r · (1 + r)^n / ((1 + r)^n − 1)        (r = 0: P / n)
```

Rounded to the paisa. Each instalment: interest = balance × r (to the paisa), principal = EMI − interest; the **last
instalment takes the whole remaining balance**, so the principal parts add up to exactly P. Example: ₹1,00,000 at 12% for
12 months → EMI ₹8,884.88 × 11 and a last instalment of ₹8,884.85; total interest ₹6,618.53.

Paise rather than whole rupees: payroll keeps adjustments and deductions in paise and only rounds net pay to the rupee,
and a schedule in whole rupees would not match the reducing-balance figures people check against a calculator.

`POST /loans/emi-preview` (and `POST /me/loans/emi-preview`) returns the EMI and the full schedule without saving anything.

## Payroll

From the first deduction month, each ACTIVE loan asks for its next instalment in every payroll month:

1. Statutory deductions first (PF → ESI → PT → TDS), capped at gross and never carried forward (unchanged).
2. **Loan and advance instalments**, oldest approval first, each limited to what is left of gross (plus reimbursements).
   Interest is collected first, then principal.
3. Manual advances, other deductions and amounts carried in from last month (unchanged; carried forward when short).

If net pay cannot cover an instalment, the part collected is deducted and the rest is **deferred**: the instalment count
grows by one, interest keeps running on the unpaid principal (interest not covered is added to the balance), and the
fixed EMI continues. A loan instalment never makes net pay negative and is never "carried forward".

A month the accountant **skips** collects nothing and charges no interest; later instalments move on by a month. The same
happens for a month in which the employee is not in payroll at all. A **lump-sum repayment** (all principal) lowers the
balance; the EMI stays, so the schedule gets shorter. **Closing early** records a final repayment (default: everything
outstanding) and writes off anything left (`written_off`). **Cancel** is possible only before anything was collected.

**Only approving a payroll month consumes instalments**: approval posts one `loan_repayments` row per loan line of the
frozen payslips (a fully deferred one too) and closes loans it paid off. **Reopening** the month voids those rows (kept,
not deleted) and makes a loan it had closed ACTIVE again; so does any loan payroll had closed that owes something again
once those rows are voided. The loan then stands as before the approval, which holds only if nothing collected it
since, so reopening is **refused** (409) when a loan the month collected:

- was also collected, or closed, by a **later** approved month: `LATER_MONTH_COLLECTED`, with the later months and the
  loans (`details.months`, `details.loans`). Reopen those months first, latest first, then this one. (Voiding only this
  month would leave the later month's instalment in place and the loan possibly CLOSED, so this month would compute
  again with no instalment and the amount would never be collected.)
- was **closed by hand** since (early close, or a lump-sum repayment that paid it off): `LOAN_CLOSED_SINCE`, naming
  the loans (`details.loans`). Reopening payroll cannot undo a close by hand, so the month stays approved; make the
  correction in an open month (an adjustment) instead. A lump sum that leaves something owing does not block reopening.

Live (unapproved) months show what would be collected. A loan's balance, instalment number and schedule are always computed from its terms and
its live repayments, never stored.

On payslips (`lines.loans`, only when there is one): `{ loanId, type, label: "Loan EMI 3/12" | "Salary advance 1/1",
instalmentNo, instalments, principal, interest, amount, deferred }`, included in `totalDeductions`. The register has a
`loans` figure per row (when non-zero) and `totals.loans`; files add a "Loan EMI" column only for months that have one;
the payslip PDF lists the instalments under Deductions after the statutory lines.

## Decisions and limits

- Deferral and skipped months do not charge penal interest; a skipped month charges no interest at all.
- Approvers who are away (`away_until`) still count as present for the chain (requests wait for them; owners can act).
- Months approved out of order still collect the right amounts, but instalment numbers follow the order of approval.
- Reopening a month whose loans were collected again in a later approved month is refused (`LATER_MONTH_COLLECTED`, see
  Payroll above): reopen the later months first, latest first. A month approved out of order (an earlier month approved
  after a later one) does not block reopening the later month.
- An employee may have several requests and loans at once; there is no limit against salary.
