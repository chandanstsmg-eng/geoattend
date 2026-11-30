# User brief (condensed faithfully from the user's message, 30 Nov 2026)

Completely redesign the TimeSync Platform Admin dashboard into a premium, enterprise-grade SaaS command centre
(inspired by Stripe, Linear, Vercel, Ramp). Inside the existing project; keep all functionality, auth, APIs, data;
never replace real data with mock data. Cover the whole Platform Admin, not just colours. Must look hand-designed,
not like a generic AI template. Do not just turn boxes into rounded cards — reimagine layout and composition.

1. Design system. Premium, financial-analytics feel, whitespace, strong typography. Palette starting points: navy
   #10243A, deep navy #0B1929, blue #2563EB, cyan accent #22B8CF, bg #F5F7FA, surface #FFF, text #172B40, secondary
   #718096, success #12B886, warning #F59E0B, danger #EF4444. Avoid repetitive boxes, heavy borders, big radii,
   needless gradients; subtle shadows, layered surfaces, restrained accents, consistent spacing.
2. Collapsible sidebar: logo, PLATFORM badge, Overview, Companies, Billing, Plans, Editions, E-mails, Settings,
   Audit Log, Account. Expand/collapse, animated transitions, active indicator, tooltips when collapsed, hover
   states, admin profile at bottom, sign out, responsive mobile nav. All routes keep working.
3. Header: greeting, date, platform health status, last refresh time, global date range selector, notification
   centre, global company search, quick "create company", profile menu, compact command/search palette.
4. Executive KPIs (not a grid of identical cards): total/active/trial/suspended companies, total/active users; MRR,
   ARR, payments received, outstanding, overdue invoices, failed payments, upcoming renewals. Large numbers, small
   trend visuals, context labels, status indicators, historical comparisons only when real data exists, count-up.
   Never fabricate percentages/trends/comparisons.
5. Revenue analytics = visual centrepiece: monthly revenue, MRR, payments received, outstanding; smooth area +
   line charts, subtle gradients, tooltips, interactive legend (toggle series), animated transitions, readable
   axes, INR. Filters 7d/30d/90d/6m/12m/custom. Real history; otherwise informative empty state.
6. Subscription health: animated donut — Active, Trial, Ending soon, Grace, Expired, Suspended; totals, counts,
   %, health; hover, clickable legend, filters; health summary beside it.
7. Growth analytics: new companies over time, active company growth, employee growth, active users, supervisor
   growth, adoption; line/bar/compact trends; time filters; real history.
8. Financial command centre: collected, monthly revenue, outstanding, overdue invoices, failed payments, upcoming
   renewals; revenue performance chart, payment status distribution, recent payments, invoice monitoring,
   outstanding summary, renewal forecast from actual records; indicators successful/pending/failed/overdue/
   refunded; links to billing.
9. Activity timeline (vertical): new company, subscription activated, payment received, renewed, suspended,
   expired, admin actions, user activity — icon, company, description, time, status. Real-time via existing infra
   or efficient polling. Never simulate events.
10. Upcoming renewals: timeline or compact table — company, edition, status, renewal date, days remaining, payment
    status, manage action; attention indicators (approaching, grace, expired, suspended); quick filters; links.
11. Editions: donut or horizontal bars of companies per edition with counts and %; click → filtered company list.
12. Platform health: API, database, backend, background jobs, email service, last backup — real checks only;
    status indicator in the header; never green without verification.
13. Notification centre: failed payments, renewals, expired, suspended, system warnings, admin events; unread
    count, read/unread, timestamps, action links, mark read, mark all read.
14. Global search: companies, company administrators, subscriptions, invoices, billing records; quick actions:
    create company, view companies, manage subscriptions, open billing, audit logs. Respect permissions.
15. Customisable dashboard (only if clean): rearrange/show/hide widgets, save preferences, reset. Keep it fast.
16. CSV exports: companies, subscription summary, revenue & payments, overdue invoices; permissions; proper
    date/currency formatting.
17. Animations are a major part: page entrance, staggered sections, count-up, chart drawing; sidebar/active item/
    dropdown transitions; hover elevation, button states, animated tabs, filter changes, notification indicator,
    skeletons, modal/drawer transitions; progressive line drawing, animated donut, smooth updates, tooltips.
    Natural, short, no bouncing/flashing/constant motion, CSS over heavy libraries, respect reduced motion.
18. Responsive: large desktop, desktop, laptop, tablet, mobile (desktop primary). Mobile: collapsible nav,
    responsive charts, readable KPIs, responsive tables, touch-friendly, no horizontal overflow.
19. Inspect stack first. Reuse APIs, no duplicated backend, no needless tables, no broken contracts, no hardcoded
    business data, no sensitive data exposure, server-side validation, auth preserved, efficient queries +
    pagination, loading/empty/error states, accessibility, reusable components. Lightweight charts.
20. Performance: lazy-load non-critical sections, efficient charts, caching where right, no needless re-renders or
    requests, pagination, efficient aggregation queries.
21. QA: routes, company management, billing intact, accurate subscriptions, analytics match backend, date filters,
    chart interactions, notifications, search, export, responsive, auth secure, no console errors, no broken
    requests, no fabricated analytics, no placeholders. Test with empty DB, trial, active, expired, suspended,
    successful/failed payments, overdue invoices, different permission levels.
22. Hierarchy: 1 executive overview, 2 revenue centrepiece, 3 subscription health, 4 growth, 5 financial command
    centre, 6 platform health, 7 activity timeline, 8 renewals, 9 editions.
Deliverable: implement, test, refine and deliver the working result — not just a plan.
