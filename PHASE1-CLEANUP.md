# RE-IQ — Phase 1 cleanup report

Date: December 10, 2026. Baseline: `b16f66fbf7d0a6c372cbe947e38c0b238b988077`, initially clean working tree.

## Executive summary

Removed the retired prototype and verified orphaned code without replacing it with new infrastructure or abstractions. Source size decreased by **8,085 lines (36.3%)**. Removed **48 files**, including all **21 prototype page routes**. Production routes remain intact. No dependencies were installed, added, or removed; every runtime package still has production consumers.

TypeScript, ESLint, the production build, and all **78 tests across 13 suites** pass. Tests used local Supabase at `127.0.0.1:55321`, never the production database. Start Fresh's UI and server-action files are byte-for-byte unchanged. No database schemas, migrations, environment configuration, security rules, financial calculations, or report-reading implementations were changed. Nothing was pushed or deployed.

Automated checks found no regression. Visual equivalence and interactive production workflows were not independently exercised in a browser; repository instructions reserve visual testing for DJ. The only production-facing copy edit removes obsolete demo claims from the Privacy page's Cookies paragraph.

## Before and after

| Metric | Before | After | Reduction |
|---|---:|---:|---:|
| Existing files from the baseline Git inventory | 240 | 192 | 48 (20.0%) |
| Repository files including this new report | 240 | 193 | 47 (19.6%) |
| Source files | 226 | 178 | 48 (21.2%) |
| Source lines | 22,268 | 14,183 | 8,085 (36.3%) |
| Application TS/TSX files | 187 | 139 | 48 (25.7%) |
| Application TS/TSX lines | 19,474 | 11,393 | 8,081 (41.5%) |
| Page and route-handler files | 52 | 31 | 21 (40.4%) |
| Runtime dependencies | 14 | 14 | 0 |
| Development dependencies | 10 | 10 | 0 |

Method: baseline from `git ls-files`; after counts exclude deleted files and include this report separately. Source extensions: `.ts`, `.tsx`, `.mts`, `.mjs`, `.css`, `.sql`, `.html`. Lines are physical lines, including comments and blanks. Application TS/TSX means files under `app/`, `components/`, and `lib/`. Generated output, dependencies, ignored environment files, and Git internals are excluded. These are maintenance-size metrics, not bundle-size measurements.

## Files and directories removed

All of `app/prototype/` (23 files):

- `layout.tsx`, `page.tsx`, `setup/[step]/page.tsx`.
- `(shell)/layout.tsx`.
- `(shell)/capital/page.tsx`, `(shell)/close/page.tsx`, `(shell)/decisions/page.tsx`.
- `(shell)/exceptions/page.tsx`, `(shell)/exceptions/[id]/page.tsx`.
- `(shell)/financials/page.tsx`, `(shell)/leasing/page.tsx`.
- `(shell)/managers/page.tsx`, `(shell)/managers/[id]/page.tsx`.
- `(shell)/operations/page.tsx`, `(shell)/overview/page.tsx`, `(shell)/owner-report/page.tsx`.
- `(shell)/properties/page.tsx`, `(shell)/properties/[id]/page.tsx`, `(shell)/properties/[id]/units/[unit]/page.tsx`.
- `(shell)/renovations/page.tsx`, `(shell)/renovations/[id]/page.tsx`.
- `(shell)/settings/page.tsx`, `(shell)/tasks/page.tsx`.

All of `components/prototype/` (23 files):

- `chart.tsx`, `close.tsx`, `derive.ts`, `evidence.ts`, `exceptions.tsx`, `financials.tsx`.
- `managers.tsx`, `metrics.tsx`, `month-end.tsx`, `notifications.tsx`, `numbers.ts`.
- `overview.tsx`, `portfolio.tsx`, `properties.tsx`, `pulse.tsx`, `renovations.tsx`.
- `seed.ts`, `settings.tsx`, `setup-steps.ts`, `setup.tsx`, `shell.tsx`, `store.tsx`, `ui.tsx`.

Other entirely unreferenced modules:

