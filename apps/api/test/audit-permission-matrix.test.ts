/**
 * Production-readiness audit (Nov 2026): the permission matrix of every registered route, checked against the code.
 *
 *  - MATRIX below is the intended access of each route, written out by hand from docs/ROLES.md and the product rules
 *    (worker: only their own /me-style routes; supervisor: their own team at their sites; manager: everyone at their
 *    sites; accountant: pay matters only; owner: everything in the company; platform administrators: the platform API
 *    only). It is NOT derived from the code: a route whose `allow` list changes, or a new route, fails here until the
 *    matrix (and docs/audit/PERMISSION_MATRIX.md) is updated on purpose.
 *  - Every route is called with a token of every identity: no token, worker, supervisor, manager, accountant, owner and
 *    platform administrator. Refused identities must get 401 (no / wrong kind of token) or 403; allowed ones must never.
 *  - Same-company object misuse (BOLA): a worker using another worker's ids, a supervisor using ids of a worker at their
 *    own site who is not in their team, and what lists and detail pages show a supervisor.
 *  - Changes of role, deactivation and company suspension take effect on tokens already handed out.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { registry } from '../src/lib/http.js';
import { hashPassword } from '../src/lib/password.js';
import type { Scope } from '../src/lib/tenancy.js';
import { adminAgent, createEmployee, createTestDatabase, mobileLogin, PASSWORD, seedBase, WP } from './helpers.js';

/**
 * Intended access. Codes: PUBLIC (no sign-in), PLATFORM (platform administrators only), otherwise the identities that
 * may call the route: E worker (employee), O owner, S supervisor, M manager, A accountant.
 */
