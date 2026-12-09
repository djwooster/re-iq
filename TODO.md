# TODO

Goal: upload reports → fix any mapping → see a populated dashboard. In priority order.

## Now

- **Fix reading (broken 2026-12-08, not pushed).** Adding box scores made the form Claude fills in
  too large; Anthropic rejects every read ("compiled grammar is too large"). Ask only the questions
  that fit the report type. Blocks the box score test below.
- **Test box scores (built 2026-12-08, not yet checked by DJ).** Reports → To review: Copper Mill's box
  score (OTP Test workspace). Confirm it; the Overview should show 180 units, 94.4% physical
  occupancy and 95.0% leased for Copper Mill.
- **"How RE-IQ reads reports" page, visual, on the website.** For DJ and to share with Brian. Step
  by step with a diagram: upload → private storage → names and bank numbers stripped → what is
  sent to Anthropic (cells only, which model) → what Claude returns (where the numbers are, never
  the amounts) → our code reads the numbers and checks them → an owner confirms → the dashboard.
  Also cover what Anthropic keeps and for how long, and what happens when a read fails. Likely
  /docs or a section linked from /security.

## Next

1. **Read rent rolls.** Box scores are read (Units, Physical occupancy, Leased %). Rent rolls give
   the same counts for properties that send one instead, plus loss to lease; only unit counts and
   statuses, never resident names.
2. **Read budget columns from P&Ls.** Fills every "vs. Budget" comparison.
3. **Upload checks.** Flag duplicate files, a file named for the wrong property, and generic file
   names ("Report (3)") that don't match a property.

## Later

- **"Needs review" badge.** A count on a nav item (likely Reports) when reports are read but not
  confirmed, and a hint on an empty NOI tile ("4 reports to review"): unconfirmed reports don't
  count, and nothing says so today.
- Redesign the visual design of the Review page.
- Review: a side panel for jumping between reports.
- Read capex reports (Renovations, Capital pages).
- Collection rate (needs what was billed, not just what's owed) and DSCR (needs loan data).
- Income and expenses per property: DJ wanted them; the Overview shows NOI only (tile and table).
  Decide: table columns, or the property page.
- Clean up abandoned uploads: a file uploaded to the `incoming` bucket whose check never runs (tab
  closed mid-upload) stays there. A scheduled cleanup would remove it.

## Before real customers

- Retention: decide how long data is kept after an account closes (the code note says 90 days;
  nothing sets `orgs.cancelled_at` or deletes on a schedule) and whether original files are deleted
  automatically after a set time. Then build it and move it from roadmap to "In place today" on
  /security#retention. Add the Supabase backup period there once the plan is known.
- Legal: Privacy Policy and Terms still show the draft banner and "For counsel" notes until counsel
  signs off (`LEGAL_DRAFT` in `lib/legal.ts`). Contact is contact@pivotstudio.app; no mailing address yet.
- Remove Start fresh: the `StartFresh` card in `components/app/settings.tsx` and
  `lib/workspace/start-fresh.ts`.
- `CLAUDE.md` still says `/prototype` is frozen; DJ said changes may affect it. Update or drop the line.