- `components/ui/empty-state.tsx`: unused `EmptyState` and `Skeleton`.
- `lib/email.ts`: unused application-level Resend sender and its private escaping helper. Supabase authentication email configuration and templates remain unchanged.

The removed directories contained the prototype's routes, layouts, redirects, navigation, mock records, seed data, state provider, calculations, UI, and inline illustration/style code. No separate exclusive asset directory or production configuration entry needed removal.

## Dead code and references removed

TypeScript language-service references, module resolution, repository searches, and final compilation were used together rather than relying on symbol-name searches alone.

| File | Removed |
|---|---|
| `components/ui/badge.tsx` | `Dot` |
| `components/ui/card.tsx` | `CardFooter` |
| `components/ui/controls.tsx` | `Textarea` |
| `components/ui/motion.tsx` | `Stagger`, `StaggerItem`, and their unused animation variants |
| `components/ui/table.tsx` | `useSort` and its unused React imports |
| `lib/format.ts` | `formatVarianceShort`, `formatVariance`, `formatPercent`, `formatPoints`, `formatSignedPercent`, `formatNumber`, `pluralize`, `joinList` |
| `lib/workspace/queries.ts` | Uncalled `getRecentUploads` query |
| `app/globals.css` | Unused light/dark `--link` token and `--color-link` alias |

Removed stale prototype/demo references from `proxy.ts`, `lib/uploads/match.ts`, `lib/workspace/kpis.ts`, `lib/workspace/context.ts`, `lib/workspace/account.ts`, `components/app/overview.tsx`, and the Privacy page. Updated `CLAUDE.md` and `TODO.md` to identify the canonical product, remove obsolete instructions, and explicitly preserve Start Fresh for the requested testing window.

All 14 runtime packages retain imports in production code. The 10 development packages serve existing framework, styling, typing, linting, local database, and test workflows. Package manifests and lockfile are unchanged.

## Validation results

| Check | Baseline | Final |
|---|---|---|
| TypeScript (`tsc --noEmit --incremental false`) | Passed | Passed |
| ESLint (`npm run lint -- --no-cache`) | Passed | Passed |
| Production build (`npm run build`) | Blocked by Turbopack local worker-port permission error | Passed: compilation, TypeScript, static generation, route output |
| Tests without configured local credentials | 37 passed; 41 skipped | Superseded by full local suite |
| Full local Supabase suite | First successful run after initial directory deletion: 78 passed | 78 passed, 13 suites; zero skipped |
| `git diff --check` | Clean working tree | Passed |
| Import and reachability scan | No production import into prototype | No unresolved local module imports or unreachable component/library modules |
| Prototype reference scan | Prototype source and stale references present | No runtime or instruction references; historical names only in this report |

The first local-database attempt failed because sandbox networking blocked requests; rerunning with approved local access passed. Initial build attempts encountered `Operation not permitted` when Turbopack tried to bind a worker port, including approved retries; the final approved build succeeded without configuration changes. Initial post-deletion TypeScript errors came from stale `.next/types` references. Running the installed framework's `next typegen` regenerated them, after which TypeScript passed. Generated artifacts are not committed.

The local test runner read credentials from local CLI status and checked the API hostname was loopback before setting `TEST_SUPABASE_*`. No secrets were printed or added to the repository. Tests cover existing financial/unit calculations, reading/redaction, upload validation, routing, rate limiting, invitations, RLS isolation, storage access, and internal-function access. No new tests were added solely to mirror deleted code.

## Intentionally preserved

