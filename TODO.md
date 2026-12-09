# TODO

Goal: upload reports → fix any mapping → see a populated dashboard. In priority order.

## Next

1. **Keep all 12 months from T-12s.** The reader keeps only the latest month today. Needed for the
   NOI-by-month chart; already-confirmed reports must be read again.
2. **Read rent rolls and box scores.** Fills Units, Physical occupancy and Leased % on the Overview.
3. **Read budget columns from P&Ls.** Fills every "vs. Budget" comparison.
4. **Upload checks.** Flag duplicate files, a file named for the wrong property, and generic file
   names ("Report (3)") that don't match a property.

## Later

- **"Needs review" badge.** A count on a nav item (likely Reports) when reports are read but not
  confirmed, and a hint on an empty NOI tile ("4 reports to review"): unconfirmed reports don't
  count, and nothing says so today.
- Redesign the visual design of the Review page.
- Review: a side panel for jumping between reports.
- Read capex reports (Renovations, Capital pages).
- Collection rate (needs what was billed, not just what's owed) and DSCR (needs loan data).

## Before real customers

- Remove Start fresh: the `StartFresh` card in `components/app/settings.tsx` and
  `lib/workspace/start-fresh.ts`.
- `CLAUDE.md` still says `/prototype` is frozen; DJ said changes may affect it. Update or drop the line.