const MATRIX = `
  GET    /api/v1/devices/                                           OSM
  POST   /api/v1/devices/:id/approve                                OSM
  GET    /api/v1/devices/:id/history                                OSM
  POST   /api/v1/devices/:id/revoke                                 OSM
  POST   /api/v1/auth/login                                         PUBLIC
  POST   /api/v1/auth/refresh                                       PUBLIC
  POST   /api/v1/auth/logout                                        PUBLIC
  GET    /api/v1/auth/me                                            EOSMA
  POST   /api/v1/auth/signup                                        PUBLIC
  POST   /api/v1/auth/change-password                               EOSMA
  POST   /api/v1/auth/forgot-password                               PUBLIC
  POST   /api/v1/auth/reset-password                                PUBLIC
  POST   /api/v1/auth/invitation                                    PUBLIC
  POST   /api/v1/auth/accept-invitation                             PUBLIC
  GET    /api/v1/auth/sessions                                      EOSMA
  POST   /api/v1/auth/sessions/:id/revoke                           EOSMA
  POST   /api/v1/auth/sessions/revoke-others                        EOSMA
  POST   /api/v1/auth/sessions/revoke-all                           EOSMA
  POST   /api/v1/auth/login/verify-otp                              PUBLIC
  POST   /api/v1/auth/otp/resend                                    PUBLIC
  POST   /api/v1/auth/signup/request-otp                            PUBLIC
  GET    /api/v1/auth/options                                       PUBLIC
  POST   /api/v1/auth/password-reset/request-otp                    PUBLIC
  POST   /api/v1/auth/password-reset/confirm-otp                    PUBLIC
  GET    /api/v1/auth/account                                       EOSMA
  POST   /api/v1/auth/account/email/request-verify                  EOSMA
  POST   /api/v1/auth/account/email/verify                          EOSMA
  POST   /api/v1/auth/account/email/request-change                  EOSMA
  POST   /api/v1/auth/account/email/confirm-change                  EOSMA
  POST   /api/v1/auth/account/phone/request-change                  EOSMA
  POST   /api/v1/auth/account/phone/confirm-change                  EOSMA
  POST   /api/v1/auth/account/phone/remove                          EOSMA
  POST   /api/v1/auth/account/deletion-request                      EOSMA
  GET    /api/v1/auth/account/deletion-request                      EOSMA
  POST   /api/v1/auth/account/deletion-request/cancel               EOSMA
  GET    /api/v1/auth/deletion-requests                             O
  POST   /api/v1/auth/deletion-requests/resolve                     O
  GET    /api/v1/leave/mine                                         E
  POST   /api/v1/leave/mine                                         E
  POST   /api/v1/leave/mine/:id/cancel                              E
  GET    /api/v1/leave/                                             OSM
  POST   /api/v1/leave/                                             OSM
  POST   /api/v1/leave/:id/decide                                   OSM
  GET    /api/v1/holidays/                                          OSM
  POST   /api/v1/holidays/                                          O
  POST   /api/v1/holidays/national                                  O
  DELETE /api/v1/holidays/:id                                       O
  GET    /api/v1/reports/hours                                      OSM
  GET    /api/v1/reports/hours.csv                                  OSM
  GET    /api/v1/reports/overtime.csv                               OSM
  GET    /api/v1/reports/overview                                   OSM
  GET    /api/v1/reports/monthly                                    OA
  GET    /api/v1/reports/monthly.csv                                OA
  GET    /api/v1/reports/daily-summary                              O
  GET    /api/v1/reports/attendance.csv                             O
  GET    /api/v1/reports/absences.csv                               O
  GET    /api/v1/reports/workforce-split                            OSM
  GET    /api/v1/reports/shift.csv                                  O
  GET    /api/v1/insights/day                                       O
  POST   /api/v1/insights/day/close                                 O
  POST   /api/v1/insights/day/reopen                                O
  GET    /api/v1/insights/unconfirmed                               O
  GET    /api/v1/insights/attention                                 OSM
  GET    /api/v1/payroll/settings                                   OA
  PUT    /api/v1/payroll/settings                                   OA
  GET    /api/v1/payroll/payslip-details                            OA
  PUT    /api/v1/payroll/payslip-details                            OA
  GET    /api/v1/payroll/pay/:id                                    OA
  PUT    /api/v1/payroll/pay/:id                                    OA
  POST   /api/v1/payroll/adjustments                                OA
  DELETE /api/v1/payroll/adjustments/:id                            OA
  GET    /api/v1/payroll/payslips/:id                               OA
  GET    /api/v1/payroll/approvals                                  OA
  GET    /api/v1/payroll/:month                                     OA
  GET    /api/v1/payroll/:month/register                            OA
  POST   /api/v1/payroll/:month/request-approval                    OA
  POST   /api/v1/payroll/:month/approve                             O
  POST   /api/v1/payroll/:month/reject                              O
  POST   /api/v1/payroll/:month/process                             OA
  POST   /api/v1/payroll/:month/paid                                OA
  POST   /api/v1/payroll/:month/reopen                              O
  GET    /api/v1/payroll/:month/history                             OA
  GET    /api/v1/payroll/:month/salary.csv                          OA
  GET    /api/v1/me/assignment                                      E
  GET    /api/v1/me/attendance                                      E
  GET    /api/v1/me/earnings                                        E
  GET    /api/v1/me/pay-identity                                    E
  GET    /api/v1/me/payslips/:id                                    E
  GET    /api/v1/me/privacy-notice                                  EOSMA
  POST   /api/v1/me/privacy-notice/ack                              E
  GET    /api/v1/me/preferences                                     E
  PUT    /api/v1/me/preferences                                     E
  POST   /api/v1/me/devices                                         E
  POST   /api/v1/me/issues                                          E
  GET    /api/v1/me/reviews                                         E
  GET    /api/v1/roster/                                            OSM
  GET    /api/v1/roster/staffing                                    OSM
  POST   /api/v1/roster/bulk                                        OSM
  GET    /api/v1/roster/managers                                    OSM
  GET    /api/v1/employees/pay-identity/status                      OA
  GET    /api/v1/employees/:id/pay-identity                         OA
  PUT    /api/v1/employees/:id/pay-identity                         OA
  POST   /api/v1/employees/:id/pay-identity/reveal                  OA
  GET    /api/v1/employees/                                         OSMA
  GET    /api/v1/employees/agencies                                 OSMA
  POST   /api/v1/employees/                                         O
  POST   /api/v1/employees/import                                   O
  GET    /api/v1/employees/:id                                      OSMA
  PATCH  /api/v1/employees/:id                                      O
  POST   /api/v1/employees/:id/deactivate                           O
  POST   /api/v1/employees/:id/reactivate                           O
  POST   /api/v1/employees/:id/reset-password                       O
  POST   /api/v1/employees/:id/invitation                           O
  PUT    /api/v1/employees/:id/workplace                            O
  PUT    /api/v1/employees/:id/supervisor                           O
  POST   /api/v1/employees/:id/shifts                               OSM
  DELETE /api/v1/employees/:id/shifts/:assignmentId                 OSM
  GET    /api/v1/employees/:id/location-history                     OSM
  GET    /api/v1/workplaces/                                        OSM
  POST   /api/v1/workplaces/                                        O
  GET    /api/v1/workplaces/:id                                     OSM
  PATCH  /api/v1/workplaces/:id                                     O
  PUT    /api/v1/workplaces/:id/supervisors                         O
  POST   /api/v1/workplaces/:id/status                              O
  GET    /api/v1/shifts/                                            OSM
  POST   /api/v1/shifts/                                            O
  PATCH  /api/v1/shifts/:id                                         O
  POST   /api/v1/tracking/sessions                                  E
  GET    /api/v1/tracking/sessions/current                          E
  GET    /api/v1/tracking/sessions/:id                              EOSM
  POST   /api/v1/tracking/sessions/:id/permissions                  E
  POST   /api/v1/tracking/locations                                 E
  POST   /api/v1/tracking/sessions/:id/end-photo                    E
  POST   /api/v1/tracking/sessions/:id/end                          E
  POST   /api/v1/tracking/sessions/:id/terminate                    OSM
  POST   /api/v1/tracking/sessions/:id/review-request               E
  DELETE /api/v1/tracking/sessions/:id/review-request               E
  POST   /api/v1/tracking/sessions/:id/breaks/photo                 E
  POST   /api/v1/tracking/sessions/:id/breaks                       E
  POST   /api/v1/tracking/sessions/:id/breaks/current/end           E
  POST   /api/v1/tracking/sessions/:id/overtime/photo               E
  POST   /api/v1/tracking/sessions/:id/overtime                     E
  GET    /api/v1/tracking/live                                      OSM
  GET    /api/v1/tracking/sessions                                  OSM
  GET    /api/v1/tracking/sessions/:id/timeline                     OSM
  POST   /api/v1/tracking/sessions/:id/breaks/:breakId/photo-url    OSM
  GET    /api/v1/tracking/sessions/:id/locations                    OSM
  POST   /api/v1/attendance/intents                                 E
  POST   /api/v1/attendance/                                        E
  GET    /api/v1/attendance/                                        OSM
  GET    /api/v1/attendance/reviews                                 OSM
  POST   /api/v1/attendance/reviews/:id/resolve                     OSM
  POST   /api/v1/attendance/manual                                  OSM
  GET    /api/v1/attendance/:id                                     OSM
  POST   /api/v1/attendance/photo-thumbnails                        OSM
  POST   /api/v1/attendance/:id/photo-url                           OSM
  POST   /api/v1/attendance/:id/reference-photo-url                 OSM
  POST   /api/v1/attendance/:id/end-photo-url                       OSM
  POST   /api/v1/attendance/:id/photo/delete                        O
  POST   /api/v1/attendance/:id/verification                        OSM
  POST   /api/v1/attendance/:id/corrections                         OSM
  GET    /api/v1/geofence-events/                                   OSM
  GET    /api/v1/absence-intervals/                                 OSM
  GET    /api/v1/audit-logs/                                        O
  GET    /api/v1/notifications/                                     OSMA
  GET    /api/v1/notifications/unread-count                         OSMA
  POST   /api/v1/notifications/:id/read                             OSMA
  POST   /api/v1/notifications/read-all                             OSMA
  GET    /api/v1/notifications/stream                               OSMA
  GET    /api/v1/notifications/web-push/key                         OSMA
  POST   /api/v1/notifications/web-push/subscriptions               OSMA
  POST   /api/v1/notifications/web-push/unsubscribe                 OSMA
  GET    /api/v1/settings/                                          O
  PUT    /api/v1/settings/:section                                  O
  POST   /api/v1/settings/retention/run                             O
  GET    /api/v1/demo/status                                        O
  POST   /api/v1/demo/employees/:id/start-shift                     O
  POST   /api/v1/demo/employees/:id/move                            O
  POST   /api/v1/demo/employees/:id/attendance                      O
  POST   /api/v1/demo/employees/:id/advance                         O
  POST   /api/v1/demo/employees/:id/interrupt                       O
  POST   /api/v1/demo/employees/:id/revoke-permission               O
  POST   /api/v1/demo/employees/:id/restore-permission              O
  POST   /api/v1/demo/employees/:id/end-shift                       O
  POST   /api/v1/demo/reset                                         O
  GET    /api/v1/approvals/count                                    OSM
  GET    /api/v1/approvals/                                         OSM
  GET    /api/v1/organization/                                      OSM
  PATCH  /api/v1/organization/                                      O
  GET    /api/v1/payroll/reports/payslips/:file                     OA
  GET    /api/v1/payroll/reports/ytd                                OA
  GET    /api/v1/payroll/reports/reimbursements                     OA
  GET    /api/v1/payroll/reports/pf-statement                       OA
  GET    /api/v1/payroll/reports/it-statement                       OA
  GET    /api/v1/me/reports/ytd                                     E
  GET    /api/v1/me/reports/it-statement                            E
  POST   /api/v1/loans/emi-preview                                  OSMA
  GET    /api/v1/loans/settings                                     OA
  PUT    /api/v1/loans/settings                                     OA
  POST   /api/v1/loans/                                             OSMA
  GET    /api/v1/loans/                                             OSMA
  GET    /api/v1/loans/:id                                          OSMA
  POST   /api/v1/loans/:id/approve                                  OSMA
  POST   /api/v1/loans/:id/reject                                   OSMA
  POST   /api/v1/loans/:id/skip                                     OA
  POST   /api/v1/loans/:id/unskip                                   OA
  POST   /api/v1/loans/:id/repayment                                OA
  POST   /api/v1/loans/:id/close                                    OA
  POST   /api/v1/loans/:id/cancel                                   OA
  POST   /api/v1/me/loans/emi-preview                               E
  POST   /api/v1/me/loans                                           E
  GET    /api/v1/me/loans                                           E
  GET    /api/v1/me/loans/:id                                       E
  POST   /api/v1/me/loans/:id/withdraw                              E
  GET    /api/v1/team/                                              O
  POST   /api/v1/team/                                              O
  POST   /api/v1/team/:id/invitation                                O
  PATCH  /api/v1/team/:id                                           O
  POST   /api/v1/team/:id/reset-password                            O
  POST   /api/v1/team/:id/status                                    O
  PUT    /api/v1/team/me/away                                       OSMA
  GET    /api/v1/faces/me                                           E
  POST   /api/v1/faces/me/photos                                    E
  POST   /api/v1/faces/me/enroll                                    E
  GET    /api/v1/faces/employees/:id                                OSM
  POST   /api/v1/faces/employees/:id/reset                          O
  GET    /api/v1/faces/reviews                                      OSM
  POST   /api/v1/faces/reviews/:id/photos                           OSM
  POST   /api/v1/faces/reviews/:id                                  OSM
  POST   /api/v1/faces/reviews/:id/override                         O
  GET    /api/v1/digest/                                            O
  POST   /api/v1/digest/test                                        O
  GET    /api/v1/tasks/mine                                         E
  POST   /api/v1/tasks/mine/:id/photo                               E
  POST   /api/v1/tasks/mine/:id/done                                E
  GET    /api/v1/tasks/                                             OSM
  POST   /api/v1/tasks/                                             OSM
  GET    /api/v1/tasks/:id                                          OSM
  POST   /api/v1/tasks/:id/photo-url                                OSM
  POST   /api/v1/tasks/:id/review                                   OSM
  POST   /api/v1/tasks/:id/cancel                                   OSM
  POST   /api/v1/sos/mine                                           E
  GET    /api/v1/sos/mine                                           E
  GET    /api/v1/sos/                                               OSM
  POST   /api/v1/sos/:id/acknowledge                                OSM
  POST   /api/v1/sos/:id/resolve                                    OSM
  POST   /api/v1/broadcasts/                                        OSM
  GET    /api/v1/broadcasts/                                        OSM
  PATCH  /api/v1/broadcasts/:id                                     OSM
  POST   /api/v1/broadcasts/:id/archive                             OSM
  GET    /api/v1/broadcasts/:id/reads                               OSM
  GET    /api/v1/broadcasts/mine                                    E
  POST   /api/v1/broadcasts/mine/:id/read                           E
  GET    /api/v1/overtime/                                          OSM
  GET    /api/v1/overtime/summary                                   OSM
  POST   /api/v1/overtime/:id/decision                              OSM
  POST   /api/v1/overtime/decisions                                 OSM
  POST   /api/v1/overtime/:id/photo-url                             OSM
  GET    /api/v1/overtime/mine                                      E
  GET    /api/v1/analytics/dashboard                                OSM
  GET    /api/v1/reports/employee-month/all                         OSM
  GET    /api/v1/reports/employee-month/:id                         OSM
  GET    /api/v1/me/month-statement                                 E
  POST   /api/v1/platform/auth/login                                PUBLIC
  POST   /api/v1/platform/auth/login/verify                         PUBLIC
  POST   /api/v1/platform/auth/refresh                              PUBLIC
  POST   /api/v1/platform/auth/logout                               PUBLIC
  GET    /api/v1/platform/auth/me                                   PLATFORM
  POST   /api/v1/platform/auth/two-factor/setup                     PLATFORM
  POST   /api/v1/platform/auth/two-factor/enable                    PLATFORM
  POST   /api/v1/platform/auth/two-factor/recovery-codes            PLATFORM
  POST   /api/v1/platform/auth/two-factor/disable                   PLATFORM
  POST   /api/v1/platform/auth/change-password                      PLATFORM
  GET    /api/v1/platform/overview                                  PLATFORM
  POST   /api/v1/email-events/ses                                   PUBLIC
  POST   /api/v1/email-events/postmark                              PUBLIC
  GET    /api/v1/platform/email/messages                            PLATFORM
  GET    /api/v1/platform/email/messages/:id                        PLATFORM
  GET    /api/v1/platform/email/messages/:id/preview                PLATFORM
  POST   /api/v1/platform/email/messages/:id/retry                  PLATFORM
  GET    /api/v1/platform/email/suppressions                        PLATFORM
  POST   /api/v1/platform/email/suppressions                        PLATFORM
  POST   /api/v1/platform/email/suppressions/remove                 PLATFORM
  GET    /api/v1/platform/email/status                              PLATFORM
  GET    /api/v1/platform/companies                                 PLATFORM
  POST   /api/v1/platform/companies                                 PLATFORM
  GET    /api/v1/platform/companies/:id                             PLATFORM
  PATCH  /api/v1/platform/companies/:id                             PLATFORM
  POST   /api/v1/platform/companies/:id/status                      PLATFORM
  PUT    /api/v1/platform/companies/:id/subscription                PLATFORM
  POST   /api/v1/platform/companies/:id/renew                       PLATFORM
  POST   /api/v1/platform/companies/:id/owners                      PLATFORM
  POST   /api/v1/platform/companies/:id/owners/:userId/invitation   PLATFORM
  POST   /api/v1/platform/companies/:id/owners/:userId/password-reset PLATFORM
  GET    /api/v1/platform/editions                                  PLATFORM
  PATCH  /api/v1/platform/editions/:code                            PLATFORM
  GET    /api/v1/platform/settings                                  PLATFORM
  PUT    /api/v1/platform/settings                                  PLATFORM
  GET    /api/v1/platform/audit                                     PLATFORM
  GET    /api/v1/platform/insights/revenue                          PLATFORM
  GET    /api/v1/platform/insights/growth                           PLATFORM
  GET    /api/v1/platform/insights/subscriptions                    PLATFORM
  GET    /api/v1/platform/insights/payments                         PLATFORM
  GET    /api/v1/platform/insights/activity                         PLATFORM
  GET    /api/v1/platform/insights/health                           PLATFORM
  GET    /api/v1/platform/search                                    PLATFORM
  GET    /api/v1/platform/notifications                             PLATFORM
  POST   /api/v1/platform/notifications/read                        PLATFORM
  GET    /api/v1/platform/preferences/dashboard                     PLATFORM
  PUT    /api/v1/platform/preferences/dashboard                     PLATFORM
  GET    /api/v1/platform/exports/companies.csv                     PLATFORM
  GET    /api/v1/platform/exports/subscriptions.csv                 PLATFORM
  GET    /api/v1/platform/exports/payments.csv                      PLATFORM
  GET    /api/v1/platform/exports/overdue.csv                       PLATFORM
  GET    /api/v1/billing/summary                                    OA
  GET    /api/v1/billing/schedule                                   OA
  GET    /api/v1/billing/invoices                                   OA
  GET    /api/v1/billing/invoices/:id                               OA
  GET    /api/v1/billing/invoices/:id/pdf                           OA
  GET    /api/v1/billing/receipts                                   OA
  GET    /api/v1/billing/receipts/:id/pdf                           OA
  GET    /api/v1/billing/payments                                   OA
  GET    /api/v1/billing/profile                                    OA
  PUT    /api/v1/billing/profile                                    O
  GET    /api/v1/billing/payment-instructions                       OA
  POST   /api/v1/billing/invoices/:id/pay                           O
  POST   /api/v1/billing/invoices/:id/payment-link                  O
  POST   /api/v1/billing/payments/verify                            O
  POST   /api/v1/billing/payments/cancel                            O
  POST   /api/v1/billing/payments/mock/complete                     O
  GET    /api/v1/platform/payments/                                 PLATFORM
  GET    /api/v1/platform/payments/reconciliation                   PLATFORM
  GET    /api/v1/platform/payments/webhook-events                   PLATFORM
  POST   /api/v1/platform/payments/manual                           PLATFORM
  POST   /api/v1/platform/payments/links                            PLATFORM
  POST   /api/v1/platform/payments/sync                             PLATFORM
  GET    /api/v1/platform/payments/:id                              PLATFORM
  POST   /api/v1/platform/payments/:id/refund                       PLATFORM
  GET    /api/v1/platform/billing/dashboard                         PLATFORM
  GET    /api/v1/platform/billing/plans                             PLATFORM
  POST   /api/v1/platform/billing/plans                             PLATFORM
  GET    /api/v1/platform/billing/plans/:id                         PLATFORM
  PATCH  /api/v1/platform/billing/plans/:id                         PLATFORM
  GET    /api/v1/platform/billing/companies                         PLATFORM
  GET    /api/v1/platform/billing/companies/:id                     PLATFORM
  POST   /api/v1/platform/billing/companies/:id/subscriptions       PLATFORM
  POST   /api/v1/platform/billing/companies/:id/subscription/extend PLATFORM
  POST   /api/v1/platform/billing/companies/:id/subscription/renew  PLATFORM
  POST   /api/v1/platform/billing/companies/:id/subscription/suspend PLATFORM
  POST   /api/v1/platform/billing/companies/:id/subscription/reactivate PLATFORM
  POST   /api/v1/platform/billing/companies/:id/subscription/cancel PLATFORM
  PUT    /api/v1/platform/billing/companies/:id/billing-profile     PLATFORM
  PATCH  /api/v1/platform/billing/companies/:id/instalments/:instalmentId PLATFORM
  POST   /api/v1/platform/billing/companies/:id/instalments/:instalmentId/waive PLATFORM
  POST   /api/v1/platform/billing/companies/:id/instalments/:instalmentId/invoice PLATFORM
  POST   /api/v1/platform/billing/companies/:id/invoices/:invoiceId/void PLATFORM
  POST   /api/v1/platform/billing/companies/:id/sync                PLATFORM
  GET    /api/v1/platform/billing/invoices                          PLATFORM
  GET    /api/v1/platform/billing/invoices/:id/pdf                  PLATFORM
  GET    /api/v1/platform/billing/receipts/:id/pdf                  PLATFORM
  GET    /api/v1/platform/billing/settings                          PLATFORM
  PUT    /api/v1/platform/billing/settings/seller                   PLATFORM
  PUT    /api/v1/platform/billing/settings/reminders                PLATFORM
  PUT    /api/v1/platform/billing/settings/invoicing                PLATFORM
  POST   /api/v1/platform/billing/run                               PLATFORM
`;