- **Start Fresh:** `components/app/settings.tsx` and `lib/workspace/start-fresh.ts` match baseline bytes. Its owner gate, confirmation, action, and database implementation are unchanged. The destructive action was not invoked as part of this cleanup.
- **Authorization helpers:** `requireDashboardUser` and `requireUploader` in `lib/auth/access.ts:35` and `:42` have no current callers. Preserved under the explicit security-boundary constraint; review them with authentication work, not as an incidental deletion.
- **Organization rename action:** `lib/workspace/actions.ts:190` has no current repository caller. Preserved because retiring an exported server action and its associated database capability warrants a separate functional review. Its RPC/schema were not changed.
- **Legacy report compatibility:** `lib/workspace/financials.ts:37` calls `addMissingMonths` in `lib/reading/run.ts:72`. This is reachable behavior for persisted historical reads, not orphaned code. No production-data inspection was performed to establish whether migration is safe.
- **Both active UI families:** `components/app/ui.tsx` and `components/ui/*` have production consumers, including `components/workspace/*`. The latter directory is not an abandoned version of the product.
- **Shared upload matching, KPI definitions, and formatters:** retained wherever production consumes them, even when the prototype also used them.
- **Framework and indirect entry points:** routes/layouts, proxy, instrumentation, dynamic Sentry loading, configuration, and test setup/stubs were treated as roots or indirect consumers.
- **Production schemas, migrations, environment files, auth email templates, test files, and financial/report ingestion logic:** unchanged. Existing placeholder product pages remain intentional roadmap surfaces.

## Remaining complexity for a subsequent phase

These are review candidates, not authorization to implement changes.

| Concern and evidence | Suggested next step | Estimate / trade-off |
|---|---|---|
| Two active card/table/control families: `components/app/ui.tsx:17`, `:216`, `:407`; `components/ui/card.tsx:3`, `components/ui/table.tsx:6`, `components/ui/controls.tsx:11` | Inventory their visual and interaction differences; consolidate only genuinely equivalent pieces during future feature work. | 2–4 days plus visual checks. Reduces duplication, but wholesale migration risks design and accessibility regressions. |
| Currency formatting overlaps: `lib/format.ts:2`, `:12` and `lib/workspace/noi.ts:74`, `:82` | Agree on rounding/abbreviation behavior first, then share implementation only if outputs should match. | 0.5–1 day with boundary examples. A direct substitution could visibly change values. |
| File-size formatting uses decimal units in `lib/format.ts:17` and binary units in `lib/workspace/format.ts:8` | Decide the product convention before consolidation. | 0.5 day. Small maintenance gain; output changes require explicit approval. |
| Upload flows overlap in `components/app/add-reports.tsx`, `components/app/setup-properties.tsx`, and `components/uploads/upload-view.tsx` | Compare validation and queue transitions; share only demonstrated duplication while preserving the different setup/owner/uploader workflows. | 2–3 days investigation/refactor. Some differences are intentional; a universal uploader could increase complexity. |
| Large mixed-purpose modules: `components/app/ui.tsx` (518 lines), `components/app/setup-properties.tsx` (505), `components/app/review.tsx` (393) | Extract a cohesive unit only when a concrete change exposes a maintenance problem. | 1–3 days per focused change. File size alone does not justify splitting. |
| Unused authorization guards and rename action listed above | Decide their intended contract in a dedicated security/business-function review. | 0.5 day. Avoid treating lack of a UI import as sufficient reason to retire an authorization or mutation capability. |
| Reachable legacy read conversion | Establish persisted-data coverage and a migration/retirement plan before removing compatibility. | 0.5–1 day investigation; migration effort unknown. Removing it now could hide historical figures. |

## Risks, assumptions, and handoff

- Assumes the user-confirmed retirement of all prototype functionality; old prototype URLs now resolve to the standard missing-page behavior. No compatibility redirects were added.
- Repository-wide dependency analysis covers tracked source, static and literal dynamic imports, framework entry points, tests, and styles. It cannot prove the absence of consumers outside this repository; ambiguous exported server/security functions were retained.
- Automated checks do not establish pixel-perfect rendering or complete workflow coverage. DJ should review the production dashboard, setup/upload/review flow, settings, and Privacy copy before shipping. Start Fresh was preserved through byte comparison, not destructive execution.
- The baseline production build was environment-blocked, so no before/after build-size comparison is claimed. The final production build passes.
- No production data was inspected or modified. No schema/environment/dependency changes, push, deployment, or subsequent-phase refactor was performed.

Phase 1 implementation is complete and ready for review. Further changes require separate authorization.
