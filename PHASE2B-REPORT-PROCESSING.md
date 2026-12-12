# RE-IQ — Phase 2B: report-processing reliability and recovery

Date: December 11, 2026. Baseline: `6378aec` (completed Phase 2A; clean working tree). Reviewed `PHASE1-CLEANUP.md`, `PHASE2A-RELIABILITY.md`, repository instructions, current history, and the implementation before editing. No earlier Phase 2B work was present.

> **Status: deployed and verified in production, December 11, 2026 (UTC December 12).** Migrations applied, grants verified, `4f62c6e` released, production confirmation verified. Two follow-ups deferred to before the first customer. See the [deployment record](PHASE2B-DEPLOYMENT.md#deployment-record--december-11-2026-utc-december-12) and Section 12 below. Statements elsewhere in this report about nothing being deployed describe the state at implementation handoff.

## 1. Executive summary

Report processing now has database-enforced attempt ownership, expiring leases, bounded resource admission, and explicit manual recovery. An interrupted read becomes a visible failure on a subsequent review/report request. Merely visiting a page never retries a failed report or repeats an already claimed AI interpretation. Results must be persisted for the current, unexpired attempt before completion is logged. The final migration revokes direct access to the legacy confirmation RPC, closing the verified attempt-identity bypass while preserving its internal use by the replacement. Draining old workers remains a mandatory deployment gate because service-role direct writes are not fenced by the new RPCs.

The existing `report_reads` table and four statuses are sufficient. Added six metadata columns and four small database entry points (three processing functions and an attempt-aware confirmation overload); no queue, scheduler, dependency, separate worker, or service. Phase 2A's checked database results, safe errors, verified mutations, and conditional claiming are extended. Claiming moves into a transaction because admission limits, attempt counts, and row ownership must agree across invocations.

At implementation handoff, all three migrations were applied only to local Supabase and nothing was pushed or deployed; production deployment followed later (Section 12). Start Fresh and the report interpretation, extraction, redaction, financial-calculation, and dependency files remain unchanged. This implementation does **not** promise exactly-once AI execution or unattended recovery.

## 2. Existing lifecycle and confirmed weaknesses

The traced path is:

1. Browser upload helpers call `startUpload` with metadata. Authentication, property access, rate limits, file-size limits, and organization caps precede a signed write to the private incoming bucket.
2. `finalizeUpload` downloads the original, validates actual contents against extension (including macro rejection), strips image metadata, hashes/stores the file, and calls `record_upload`. The RPC rechecks permissions/object existence and serializes version numbering. Incoming cleanup is secondary. Phase 2A correctly retains storage after an uncertain recording outcome.
3. Next.js `after()` calls the reader after upload response. Setup and Reports also discover unread uploads through `loadReview`. Previously direct report visits neither restarted missing initial dispatch nor recovered interrupted work.
4. `readUpload` uses the service-role client after an authorized caller supplies an upload ID. Only the existing spreadsheet/CSV formats and supported report types are interpreted. PDF/photo and other unsupported types remain stored/downloadable.
5. `readReport` opens/redacts the workbook. `readLayout` asks Anthropic for structure, possibly first classifying an unknown report and/or correcting its family. The existing implementation makes at most three interpretation calls per attempt. Deterministic code extracts amounts, calculates checks, and returns draft results; AI never supplies the financial amounts.
6. The draft becomes `read` only after a checked save. Owners/members review and confirm it; only `confirmed` records contribute to financial views. Account overrides are stored separately. Legacy historical-month reconstruction reuses the saved layout without AI.
7. Retry previously claimed a failed row; reread deleted nonconfirmed reads and started over. Deletion removed storage before the upload row and cascading report-read record.

Independently verified Phase 2A's unique initial claim, conditional failed-state claim, error checking, row verification, and completion-after-save behavior. The review query already excluded failed reads from automatic dispatch; this was preserved rather than incorrectly treating it as an existing page-visit retry bug.

Confirmed gaps:

| Gap | Consequence before this change |
|---|---|
| No processing expiry or recovery metadata | Termination, thrown download failures, or failed final saves could leave `reading` forever. |
| Completion checked status but not attempt identity | An old worker could save into another worker's replacement `reading` row. |
| Reread deleted the draft | Concurrent requests could destroy work/history and create overlapping attempts. |
| Manual requests carried only upload ID | Delayed duplicate requests could start another attempt after the first had already failed. |
| SDK retry/timeout defaults were implicit | Requests could be repeated without an explicit application cost policy. |
| Unbounded `Promise.all` for processing batches | Large page visits could trigger excessive simultaneous work. |
| Confirmation identified only the read ID | Keeping a stable row while rereading would let stale review screens confirm replacement results unless separately fenced. |
| Historical backfill replaced the whole result without comparison | A concurrent replacement result could be overwritten by stale reconstruction. |
| Storage-first deletion | A database deletion failure could leave a report whose original was gone. Running readers were not coordinated with the logical deletion boundary. |

## 3. Revised lifecycle and recovery behavior

```text
Upload committed, no read
  -> initial claim (when capacity available)
  -> reading [new attempt UUID, count, start, ten-minute lease]
     -> current result durably saved -> read -> reviewed attempt confirmed
     -> processing failure saved -> failed
     -> process disappears/save unavailable -> lease expires
        -> next Setup/Reports/detail request marks failed/interrupted

failed -> explicit retry of observed attempt, after 30 seconds, if count < 3
read   -> explicit reread of observed attempt (confirmed is never eligible)
any    -> owner deletion removes upload/read; subsequent worker writes cannot recreate it
```

Recovery is opportunistic, not scheduled. Setup review, Reports, and direct report detail requests expire stale records before reading their state. No request means the stored status may remain `reading` beyond its lease, but expired workers are already forbidden from saving. The next applicable request exposes the interruption; it does not call AI again. The existing polling while reading supplies subsequent requests when the relevant screen remains open.

If initial `after()` dispatch is lost before claiming, the upload remains discoverable as unread. A later review/detail request dispatches it again. If capacity is full, initial work remains unread for a later request. Synthetic pending UI states do not represent durable claims.

A batch deduplicates IDs and tries at most two candidates. Database admission allows at most two unexpired reading attempts per organization across all server invocations. There is no waiting queue. Manual actions retain their existing request-bound execution and may run until the platform limit; denied admission returns an explicit message and requires another user request.

A failed report may be manually retried only while its cumulative attempt count is below three and its last completion is at least 30 seconds old. This is a conservative per-upload cap, not a rolling or consecutive-failure counter. Intentional rereads of a successfully read, unconfirmed report remain possible and increment the same count; if that reread fails with count at least three, further failure retries are blocked. No ordinary action resets this counter or deletes the draft to bypass the cap. Legacy rows begin at zero because their historical attempt counts are unknown. The UI displays the saved safe error and explains/disables exhausted retries.

Failure policy:

| Category | Behavior |
|---|---|
| Connection failure, server failure, HTTP 409 | `temporary`; manual retry only. |
| HTTP 429 | `rate_limit`; manual retry after cooldown (no automatic retry loop). |
| SDK timeout or HTTP 408 | `timeout`; manual retry only. Provider may still have performed work. |
| Missing API key, provider 401/403 | `configuration`; diagnose configuration before retrying. |
| Rejected provider request | `provider_rejected`; no automatic retry. |
| Workbook/layout/extraction failure | `invalid_report`; check the export before retrying. |
| Storage unavailable | `storage`; no AI call; manual retry. |
| Missing original (storage 404) | `source_missing`; ask for a new copy; no automatic retry. |
| Expired execution | `interrupted`; subsequent request exposes failure. |
| Database save unavailable | Retry the identical completion RPC once, never repeat AI; on continued failure, safe logs identify `persistence` and expiry provides recovery. |

Anthropic requests use an explicit 60-second timeout per call, `maxRetries: 0`, and SDK logging disabled. No automatic AI retry is justified at this scale: request termination or timeout can leave charges uncertain. Existing type-discovery/correction calls are retained and are not infrastructure retries. Two immediate attempts to persist the same result are safe and avoid an unnecessary AI rerun after a single transport failure.

## 4. Changes implemented and justification

- `lib/reading/run.ts`: transactional claim, attempt-fenced completion, bounded save retry, explicit provider limits, categorized safe failures, isolated two-candidate dispatch, and stale recovery. Logs include upload/attempt IDs, attempt count at start, category, and elapsed milliseconds. Start/completion/lease timestamps persist in the row. `reading.done` follows a successful completion acknowledgement only.
- `lib/reading/review.ts`, report-detail page: recovery runs before loading current states; readable unclaimed detail reports show pending and can dispatch initial work.
- `lib/workspace/actions.ts`: retry/reread carry the attempt observed by the user, check authorized data first, preserve the row, and surface claim refusal. Confirmation also carries that attempt. Report deletion verifies logical deletion before best-effort storage cleanup; cleanup failure has a distinct Sentry/log event.
- `lib/workspace/queries.ts`: fetch attempt identity/count for review and identity for report-row actions. Tenant-scoped reads and existing authorization remain intact.
- Review/report components: send observed attempt IDs, show failure explanations and retry limits, and remount review forms on attempt changes so previous draft edits cannot transfer to a new interpretation.
- Historical backfill adds a compare-and-swap check on the original JSON result. A conflicting reconstruction fails visibly rather than overwriting a new result. Overrides/confirmation are never changed by backfill.

These are the essential changes. A generic task abstraction, retry queue, scheduler, heartbeat, attempt-history table, distributed infrastructure, and administrative retry UI were deliberately not added. Metadata describes the latest attempt and cumulative count; existing logs/Sentry provide incident history.

## 5. Database migrations and deployment sequence

`20261211120000_report_processing_recovery.sql`:

- Adds nullable `attempt_id`, `started_at`, `lease_expires_at`, `completed_at`, and `failure_category`; adds nonnegative `attempt_count` with default zero.
- `claim_report_read`: locks the upload against deletion, serializes admission with a transaction-scoped per-org advisory lock, locks the read row, checks status and observed token, enforces cap/cooldown/capacity, and returns the newly claimed row. Unique upload ownership remains unchanged.
- `finish_report_read`: checks token, `reading` state, and database-time lease; persists success/failure atomically. Repeating the same acknowledged completion is idempotent, including after confirmation, without modifying the row again.
- `recover_report_reads`: converts expired `reading` rows for the supplied authorized organization to failed/interrupted. Legacy rows use `created_at + 10 minutes` until they have lease metadata.
- All three processing functions are security-invoker and executable only by service role. Existing table RLS and user read grants remain unchanged.

`20261211121000_confirm_read_attempt.sql` adds an authenticated, authorization-checked confirmation overload that locks/checks the observed attempt before invoking the existing confirmation implementation. Its internal call reuses the original authorization and override validation. The next migration retires direct legacy API access.

`20261211122000_retire_legacy_confirmation.sql` revokes execute on the two-argument function from PUBLIC, anon, authenticated, and service_role. This also blocks the one-argument call shape supplied by its default parameter. Its owner retains access, so the three-argument SECURITY DEFINER wrapper continues to call it internally. No function body, authorization check, or schema was duplicated.

All three migrations were applied and exercised locally (API `http://127.0.0.1:55321`, database `127.0.0.1:54322`). An integration test transaction restores the Phase 2A-compatible schema, retains a preexisting report, and replays all three exact migration files in order. It verifies legacy-report confirmation with a null historical attempt token, authorization, override validation, and privileges, then rolls back the rehearsal. This is validation of the full Phase 2B upgrade sequence, not a reset/recreation of the entire local Supabase stack. The final applied schema remains intact.

**Production approval was required and has since been given; see Section 12.** The final [deployment checklist](PHASE2B-DEPLOYMENT.md) replaces the earlier split/post-cutover proposal: gate all production-capable old execution paths, verify the drain, apply all three migrations in order during the outage, activate the reviewed new code, retire old deployment URLs, verify, then reopen. This uses existing platform controls and the repository's schema-before-code convention. It avoids introducing permanent maintenance infrastructure or selectively skipping migration files.

The final migration intentionally breaks old application confirmations. Do not apply it during ordinary live old-version operation. Keep the additive schema and revocation on rollback; the old application also lacks write fencing, so a Phase 2A code rollback is not safe. Restoring the legacy grant was tested inside a rolled-back transaction and demonstrably reopens the bypass. Do not drop the legacy function body: the new wrapper uses it internally.

## 6. Concurrency and idempotency guarantees

Under the new application version, after legacy API access is revoked and old invocations are drained:

- One database claim owns an attempt. Repeated initial requests do not reprocess rows that already exist.
- Concurrent/delayed manual requests with the same observed token admit at most one replacement attempt, even if the replacement subsequently fails before a duplicate request arrives.
- Only the current, unexpired attempt can change a reading row to read/failed. Expired or superseded success and failure writes are rejected. Absence/deletion never causes a completion insert.
- Confirmation and reread serialize on the read row. Whichever wins determines the valid state; confirmed records cannot be reread. A stale review screen cannot confirm a different attempt.
- A successful delete cascades away the read. Concurrent claims serialize against the upload deletion; concurrent completion either commits before deletion or affects no surviving row.
- Duplicate completion requests safely acknowledge an already-persisted identical result. Completion events may repeat if acknowledgement is retried; they do not imply unique external execution.
- Admission is cross-invocation and per organization, not a process-local semaphore. Expired workers cease to own database writes; this is a limit on live leases, not proof that all provider-side work has stopped.

## 7. Remaining failure windows and operational limitations

- **No exactly-once guarantee:** a provider can accept/charge a request before a worker dies or loses its response. A later explicit retry may charge again. Type discovery may succeed before a later call fails. External work and Postgres are not one transaction.
- If AI succeeds but both completion requests fail before persistence, the result is lost when the process exits. The row becomes recoverable after expiry; a manual retry may repeat paid work. If persistence committed but acknowledgement was lost, the idempotent second save recognizes it; if both acknowledgements are lost, the next query can still show the stored result.
- Next.js `after()` extends the current invocation; it is not durable dispatch. It remains bounded by the platform's execution limit. See [Next.js after documentation](https://nextjs.org/docs/app/api-reference/functions/after) and the installed `node_modules/next/dist/docs/01-app/03-api-reference/04-functions/after.md`. SDK retries/timeouts were also checked against the installed SDK and [Anthropic SDK source](https://github.com/anthropics/anthropic-sdk-typescript/blob/main/src/client.ts).
- There is no scheduler or liveness guarantee without subsequent requests. Existing polling is sufficient for small, attended batches; unseen reports can wait. Manual retry is intentionally explicit.
- A ten-minute lease does not interrupt CPU work or guarantee provider cancellation. Each AI call has a 60-second timeout; existing classification/correction can make three calls. Database/storage network waits and workbook parsing remain subject to runtime/platform limits. A very slow valid report may require operational investigation rather than unlimited retries.
- Per-org admission is not a global account-level API quota. Different organizations can process concurrently. Rate-limit failures are visible and bounded per upload; a global quota controller is deferred until measured demand warrants it.
- Expired metadata on an inactive organization is not cleaned by a scheduler. Latest-attempt metadata overwrites the prior attempt's timestamps/category on an explicit new claim; there is no permanent attempt ledger.
- Logical deletion and object storage are not atomic. A cleanup failure after deletion leaves an orphaned private object and a log event, requiring operational reconciliation. An uncertain database-delete acknowledgement leaves storage intact. This avoids a surviving report with a deliberately removed original, but does not claim physical erasure on every successful logical deletion. Already-downloaded/provider-submitted data cannot be recalled.
- Existing upload-record uncertainty/orphan reconciliation, property/account bulk deletion atomicity, list-size limits, and request-time historical reconstruction remain Phase 2A deferred findings. No unrelated transaction framework was added.

## 8. Regression tests and validation results

Targeted tests cover actual separate local database invocations, not merely simulated in-process locking:

- `tests/report-processing-db.test.ts`: concurrent initial claims; interrupted/legacy recovery; live-lease and org-scoped recovery; expired results; stale success/failure results; delayed and concurrent retries; three-attempt bound; idempotent persistence acknowledgement; confirmed-result/override preservation; confirmation/reread races; stale review confirmation; cross-tenant read/confirmation denial; deletion/claim/completion races; cross-invocation capacity; historical-backfill conflicts.
- `tests/reading-reliability.test.ts`: failed result/failure saves, exact same-payload bounded persistence retry, no repeat AI, explicit SDK settings, temporary/permanent/rate-limit/timeout/configuration categories, missing versus unavailable storage, safe diagnostics, stale completion, recovery without AI, bounded/deduplicated dispatch, and existing historical failures.
- `tests/reading-review.test.ts`: recovery ordering, lost initial dispatch, no automatic failed retry, direct detail recovery/pending states, unsupported/inaccessible reports, and failed recovery queries.
- Mutation tests cover authorization prerequisites, observed tokens, confirmed/reading protection, claim refusal, confirmation token forwarding, and database-first deletion/cleanup outcomes. Function-access tests reject processing RPC calls by anonymous and authenticated users. Existing isolation/parsing/redaction/calculation tests remain in the full suite.

| Check | Final result |
|---|---|
| TypeScript (`tsc --noEmit --incremental false`) | Passed |
| ESLint (`npm run lint -- --no-cache`) | Passed |
| Production build (`npm run build`) | Passed compilation, TypeScript, static generation, and route output |
| Full local Supabase suite | **210 passed, 20 test files, zero skipped** (53 more tests than Phase 2A; includes final migration/rollback tests) |
| Local migrations | All three applied; complete Phase 2B upgrade sequence replayed transactionally against existing data |
| `git diff --check` | Passed |
| Preserved-file comparison | Start Fresh/settings, parsing/layout/redaction, financial arithmetic, manifest and lockfile unchanged |

All AI requests are mocked in automated tests; no paid API call or production customer report was used. The local runner reads local CLI credentials without printing them, rejects non-loopback URLs, overrides test/application Supabase settings, and disables real Anthropic/Sentry credentials. No browser was opened, following repository instructions; DJ retains visual review.

Initial local test access was blocked by sandbox networking and passed with approved loopback access. The second local migration needed approved access for CLI telemetry. The build initially hit a Turbopack local worker-port sandbox error, including its cached failure on retry; moving generated `.next` output to a temporary backup and rebuilding with approved access resolved it. No build configuration/dependency changes were made.

## 9. Before-and-after codebase metrics

Metrics use Phase 1/2A's method: tracked baseline files versus tracked plus nonignored additions, physical source lines including comments/blanks; source extensions `.ts`, `.tsx`, `.mts`, `.mjs`, `.css`, `.sql`, `.html`. Generated output, dependencies, local credentials, and temporary runners are excluded. This report counts as a repository file, not source. 

| Metric | Before | After | Change |
|---|---:|---:|---:|
| Repository files, including reports/checklist | 202 | 209 | +7 |
| Source files | 186 | 191 | +5 |
| Source lines | 14,914 | 15,564 | +650 (4.4%) |
| Application TS/TSX lines | 11,610 | 11,667 | +57 (0.5%) |
| Test source lines | 1,643 | 2,120 | +477 |
| Migration files | 15 | 18 | +3 |
| Runtime / development dependencies | 14 / 10 | 14 / 10 | Unchanged |
| Automated tests | 157 | 210 | +53 |
| Test files | 18 | 20 | +2 |

Most source growth is targeted regression coverage and the 116 lines of local migrations. The proposal is now the third canonical migration; there is no separate post-cutover SQL copy. No generalized processing framework was introduced.

## 10. Risks, assumptions, and deferred findings

- Ten-minute expiry, 30-second manual cooldown, three-attempt failure cap, two live attempts per org, and 60-second provider-call timeout are conservative initial policies, not production performance measurements. Observe duration/category logs before tuning them.
- Attempts are counted at claim time, including failures before AI. This favors bounded spend and simple recovery over unlimited availability. Support intervention or a checked new export is appropriate when exhausted; no automatic bypass is supplied.
- Logs intentionally omit report contents, filenames, financial values, personal data, raw provider responses, and credentials. Existing logger/Sentry behavior is reused. Database outages may prevent recording a failure category in the row; sanitized logs and later interrupted recovery are the fallback.
- Framework/process termination is modeled through abandoned claims, expired leases, and late writes; tests do not claim a live Vercel termination experiment or provider billing verification.
- Direct legacy confirmation is now revoked in the canonical schema. The internal function body remains owner-callable. Old worker direct-write behavior still makes a verified drained cutover essential; no production drain has been performed. RLS/authorization and RPC grants are tested locally.
- Optional future enhancements: measured timeout tuning, a full attempt ledger, orphan-object reconciliation, and a durable dispatcher if unattended completion becomes a demonstrated requirement. None is necessary to provide the implemented current-scale safety/recovery guarantees, and none was implemented.
- Start Fresh action/settings, report parser/layout/redaction, financial arithmetic, package manifest, and lockfile were byte-compared with baseline and preserved. No subsequent audit phase was implemented.

Phase 2B implementation and the follow-up investigation are stopped for review. The deployment gates in Section 11 remain mandatory. No push or deployment was included at that point (see Section 12).


## 11. Final resolution: legacy RPC retirement and deployment safety

### Confirmed defect and implemented fix

The initial follow-up reproduced an attempt-identity bypass: after attempt A was replaced by B, the three-argument RPC rejected A's stale token with `42501`, but the two-argument RPC still confirmed B without verifying what the caller reviewed. This did not bypass tenant membership checks; it bypassed the concurrency contract for otherwise authorized readers.

The approved implementation is now [20261211122000_retire_legacy_confirmation.sql](supabase/migrations/20261211122000_retire_legacy_confirmation.sql):

```sql
revoke execute on function public.confirm_report_read(uuid, jsonb)
  from public, anon, authenticated, service_role;
```

The original body remains available only through privileged internal execution. The replacement's SECURITY DEFINER owner can call it, retaining its identity/reader/status checks, row locking, override JSON validation, confirmation timestamps, and confirmed-by identity. No duplicated confirmation implementation or additional infrastructure was introduced.

### Final verification

`tests/report-processing-db.test.ts` now asserts permanent denial of both legacy API call shapes and denial for service-role direct RPC execution. The stale token is rejected; the correct replacement token succeeds and persists overrides. Existing tests also verify cross-tenant denial, confirmation/reread races, and confirmed-result preservation. Added explicit member acceptance and uploader denial; function-access tests cover anonymous legacy/replacement denial.

The complete migration-sequence integration test runs the actual three migration files from a transactionally restored Phase 2A-compatible schema with an existing synthetic read. It verifies effective privileges and correct confirmation of legacy rows whose historical attempt is null. Invalid overrides still raise `23514`; unauthorized identities and stale attempts remain denied. The rehearsal rolls back without losing local data. Normal PostgREST calls then verify that the final committed schema still rejects the legacy API and accepts the replacement.

The test also temporarily restores authenticated legacy execution inside the transaction and verifies it succeeds, proving that a grant-based rollback reopens the bypass. That unsafe test grant is rolled back; it is not present in the final local schema.

Final results: **210/210 tests in 20 files**, no skips; TypeScript, ESLint, production build, and diff checks pass. The focused processing/access suites pass **39/39**. The migration replay requires local `psql` and `TEST_SUPABASE_DB_URL`, rejects non-loopback database URLs, and was run with local CLI credentials kept out of logs. AI requests remain mocked; no production reports or paid API calls were used.

### Remaining deployment gate

Tests still deliberately demonstrate that Phase 2A-style direct service-role writes can overwrite a newer attempt and old reread deletion can remove a new claim. Legacy RPC revocation does not revoke table-write authority or cancel existing calls. A normal rolling deployment or production-alias switch therefore cannot establish the new guarantees.

The concise [production checklist](PHASE2B-DEPLOYMENT.md) specifies the repository's actual dispatch surfaces, Vercel `main` release behavior, local versus production Supabase distinction, three ordered migrations, effective-grant verification, and rollback restrictions. Its sequence is: approved access gate → verified old-runtime/database drain → all three migrations → reviewed new application → retirement of old production-capable deployment URLs → verification → reopen. This supersedes the earlier proposal to leave retirement outside the normal migration directory until after cutover.

Production duration, access-control availability, old deployment IDs, and live invocations have not been inspected or changed. These are approval/preflight inputs; if they cannot establish a verified gate/drain, stop rather than assume safety. Existing platform controls suffice if verified; no permanent maintenance mode, queue, service, or new deployment infrastructure has been implemented.

At handoff, all three migrations were applied locally only and no production action had been performed. Production deployment followed; see Section 12.

## 12. Production deployment and verification

Full evidence is in the [deployment record](PHASE2B-DEPLOYMENT.md#deployment-record--december-11-2026-utc-december-12). Summary:

- **Pre-flight:** production ran `6378aec` with none of the Phase 2B functions. Migration history matched locally for all 15 earlier migrations, with only these three pending, and a remote dry run listed exactly them. The dev server was stopped, there had been no production requests for 2 hours, and no reads were in progress.
- **Migrations:** applied in order by DJ (`supabase db push --remote --yes`). History now matches for all 18. Effective grants are as designed: the legacy two-argument RPC is denied to anon, authenticated and service_role; the replacement is authenticated only; processing RPCs are service_role only.
- **Release:** `4f62c6e` went live, and the documentation-only `017ec33` followed with identical code. The Skew Protection threshold was set to the release, closing a path the original checklist missed: Skew Protection was on with a 12-hour max age, so old tabs could have stayed on old server actions.
- **Verified in production:** two uploads read with attempt metadata, without failure or superseded events. DJ confirmed both, a T-12 and a box score. Both are stored as confirmed against their latest read and meet the dashboard queries' requirements (12 T-12 months with NOI, no overlap; valid box-score units and occupancy).
- **Deferred, before the first customer (`TODO.md`):** the two-tab stale-confirmation test in production (covered locally), and deletion of the 44 pre-Phase 2B production deployments. Until then, signed-in Vercel team members could run old code from those URLs, and an Instant Rollback past `4f62c6e` would be unsafe. Deployment protection and the Skew threshold stay in place.

Phase 2B is closed. Phase 2C has not been started.