type Who = 'none' | 'E' | 'S' | 'M' | 'A' | 'O' | 'P';
const ROLE_CODES: Who[] = ['E', 'S', 'M', 'A', 'O'];
const expected = new Map<string, string>(
  MATRIX.trim()
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .map(([m, p, code]) => [`${m} ${p}`, code!]),
);
const key = (r: { def: { method: string }; fullPath: string }) => `${r.def.method.toUpperCase()} ${r.fullPath}`;

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
const bearer: Record<Exclude<Who, 'none'>, string> = {} as any;
let ids: {
  site2: string;
  supervisorId: string;
  managerId: string;
  accountantId: string;
  teamWorker: { id: string; email: string };
  otherWorker: { id: string; email: string };
};
/** Records of the worker at the supervisor's site who is NOT in the supervisor's team (and of the team worker). */
let hidden: Record<Scope, string>;
let mine: Record<Scope, string>;
let hiddenMarkers: string[];
let tag: string;

/** The access-token cookie a web sign-in set. */
const accessCookie = (res: request.Response) => {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  const c = raw.find((s) => s.startsWith('ga_at=') || s.startsWith('ga_pat='));
  return c!.split(';')[0]!.split('=').slice(1).join('=');
};

async function webToken(email: string) {
  await q('UPDATE users SET must_change_password = false WHERE lower(email) = lower($1)', [email]);
  return accessCookie(await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD, client: 'web' }).expect(200));
}

