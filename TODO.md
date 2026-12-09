# TODO

Goal: upload reports → fix any mapping → see a populated dashboard. In priority order.

## Next

1. **Connect the Overview to confirmed reports.** NOI, income and expenses per property and for the
   portfolio, from confirmed P&Ls and T-12s. Show the latest month with confirmed data (today the
   tile is fixed to the month being closed, so it can stay empty).
2. **Keep all 12 months from T-12s.** The reader keeps only the latest month today. Needed for the
   NOI-by-month chart; already-confirmed reports must be read again.
3. **Read rent rolls and box scores.** Fills Units, Physical occupancy and Leased % on the Overview.
4. **Read budget columns from P&Ls.** Fills every "vs. Budget" comparison.
5. **Upload checks.** Flag duplicate files, a file named for the wrong property, and generic file
   names ("Report (3)") that don't match a property.

## Later

- Redesign the visual design of the Review page.
- Review: a side panel for jumping between reports.
- Read capex reports (Renovations, Capital pages).
- Collection rate (needs what was billed, not just what's owed) and DSCR (needs loan data).

## Before real customers

- Remove Start fresh: the `StartFresh` card in `components/app/settings.tsx` and
  `lib/workspace/start-fresh.ts`.
- `CLAUDE.md` still says `/prototype` is frozen; DJ said changes may affect it. Update or drop the line.
