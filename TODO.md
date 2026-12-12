# TODO

Goal: RE-IQ creates real value for owners first: upload reports → see a populated dashboard → see
what needs attention. In priority order. Money (billing, pricing) waits until then.

## 1. Read reports and show the data

1. **Read rent rolls (next).** Rent rolls give the same counts as box scores (Units, Physical
   occupancy, Leased %) for properties that send one instead, plus loss to lease. Only unit counts,
   statuses and rents, never resident names. Follow the box score pattern: a `rent_roll` schema of
   its own in `lib/reading/layout.ts` (each report type has its own; one shared schema got too large
   for the API), counts read by code in `lib/reading/read.ts`, confirmed counts feeding
   `lib/workspace/occupancy.ts`. `rent_roll` is already an upload type; add it to `READABLE_TYPES` in
   `lib/reading/run.ts`. The OTP Test workspace has no rent roll
   yet: DJ uploads one to test.
2. **Read budget columns from P&Ls.** Fills every "vs. Budget" comparison.
3. **Financials page** (empty today): income, expenses and NOI by property and month, from the P&Ls
   and T-12s already read. DJ wanted income and expenses per property; the Overview shows NOI only.
4. **Read capex reports**, for the Renovations and Capital and debt pages (both empty today).
5. **Operations page** (empty today): DJ decides what it shows and which report it comes from.
6. Collection rate (needs what was billed, not just what's owed) and DSCR (needs loan data).

## 2. What needs attention

1. **Exceptions** (empty today): flag what changed and needs a look: NOI under budget, occupancy
   or leased falling, AR growing, a report missing for the month.
2. **Owner report** (empty today): the monthly summary an owner reads.
3. **"Needs review" badge.** A count on a nav item (likely Reports) when reports are read but not
   confirmed, and a hint on an empty NOI tile ("4 reports to review"): unconfirmed reports don't
   count, and nothing says so today.

## 3. Trust and legal

1. **Retention:** decide how long data is kept after an account closes (the code note says 90 days;
   nothing sets `orgs.cancelled_at` or deletes on a schedule) and whether original files are deleted
   automatically after a set time. Then build it and move it from roadmap to "In place today" on
   /security#retention. Add the Supabase backup period there once the plan is known.
2. **Legal:** Privacy Policy and Terms still show the draft banner and "For counsel" notes until
   counsel signs off (`LEGAL_DRAFT` in `lib/legal.ts`). Contact is contact@pivotstudio.app; no
   mailing address yet.
3. **Remove Start fresh** when DJ says: the `StartFresh` card in `components/app/settings.tsx` and
   `lib/workspace/start-fresh.ts`.
4. **"How RE-IQ reads reports" page, visual, on the website.** For DJ and to share with Brian. Step
   by step with a diagram: upload → private storage → names and bank numbers stripped → what is
   sent to Anthropic (cells only, which model) → what Claude returns (where the numbers are, never
   the amounts) → our code reads the numbers and checks them → an owner confirms → the dashboard.
   Also cover what Anthropic keeps and for how long, and what happens when a read fails. Likely
   /docs or a section linked from /security.

## 4. Emails (after collecting user feedback)

Nothing sends email today except Supabase's sign-up and password reset.
Ask users what they want first. Candidates: reports due (to property
managers), new reports in or something needs review (to owners), the monthly owner report.

## Before onboarding the first customer (Phase 2B follow-ups)

1. **Delete the 44 old production deployments on Vercel** (everything before Phase 2B, commits
   `c4f8079`…`6378aec`; IDs in `PHASE2B-DEPLOYMENT.md`). Keep the current production deployment and
   `4f62c6e` (`dpl_9wse…`, the only safe rollback). Leave the 11 branch previews. Risk until then:
   they run pre-2B code against the production database. Any Vercel team member (2 owners, 2 viewers)
   can open their URLs, where old Retry/Read again writes past the new attempt checks (old confirms
   already fail at the database), and an Instant Rollback to one of them would put that code in
   front of everyone. Never Instant Rollback past `4f62c6e`. Keep Vercel Authentication on for
   deployment URLs and the Skew Protection threshold in place until they're gone.
2. **Two-tab stale-confirm test in production.** Open a report's review in tab A; in tab B, Reports →
   ⋯ → Read again and wait for it to finish; in tab A click Confirm: it must be refused ("Refresh to
   check before trying again") and nothing confirmed. Then refresh and confirm. Covered by local
   tests; not yet seen in production.

## 5. Reliability

- **Upload checks.** Flag duplicate files, a file named for the wrong property, and generic file
  names ("Report (3)") that don't match a property.
- **Why a read failed.** Sentry shows only "reading.failed"; record the error type (never report
  contents) so a failure can be diagnosed without re-running it by hand.
- **Clean up abandoned uploads:** a file uploaded to the `incoming` bucket whose check never runs
  (tab closed mid-upload) stays there. A scheduled cleanup would remove it.
- **Isolation tests in CI**, so they don't depend on local Supabase running.

## Later

- Redesign the visual design of the Review page.
- Review: a side panel for jumping between reports.
- Billing and pricing (no Stripe yet).