async function addAdmin(owner: Awaited<ReturnType<typeof adminAgent>>, access: string, siteIds: string[] = []) {
  const email = `${access.toLowerCase()}-${crypto.randomUUID()}@matrix.test`;
  const r = await owner.agent.post('/api/v1/team').set('X-CSRF-Token', owner.csrf).send({ fullName: `Matrix ${access}`, email, access, siteIds }).expect(201);
  await q('UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1', [r.body.admin.id, await hashPassword(PASSWORD)]);
  return { id: r.body.admin.id as string, email };
}

/** A full set of records about one worker, one per scope that concerns a worker. */
async function recordsOf(emp: { id: string }, label: string): Promise<Record<Scope, string>> {
  const today = DateTime.utc().toISODate()!;
  const s = await one(
    `INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state, started_at, last_latitude, last_longitude)
     VALUES ($1,$2,$3,$4,$4::date,$4::date + time '23:59','PRESENT',now(),12.97,77.59) RETURNING id`,
    [emp.id, base.shiftId, base.workplaceId, today],
  );
  const att = await one(
    `INSERT INTO attendance_records (employee_id, workplace_id, shift_id, session_id, shift_date, idempotency_key, radius_m_at_record, verification_status, is_late)
     VALUES ($1,$2,$3,$4,$5,$6,30,'VERIFIED',true) RETURNING id`,
    [emp.id, base.workplaceId, base.shiftId, s.id, today, `m-${label}-${crypto.randomUUID()}`],
  );
  const review = await one(`INSERT INTO review_requests (kind, employee_id, attendance_id, reason, requested_by) VALUES ('DISPUTE',$1,$2,$3,$1) RETURNING id`, [emp.id, att.id, `${label} dispute`]);
  const device = await one(`INSERT INTO device_registrations (user_id, device_id, platform, status) VALUES ($1,$2,'android','PENDING') RETURNING id`, [emp.id, `dev-${label}-${crypto.randomBytes(4).toString('hex')}`]);
  const leave = await one(
    `INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, reason, requested_by) VALUES ($1,'SICK',$2,$2,$3,$1) RETURNING id`,
    [emp.id, DateTime.utc().plus({ days: 5 }).toISODate(), `${label} leave`],
  );
  const notification = await one(
    `INSERT INTO notifications (type, audience, severity, title, body, employee_id, workplace_id, org_id) VALUES ('NO_SHOW','ADMIN','WARNING',$1,'x',$2,$3,$4) RETURNING id`,
    [`${label} alert`, emp.id, base.workplaceId, base.orgId],
  );
  const month = `20${10 + Math.floor(Math.random() * 9)}-0${1 + Math.floor(Math.random() * 9)}`;
  const run = await one(`INSERT INTO payroll_runs (org_id, month, status, total_net, employees, processed_at) VALUES ($1,$2,'PAID',12345,1, now()) ON CONFLICT DO NOTHING RETURNING id`, [base.orgId, month]);
  const runId = run?.id ?? (await one(`SELECT id FROM payroll_runs WHERE org_id = $1 AND month = $2 AND superseded_at IS NULL`, [base.orgId, month])).id;
  const payslip = await one(`INSERT INTO payslips (run_id, employee_id, month, net_amount, data) VALUES ($1,$2,$3,12345,'{}') RETURNING id`, [runId, emp.id, month]);
  const adjustment = await one(`INSERT INTO pay_adjustments (employee_id, month, kind, amount, note) VALUES ($1,'2019-01','BONUS',500,$2) RETURNING id`, [emp.id, `${label} bonus`]);
  const task = await one(`INSERT INTO tasks (org_id, assignee_id, workplace_id, title, status) VALUES ($1,$2,$3,$4,'OPEN') RETURNING id`, [base.orgId, emp.id, base.workplaceId, `${label} task`]);
  const sos = await one(`INSERT INTO sos_alerts (org_id, employee_id, workplace_id, message) VALUES ($1,$2,$3,$4) RETURNING id`, [base.orgId, emp.id, base.workplaceId, `${label} sos`]);
  // An announcement is about a workplace, not a person: its title carries no worker's marker.
  const broadcast = await one(`INSERT INTO broadcasts (org_id, workplace_id, title, body, recipients) VALUES ($1,$2,$3,'x',1) RETURNING id`, [base.orgId, base.workplaceId, `Message ${crypto.randomUUID()}`]);
  await q(`INSERT INTO broadcast_recipients (broadcast_id, employee_id) VALUES ($1,$2)`, [broadcast.id, emp.id]);
  const overtime = await one(
    `INSERT INTO overtime_entries (session_id, attendance_id, employee_id, workplace_id, shift_date, note, started_at, ended_at, end_reason, start_latitude, start_longitude, start_accuracy_m, start_distance_m)
     VALUES ($1,$2,$3,$4,$5,$6, now() - interval '1 hour', now(), 'EMPLOYEE', 12.97, 77.59, 10, 0) RETURNING id`,
    [s.id, att.id, emp.id, base.workplaceId, today, `${label} overtime`],
  );
  const loan = await one(
    `INSERT INTO loans (org_id, employee_id, type, status, stage, requested_amount, requested_instalments, amount, instalments, reason, requested_by)
     VALUES ($1,$2,'LOAN','PENDING','SUPERVISOR',5000,5,5000,5,$3,$2) RETURNING id`,
    [base.orgId, emp.id, `${label} loan`],
  );
  return {
    // Billing documents belong to the company, not to a person: nobody's in particular (supervisors are refused them anyway).
    invoice: crypto.randomUUID(), receipt: crypto.randomUUID(),
    employee: emp.id, workplace: base.workplaceId, shift: base.shiftId, session: s.id, attendance: att.id, review: review.id, leave: leave.id, device: device.id,
    holiday: crypto.randomUUID(), notification: notification.id, payslip: payslip.id, adjustment: adjustment.id, admin: base.adminId, task: task.id, sos: sos.id,
    broadcast: broadcast.id, overtime: overtime.id, loan: loan.id,
  };
}

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  base = await seedBase();
  const owner = await adminAgent(app);
  const site2 = (await owner.agent.post('/api/v1/workplaces').set('X-CSRF-Token', owner.csrf).send({ name: 'Matrix second site', latitude: WP.lat + 0.1, longitude: WP.lng, radiusM: 50, timezone: 'UTC' }).expect(201)).body.id;
  const sup = await addAdmin(owner, 'SUPERVISOR', [base.workplaceId]);
  const man = await addAdmin(owner, 'MANAGER', [base.workplaceId]);
  const acc = await addAdmin(owner, 'ACCOUNTANT');
  const teamWorker = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId, supervisorId: sup.id });
  const otherWorker = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
  ids = { site2, supervisorId: sup.id, managerId: man.id, accountantId: acc.id, teamWorker, otherWorker };
  tag = crypto.randomBytes(4).toString('hex');
  await q('UPDATE users SET full_name = $2 WHERE id = $1', [otherWorker.id, `NONTEAM-${tag}`]);
  await q('UPDATE employee_profiles SET employee_code = $2 WHERE user_id = $1', [otherWorker.id, `NT-${tag}`]);
  hidden = await recordsOf(otherWorker, `NONTEAM-${tag}`);
  mine = await recordsOf(teamWorker, `TEAM-${tag}`);
  hiddenMarkers = [`NONTEAM-${tag}`, `NT-${tag}`, otherWorker.email, otherWorker.id];
  // A site-wide announcement both workers received: its read list is shown to the site's supervisor.
  await q(`INSERT INTO broadcast_recipients (broadcast_id, employee_id, read_at) VALUES ($1,$2, now())`, [mine.broadcast, otherWorker.id]);
  await q(`UPDATE broadcasts SET recipients = 2 WHERE id = $1`, [mine.broadcast]);
  emails = { O: base.adminEmail, S: sup.email, M: man.email, A: acc.email, E: teamWorker.email };
  const pEmail = `platform-${tag}@matrix.test`;
  await one(`INSERT INTO platform_admins (email, password_hash, full_name, must_change_password) VALUES ($1,$2,'Matrix Platform', false) RETURNING id`, [pEmail, await hashPassword(PASSWORD)]);
  bearer.P = accessCookie(await request(app).post('/api/v1/platform/auth/login').send({ email: pEmail, password: PASSWORD }).expect(200));
  await signInAll();
});

let emails: Record<Exclude<Who, 'none' | 'P'>, string>;
/** Fresh tokens for every company identity (a suspension ends every sign-in of the company). */
async function signInAll() {
  for (const who of ['O', 'S', 'M', 'A'] as const) bearer[who] = await webToken(emails[who]);
  bearer.E = await mobileLogin(app, emails.E);
}
afterAll(async () => {
  await db.drop();
});

const call = (who: Who, method: string, url: string, body: object = {}) => {
  const r = (request(app) as any)[method](url);
  if (who !== 'none') r.set('Authorization', `Bearer ${bearer[who]}`);
  return method === 'get' ? r : r.send(body);
};
const fill = (path: string, id?: string) => path.replace(/:month/g, '1999-01').replace(':id', id ?? crypto.randomUUID()).replace(/:(\w+)/g, () => crypto.randomUUID());
const AUTH_CODES = new Set(['UNAUTHENTICATED', 'TOKEN_EXPIRED', 'FORBIDDEN', 'OWNER_ONLY', 'ACCESS_DENIED', 'CSRF_FAILED', 'PASSWORD_CHANGE_REQUIRED', 'TWO_FACTOR_SETUP_REQUIRED']);

describe('the permission matrix', () => {
  it('lists every registered route exactly once, and nothing that is not registered', () => {
    const registered = registry.map(key);
    expect(registered.filter((k) => !expected.has(k)), 'routes missing from MATRIX').toEqual([]);
    expect([...expected.keys()].filter((k) => !registered.includes(k)), 'MATRIX rows with no route').toEqual([]);
    expect(new Set(registered).size).toBe(registered.length);
  });

  it('follows the product rules (independent of the code)', () => {
    const bad: string[] = [];
    for (const [k, code] of expected) {
      const [, path] = k.split(' ') as [string, string];
      const roles = new Set(code.split(''));
      if (code === 'PUBLIC' || code === 'PLATFORM') {
        if (path.startsWith('/api/v1/platform/') !== (code === 'PLATFORM' || /\/platform\/auth\/(login|refresh|logout)/.test(path))) bad.push(`${k}: platform routes are the platform API only`);
        continue;
      }
      // Every company route an administrator may use is open to the owner.
      if ([...roles].some((r) => r !== 'E') && !roles.has('O')) bad.push(`${k}: owners can do everything in their company`);
      // Accountant: pay matters only (payroll, pay identity, loans), employees read-only, monthly totals, own account and inbox.
      if (roles.has('A') && !/^\/api\/v1\/(payroll|loans|employees\/(:id\/pay-identity|pay-identity|agencies|:id$|$)|reports\/monthly|billing\/|notifications|auth\/|me\/privacy-notice|team\/me\/away)/.test(path)) bad.push(`${k}: accountants are pay-only`);
      if (roles.has('A') && path.startsWith('/api/v1/employees') && !k.startsWith('GET') && !path.includes('pay-identity')) bad.push(`${k}: accountants read employees, they do not change them`);
      // Supervisors and managers: never pay, never company setup, never the team of administrators.
      for (const r of ['S', 'M']) {
        if (roles.has(r) && /^\/api\/v1\/(payroll|employees\/[^/]*\/?pay-identity|employees\/pay-identity|team\/(?!me\/away)|settings|audit-logs|digest|demo|reports\/(monthly|daily-summary|attendance\.csv|absences\.csv|shift\.csv)|insights\/(day|unconfirmed))/.test(path)) bad.push(`${k}: ${r} has no pay or owner powers`);
        if (roles.has(r) && /^\/api\/v1\/loans\/:id\/(skip|unskip|repayment|close|cancel)$|^\/api\/v1\/loans\/settings$/.test(path)) bad.push(`${k}: ${r} cannot manage loan repayment`);
      }
      // Supervisors and managers have the same routes (they differ in whom they see, not what they do).
      if (roles.has('S') !== roles.has('M')) bad.push(`${k}: supervisors and managers differ`);
      // Workers: their own routes only, never an administrator route.
      if (roles.has('E') && !/^\/api\/v1\/(me\/|auth\/|leave\/mine|tasks\/mine|sos\/mine|broadcasts\/mine|overtime\/mine|faces\/me|tracking\/(sessions|locations)|attendance\/(intents|$))/.test(path)) bad.push(`${k}: workers only reach their own routes`);
    }
    expect(bad).toEqual([]);
  });
});

/**
 * Same-company object misuse. Run before the role sweep below, which may change records it can reach.
 */
describe('a worker and another worker’s records (same company)', () => {
  it('cannot read or change another worker’s payslip, loan, leave, task, message or session', async () => {
    const other = await mobileLogin(app, ids.otherWorker.email);
    void other;
    const asMe = (method: string, url: string, body: object = {}) => call('E', method, url, body);
    const probes: Array<[string, string, object?]> = [
      ['get', `/api/v1/me/payslips/${hidden.payslip}`],
      ['get', `/api/v1/me/payslips/${hidden.payslip}?format=pdf`],
      ['get', `/api/v1/me/loans/${hidden.loan}`],
      ['post', `/api/v1/me/loans/${hidden.loan}/withdraw`],
      ['post', `/api/v1/leave/mine/${hidden.leave}/cancel`],
      ['post', `/api/v1/tasks/mine/${hidden.task}/done`, {}],
      ['post', `/api/v1/tasks/mine/${hidden.task}/photo`, { contentType: 'image/jpeg', sizeBytes: 1000 }],
      ['post', `/api/v1/broadcasts/mine/${hidden.broadcast}/read`],
      ['get', `/api/v1/tracking/sessions/${hidden.session}`],
      ['post', `/api/v1/tracking/sessions/${hidden.session}/permissions`, { foreground: 'granted', background: 'granted', locationServicesEnabled: true }],
      ['post', `/api/v1/tracking/sessions/${hidden.session}/end`, { reason: 'EMPLOYEE' }],
      ['post', `/api/v1/tracking/sessions/${hidden.session}/end-photo`, { contentType: 'image/jpeg', sizeBytes: 1000 }],
      ['post', `/api/v1/tracking/sessions/${hidden.session}/review-request`, { reason: 'please check this' }],
      ['delete', `/api/v1/tracking/sessions/${hidden.session}/review-request`],
      ['post', `/api/v1/tracking/sessions/${hidden.session}/breaks`, {}],
      ['post', `/api/v1/tracking/sessions/${hidden.session}/breaks/current/end`, {}],
      ['post', `/api/v1/tracking/sessions/${hidden.session}/breaks/photo`, { contentType: 'image/jpeg', sizeBytes: 1000 }],
      ['post', `/api/v1/tracking/sessions/${hidden.session}/overtime`, {}],
      ['post', `/api/v1/tracking/sessions/${hidden.session}/overtime/photo`, { contentType: 'image/jpeg', sizeBytes: 1000 }],
    ];
    const snapshot = async () => JSON.stringify(await Promise.all([
      one('SELECT state, ended_at, updated_at FROM tracking_sessions WHERE id = $1', [hidden.session]),
      one('SELECT status, updated_at FROM leave_requests WHERE id = $1', [hidden.leave]),
      one('SELECT status FROM loans WHERE id = $1', [hidden.loan]),
      one('SELECT status FROM tasks WHERE id = $1', [hidden.task]),
      one('SELECT read_at FROM broadcast_recipients WHERE broadcast_id = $1', [hidden.broadcast]),
      one('SELECT count(*)::int AS n FROM session_breaks WHERE session_id = $1', [hidden.session]),
      one('SELECT count(*)::int AS n FROM review_requests WHERE employee_id = $1', [ids.otherWorker.id]),
    ]));
    const before = await snapshot();
    const wrong: string[] = [];
    for (const [m, url, body] of probes) {
      const r = await asMe(m, url, body);
      // 400 is a refusal too, but only if it does not come from the record having been found (a shape error first).
      if (![403, 404].includes(r.status) && !(r.status === 400 && r.body?.error?.code === 'VALIDATION_FAILED')) wrong.push(`${m.toUpperCase()} ${url} → ${r.status} ${r.body?.error?.code ?? ''}`);
      if (hiddenMarkers.some((x) => (r.text ?? '').includes(x))) wrong.push(`${m.toUpperCase()} ${url} shows the other worker`);
    }
    expect(wrong).toEqual([]);
    expect(await snapshot()).toBe(before);
  });

  it('sees only their own records in every list of their own', async () => {
    const leaks: string[] = [];
    for (const r of registry.filter((r) => r.def.access === 'employee' && r.def.method === 'get' && !r.fullPath.includes(':'))) {
      const res = await call('E', 'get', `${r.fullPath}?from=2000-01-01&to=2100-01-01&month=${DateTime.utc().toFormat('yyyy-MM')}&fy=2026-27`);
      if (hiddenMarkers.some((x) => (res.text ?? '').includes(x)) || (res.text ?? '').includes(hidden.payslip) || (res.text ?? '').includes(hidden.loan)) leaks.push(`GET ${r.fullPath}`);
    }
    expect(leaks).toEqual([]);
  });
});

describe('a supervisor and a worker at their own site who is not in their team', () => {
  it('every route with that worker’s ids refuses (404 when the role is allowed, 403 when not)', async () => {
    const wrong: string[] = [];
    // Records about a person. Workplaces, shifts, holidays and announcements belong to a site, administrators to the company.
    for (const r of registry.filter((r) => r.def.access === 'admin' && r.def.scope && !['workplace', 'shift', 'admin', 'holiday', 'broadcast'].includes(r.def.scope))) {
      const res = await call('S', r.def.method, fill(r.fullPath, hidden[r.def.scope!]));
      const allowed = expected.get(key(r))!.includes('S');
      if (res.status !== (allowed ? 404 : 403)) wrong.push(`${key(r)} → ${res.status} ${res.body?.error?.code ?? ''} (expected ${allowed ? 404 : 403})`);
    }
    // The shared route of workers and administrators decides for itself (no `scope`).
    const s = await call('S', 'get', `/api/v1/tracking/sessions/${hidden.session}`);
    if (s.status !== 404) wrong.push(`GET /api/v1/tracking/sessions/:id → ${s.status}`);
    expect(wrong).toEqual([]);
  });

  it('every page the supervisor may open — lists, and the details of their own site and team — leaves that worker out', async () => {
    const today = DateTime.utc().toISODate()!;
    const qs = `?from=${DateTime.utc().minus({ days: 30 }).toISODate()}&to=${DateTime.utc().plus({ days: 30 }).toISODate()}&date=${today}&month=${today.slice(0, 7)}&includeSimulated=true&limit=500&status=all&includeInactive=true`;
    const leaks: string[] = [];
    const visibleIds: Partial<Record<Scope, string>> = { ...mine, workplace: base.workplaceId, shift: base.shiftId };
    for (const r of registry.filter((r) => r.def.access === 'admin' && r.def.method === 'get' && expected.get(key(r))!.includes('S') && !r.fullPath.endsWith('/stream'))) {
      const path = r.fullPath.replace(':month', today.slice(0, 7));
      let url: string;
      if (!path.includes(':')) url = path + qs;
      else if (r.def.scope && visibleIds[r.def.scope]) url = path.replace(':id', visibleIds[r.def.scope]!) + qs;
      else continue;
      const res = await call('S', 'get', url);
      if (res.status >= 500 || res.status === 401 || res.status === 403) leaks.push(`GET ${r.fullPath} → ${res.status} ${res.body?.error?.code ?? ''}, so it was not checked`);
      const found = hiddenMarkers.filter((m) => (res.text ?? '').includes(m));
      if (found.length) leaks.push(`GET ${r.fullPath} shows the non-team worker (${found.join(', ')})`);
    }
    expect(leaks).toEqual([]);
  });

  it('a manager of the same site sees that worker (no team rule for managers)', async () => {
    for (const url of [`/api/v1/employees/${ids.otherWorker.id}`, `/api/v1/attendance/${hidden.attendance}`, `/api/v1/leave`, `/api/v1/tasks/${hidden.task}`, `/api/v1/loans/${hidden.loan}`]) {
      const r = await call('M', 'get', url);
      expect(r.status, url).toBe(200);
      expect(r.text, url).toContain(ids.otherWorker.id);
    }
    // ...and the supervisor still sees their own team.
    expect((await call('S', 'get', `/api/v1/employees/${ids.teamWorker.id}`)).status).toBe(200);
  });
});

describe('existing tokens follow changes at once', () => {
  it('a role change, a deactivation and a company suspension apply to tokens already handed out', async () => {
    const owner = await adminAgent(app);
    const extra = await addAdmin(owner, 'MANAGER', [base.workplaceId]);
    const t = await webToken(extra.email);
    const asExtra = (url: string) => request(app).get(url).set('Authorization', `Bearer ${t}`);
    await asExtra('/api/v1/attendance').expect(200);
    await owner.agent.patch(`/api/v1/team/${extra.id}`).set('X-CSRF-Token', owner.csrf).send({ access: 'ACCOUNTANT' }).expect(200);
    expect((await asExtra('/api/v1/attendance').expect(403)).body.error.code).toBe('ACCESS_DENIED');
    await asExtra('/api/v1/payroll/settings').expect(200);
    await owner.agent.post(`/api/v1/team/${extra.id}/status`).set('X-CSRF-Token', owner.csrf).send({ isActive: false }).expect(200);
    await asExtra('/api/v1/auth/me').expect(401);

    // A deactivated worker's phone token stops working, even before it expires.
    const w = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
    const wt = await mobileLogin(app, w.email);
    await request(app).get('/api/v1/me/assignment').set('Authorization', `Bearer ${wt}`).expect(200);
    await owner.agent.post(`/api/v1/employees/${w.id}/deactivate`).set('X-CSRF-Token', owner.csrf).send({ reason: 'left the company' }).expect(200);
    await request(app).get('/api/v1/me/assignment').set('Authorization', `Bearer ${wt}`).expect(401);

    // A suspended company: every account's existing token is refused (checked last: it closes the whole company).
    const w2 = await mobileLogin(app, ids.otherWorker.email);
    const setStatus = async (status: string) => {
      const r = await call('P', 'post', `/api/v1/platform/companies/${base.orgId}/status`, { status, reason: 'audit check' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    };
    await setStatus('SUSPENDED');
    try {
      for (const who of ['O', 'S', 'M', 'A'] as const) expect((await call(who, 'get', '/api/v1/auth/me')).status, who).toBe(403);
      expect((await request(app).get('/api/v1/me/assignment').set('Authorization', `Bearer ${w2}`)).status).toBe(403);
    } finally {
      await setStatus('ACTIVE');
    }
    // Suspension ended those sign-ins for good: reactivating the company does not bring them back.
    expect((await call('O', 'get', '/api/v1/auth/me')).status).toBe(401);
    await signInAll();
  });
});

/**
 * Every route × every identity, with ids nobody has (so allowed routes answer 404 / 400 and change nothing of
 * substance). Last in the file: allowed calls may still change a setting or two of this test company.
 */
describe('the code enforces the matrix for every route and every identity', () => {
  // "Sign out everywhere else" last, so it cannot end anything the sweep still needs.
  const routes = () => registry.filter((r) => expected.get(key(r)) !== 'PUBLIC').sort((a, b) => Number(a.fullPath.includes('/auth/sessions/')) - Number(b.fullPath.includes('/auth/sessions/')));

  it('without a token: 401 everywhere', async () => {
    const wrong: string[] = [];
    for (const r of routes()) {
      const res = await call('none', r.def.method, fill(r.fullPath));
      if (res.status !== 401) wrong.push(`${key(r)} → ${res.status}`);
    }
    expect(wrong).toEqual([]);
  }, 300_000);

  it('a platform administrator’s token is refused by every company route, and company tokens by every platform route', async () => {
    const wrong: string[] = [];
    for (const r of routes()) {
      const platformRoute = expected.get(key(r)) === 'PLATFORM';
      for (const who of (platformRoute ? ROLE_CODES : ['P']) as Who[]) {
        const res = await call(who, r.def.method, fill(r.fullPath));
        if (res.status !== 401) wrong.push(`${key(r)} as ${who} → ${res.status} ${res.body?.error?.code ?? ''}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 300_000);

  for (const who of ['E', 'S', 'M', 'A', 'O'] as const) {
    it(`as ${({ E: 'a worker', S: 'a supervisor', M: 'a manager', A: 'an accountant', O: 'an owner' } as const)[who]}: allowed exactly where the matrix says`, async () => {
      const wrong: string[] = [];
      for (const r of routes().filter((r) => expected.get(key(r)) !== 'PLATFORM')) {
        const allowed = expected.get(key(r))!.includes(who);
        if (allowed && r.fullPath.endsWith('/stream')) continue; // an open event stream; refusals are checked below
        const res = await call(who, r.def.method, fill(r.fullPath));
        const code = res.body?.error?.code;
        if (allowed && (res.status === 401 || (res.status === 403 && AUTH_CODES.has(code)))) wrong.push(`${key(r)} → ${res.status} ${code} (allowed for ${who})`);
        if (!allowed && res.status !== 403) wrong.push(`${key(r)} → ${res.status} ${code ?? ''} (expected 403 for ${who})`);
        if (res.status >= 500) wrong.push(`${key(r)} → ${res.status} (server error)`);
      }
      expect(wrong).toEqual([]);
    }, 300_000);
  }
});
