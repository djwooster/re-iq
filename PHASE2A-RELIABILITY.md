# RE-IQ — Phase 2A: database error handling and reliability

Date: December 10, 2026. Baseline: `a637518532ce9b482f7716d9c09bfb1000f93edb` (clean working tree, completed Phase 1).

## 1. Executive summary

Production reads now distinguish database failure from successful empty results. A failed financial query, incomplete financial response, or unavailable historical source stops the affected view rather than silently reducing its totals. Authentication service and membership failures no longer masquerade as signed-out users or missing permissions. Targeted writes verify their affected rows, and background report reads cannot log completion before their result is saved.

The implementation uses one 29-line shared result-checking module, the existing logger/Sentry integration, and Next.js's native error boundary. It adds no dependencies, repository layer, transactions, job infrastructure, pagination, or migration. Successful financial calculations, report interpretation, access rules, and UI rendering are preserved. Failure states now communicate unavailability or uncertainty explicitly.

**Validation: TypeScript, ESLint, production build, and all 157 tests in 18 test files pass.** This includes the original 78 tests and 79 additional regressions. All database tests used local Supabase at `http://127.0.0.1:55321`; no tests or destructive operations were run against production. Start Fresh's implementation and settings UI remain byte-for-byte unchanged. Nothing was pushed or deployed.

The changes improve failure correctness, not atomicity or availability. Multi-step operations may still partially complete, and an interrupted background read may still require intervention. Those limits are explicitly deferred below.

## 2. Confirmed findings

References below point to the resulting files and line numbers, where the verified issues were addressed. The baseline commit above preserves the original implementations.

| Finding | Evidence and original failure behavior | Change |
|---|---|---|
| Failed reads appeared empty | `lib/workspace/queries.ts:52`, `:63`, `:76`, `:151`, `:166`, `:178`: queries discarded `error`; parallel results were individually unchecked. Empty properties, absent reports, missing uploaders, and unread statuses could be inferred from outages. | Every query and every parallel branch is checked before consuming data. Successful empty arrays and missing single records retain their existing meaning. |
| Infrastructure failure became an access decision | `lib/auth/access-rules.ts:5`, `:37`; `lib/auth/access.ts:15`; `lib/workspace/context.ts:28`, `:50`; `lib/supabase/proxy.ts:28`: claims and membership errors were ignored. | Verified claims separate missing/invalid credentials from service errors; membership errors throw before routing or authorization decisions. Missing joined organization data also fails rather than resembling unfinished setup. |
| Financial data could silently become empty or incomplete | `lib/workspace/financials.ts:29`, `:43`, `:53`; `lib/workspace/occupancy.ts:12`, `:23`: failed reads returned empty maps; unusable confirmed records were skipped. | Financial inputs fail explicitly on query errors, incomplete counted responses, unusable confirmed figures, or missing required occupancy data. Genuine zero and null values retain their distinct meanings. |
| Historical retrieval failures reduced financial coverage | `lib/reading/run.ts:83`, `:93`, `:102`: missing files, failed queries, failed writes, and parsing exceptions returned a partial map. The caller could fall back from a historical report to its single stored month. | Require every requested read, its necessary source, usable reconstructed months, and successful persistence. No partial map is returned. Concurrently filled months are reused. |
| Account deletion trusted failed prerequisite queries | `lib/workspace/delete-account.ts:22`, `:27`: `(owners ?? []).every(...)` evaluates true for an empty array after a failed lookup, potentially classifying the caller as the last owner. A failed file query could also skip storage cleanup. | Stop before deletion on lookup failure, truncated results, or a missing expected owner. This was verified with failure injection without invoking destructive production operations. |
| Targeted writes could report success without changing a row | `lib/workspace/actions.ts:57`, `:92`, `:105`, `:137`, `:317`; `lib/workspace/delete-account.ts:36`: updates/deletes checked errors but did not verify affected rows. | Targeted writes request `id` and require `.single()`. Zero-row responses fail. A local PostgREST regression verifies the distinction between successful empty lookup and unsuccessful targeted update. |
| Some mutation outcomes were ignored | `lib/workspace/actions.ts:169`, `:335`: invite revocation ignored its boolean result; rereading ignored failure to clear the old draft. | A false revocation result is not reported as a successful revocation. Failed draft deletion prevents the next read and success refresh. Existing idempotent RPC contracts remain intact. |
| Report processing could claim completion after failed persistence | `lib/reading/run.ts:32`, `:40`, `:54`: claim, failed-state, and final-result writes did not consistently verify their outcomes; `reading.done` could follow a failed save. | Conditional claims verify ownership of the work; result and failure-state writes require an affected row. Completion is logged only after persistence. Duplicate claims still yield to the other reader. |
| Upload outages looked like permission denial | `lib/uploads/actions.ts:56`, `:80`, `:107`, `:139`, `:169`: property/access lookups and recording errors could become `NO_ACCESS` or unavailable-file messages. | Check the lookups; recognize the RPC's explicit access verdicts. Only the known `not_allowed` database rejection maps to upload denial; infrastructure failures communicate unavailability or uncertain completion. |
| Rollback/cleanup could conceal or worsen the original outcome | `lib/uploads/actions.ts:139`, `:155`: rollback errors were unchecked; an RPC transport error triggered deletion even if the server might have committed. Temporary cleanup could throw after a successful upload. | Retain report storage when commit outcome is uncertain. Roll back definite constraint/permission rejections only. Log cleanup failures separately without overwriting the main result. |
| Auth failures were misleading or silent | `lib/auth/actions.ts:38`, `:75`, `:161`, `:172`, `:184`; `lib/auth/invites.ts:31`; `app/auth/callback/route.ts:14`: outages could appear as wrong credentials, expired codes/sessions, unusable invites, or successful sign-out. | Separate recognized credential/validation failures from service failures. Log failures safely; verify sign-out. Callback and proxy failures return a non-cacheable 503 instead of redirecting based on incomplete access information. |
| Failure presentation and sanitization were inconsistent | `app/error.tsx:3`; `lib/supabase/result.ts:12`; `lib/waitlist.ts`: no application error boundary explained data uncertainty, and the waitlist helper constructed exceptions containing raw response bodies. | Native retryable error UI, sanitized exceptions, static operation logs, and no raw waitlist response body in exceptions. |

### Repository-wide investigation coverage

The inventory included production `.from(...)`, `.rpc(...)`, `.auth.*`, `.storage.*`, raw REST calls, their consumers, parallel branches, and catch blocks. It also inspected the SQL definitions of called RPCs to distinguish expected business rejections, void/idempotent operations, and boolean results. No SQL was changed.

| Surface | Operations reviewed |
|---|---|
| `lib/workspace/queries.ts` | All property/company/threshold lists, manager people/access/invites, property reports, period/latest uploads, uploader properties/history, report reads, unread uploads, report lists and individual reports. |
| `lib/workspace/context.ts`, `account.ts` | Workspace/uploader memberships, joined organizations, upload context, account/team lookup, AccessDenied-only catch. |
| `lib/workspace/financials.ts`, `occupancy.ts` | Confirmed report reads, completeness, historical-month recovery, conversion to dashboard inputs. |
| `lib/workspace/actions.ts` | Every property CRUD mutation, invitation RPC, uploader-access RPC, name/setup/org RPC, threshold replacement, confirmation, retry/reread, storage removal and report deletion. |
| `lib/workspace/delete-account.ts`, `start-fresh.ts` | Owner/file prerequisites, storage deletion, organization/user deletion, sign-out; every Start Fresh step reviewed and intentionally preserved. |
| `lib/auth/access.ts`, `access-rules.ts`, `lib/supabase/proxy.ts`, `proxy.ts` | Claims verification, memberships, role resolution and session-refresh routing. |
| `lib/auth/actions.ts`, `invites.ts`, `app/auth/callback/route.ts` | Password/OTP/signup/OAuth/reset/update/sign-out, invitation acceptance, authorization after code exchange. |
| `lib/auth/rate-limit.ts` | Both concurrent limiter RPC calls; existing logged fail-open/fail-closed behavior is deliberate and retained. |
| `lib/reading/run.ts` | Upload/existing-read lookup, claim, storage download, successful/failed-state writes, parallel read dispatch, historical lookup/download/reconstruction/save. |
| `lib/uploads/actions.ts`, `send.ts` | Property/access lookup, upload signing, browser transfer, incoming download, report storage, recording, rollback, cleanup and signed downloads. |
| `lib/waitlist.ts`, `app/(marketing)/actions.ts` | Raw REST insertion, HTTP and transport failure, safe public response, anti-bot honeypot. |
| Supabase client factories | Server/client/admin configuration and cookie handling; the Server Component cookie-write catch is an existing framework convention, not a swallowed database failure. |

## 3. Implementation and justification

- Added `databaseResult(request, operation)` for checked reads and writes whose failure is exceptional. It awaits the existing Supabase operation, checks returned errors, catches rejected transport promises, logs a static operation name, and throws a sanitized `DataUnavailable`. Repeated query checks across the codebase justify this small utility; it does not own queries, retries, permissions, or business rules.
- Added `app/error.tsx` using the installed Next.js version's native `retry` callback. It explains that the data could not be verified and offers retry. It never displays provider errors. Existing successful page markup and financial calculation modules were not rewritten.
- Proxy and OAuth callback failures receive explicit 503 responses because they execute outside the React boundary. The proxy preserves already-refreshed response cookies when a subsequent membership lookup fails. Next's internal control-flow exceptions are not converted into callback service errors.
- Existing form/action result shapes remain intact. Validation and owner checks still happen in their established locations. Unexpected mutation errors are logged and return safe uncertainty messages, or throw when a prerequisite cannot be established. Targeted `.select("id").single()` checks prevent zero-row successes.
- Exact counts are requested only for critical financial inputs and destructive prerequisite inventories: property lists, confirmed financial/occupancy reads, account-owner/file lists, and property-file deletion lists. If a response is capped, it fails explicitly. This adds a count, not pagination or a new fetching layer.
- The historical-month compatibility path remains the existing request-time reconstruction path; this phase checks its result instead of performing a historical migration. Failure to recover required months blocks the dashboard.
- Incoming-file cleanup is secondary to a committed upload. Its failures are observable but do not tell users to repeat an already-successful upload. Conversely, an uncertain record-write outcome is never presented as definite success or definite lack of permission.
- Updated `CLAUDE.md` with these conventions and the intentional Start Fresh retention window.

## 4. Error-handling convention

| Outcome | Application behavior |
|---|---|
| Successful query with rows | Use the returned data, retaining existing calculations and rendering. |
| Successful query with no rows | Return the existing empty collection, null record, or no-membership state. `maybeSingle()` absence is not an infrastructure error. |
| Invalid/missing authentication | Treat as signed out only for recognized missing/invalid/expired session conditions. |
| Verified authorization denial | Preserve AccessDenied, owner guards, RLS, and known RPC access verdicts. Never infer denial from a failed lookup. |
| Validation/business rejection | Return the established safe field/action message. Known RPC rejections are matched to their documented codes and messages, not arbitrary provider text. |
| Unexpected query/infrastructure failure | Log a static event/operation; throw `DataUnavailable` to the native error boundary, or return a safe action failure. Proxy/callback returns 503. |
| Financial response is truncated or required confirmed data unusable | Stop the view. No empty-map fallback, silent omission, or substitution of missing values with zero. |
| Write affects no required row | Fail the action; do not refresh or log completion as if it succeeded. |
| Mutation outcome uncertain after transport failure | Tell the user completion could not be confirmed; recommend checking the current state before retrying. Do not perform destructive compensation based on an assumption of rollback. |
| Secondary cleanup fails after a confirmed operation | Log separately; preserve the confirmed main outcome. |

Logs introduced here contain static event names and operation labels, not SQL, raw provider messages, payloads, file contents, financial values, tokens, passwords, or email addresses. Existing safe identifier-only reading events remain unchanged. No provider error is attached as the cause of `DataUnavailable`.

## 5. Before-and-after examples

```ts
// Before: a failed query was indistinguishable from an empty workspace.
const { data } = await ws.supabase.from("properties").select("...");
return data ?? [];

// After: only a successful response can reach the empty-data fallback.
const { data } = await databaseResult(query, "listProperties");
return data ?? [];
```

| Failure scenario | Before | After |
|---|---|---|
| Membership database unavailable | User could be redirected to the uploader/no-workspace path. | Access decision stops; proxy responds 503. |
| Confirmed financial query fails | Empty figures could produce dashes or reduced coverage. | Dashboard explicitly unavailable; no financial metrics from that failed retrieval. |
| One historical source cannot be downloaded | Other months could render while that report fell back to one month. | Entire financial read rejects; no partial recovered map. |
| Last-owner lookup fails during account deletion | Empty-array logic could classify the caller as the only owner. | Deletion never starts. |
| Targeted update matches zero rows | Action could return `{ ok: true }`. | Required returned row is absent; action fails. |
| Report-result save fails | `reading.done` could still be emitted. | Persistence failure is logged/thrown; no completion event. |
| Recording an uploaded file times out after possible commit | Stored report could be deleted and user told access was denied. | Stored report retained; user told to check reports before retrying. |
| Incoming cleanup fails after successful recording | Unchecked or thrown cleanup could conceal the main outcome. | Upload remains successful; cleanup failure gets its own event. |

## 6. Regression tests and validation

Added **79 regression cases**, including parameterized cases:

- `tests/database-reads.test.ts`: every workspace read function; each individual parallel branch; transport rejection; legitimate emptiness; member-only invite-query omission; capped financial inputs; real zero/null preservation; unusable confirmed figures; historical failure with otherwise valid reports.
- `tests/auth-reliability.test.ts`: invalid/missing sessions versus auth outages; memberships/workspace/uploader/account failures; valid absence versus AccessDenied; credential/code/password-update failures; sign-out failure; password-reset privacy; known invalid invite versus schema permission failure.
- `tests/auth-callback-reliability.test.ts`: membership outage must not discard a valid OAuth session; successful owner routing; intentional uploader OAuth denial; upstream exchange failure.
- `tests/mutation-reliability.test.ts`: required affected rows; successful writes; owner boundary; failed reread prerequisite; unsuccessful invite revocation; failed account-deletion prerequisites; upload access errors; download lookup failure; uncertain commit retention; cleanup failure after success.
- `tests/reading-reliability.test.ts`: failed result/failure-state persistence; competing claims; historical query/storage/save failures; missing requested rows; concurrent month recovery.
- Extended `tests/uploader-routing.test.ts` for membership and session-verification outages; extended `tests/org-isolation.test.ts` with an actual local PostgREST zero-row mutation contract test.
- `tests/database-fixture.ts` uses the real installed Supabase query builders with intercepted HTTP. It has no live network fallback and does not contact production.

| Final check | Result |
|---|---|
| `tsc --noEmit --incremental false` | Passed |
| `npm run lint -- --no-cache` | Passed |
| `npm run build` | Passed compilation, TypeScript, static generation, and route generation |
| Complete local-Supabase suite | **157 passed, 18 test files, zero skipped** |
| `git diff --check` | Passed |
| Preserved-file comparisons | Start Fresh action/settings, financial calculation modules, report parsing/layout modules, package manifest and lockfile unchanged |

The full-suite runner obtained local keys from `supabase status`, rejected non-loopback URLs, and overrode Supabase settings for the test process. It disabled real Anthropic and Sentry credentials for that process. No credentials were printed or committed. Existing database/schema/environment configuration was not changed.

An intermediate build exposed framework prerender exceptions being caught as callback failures. The callback now reads request-bound parameters outside that catch and uses native `unstable_rethrow` for framework control flow. The final build passes without those false failure events. An intermediate test-fixture type error was also corrected before final validation.

## 7. Codebase size changes

| Metric | Baseline | After | Change |
|---|---:|---:|---:|
| Repository files, including this report | 193 | 202 | +9 |
| Source files | 178 | 186 | +8 |
| Source lines | 14,183 | 14,914 | +731 (5.2%) |
| Application TS/TSX lines (`app`, `components`, `lib`) | 11,393 | 11,610 | +217 (1.9%) |
| Test source lines | 1,153 | 1,643 | +490 |
| Runtime / development dependencies | 14 / 10 | 14 / 10 | Unchanged |
| Automated tests | 78 | 157 | +79 |

Same physical-line metric as Phase 1: `.ts`, `.tsx`, `.mts`, `.mjs`, `.css`, `.sql`, `.html`, including comments/blanks; generated artifacts, dependencies and ignored files excluded. The remaining 24 added source lines outside application/test totals are in root `proxy.ts`. This report is counted as a repository file, not source. Most growth is regression coverage; the shared production utility is 29 lines and the error UI is 11 lines.

## 8. Unresolved findings and subsequent-phase recommendations

1. **Multi-step atomicity remains unresolved.** Threshold replacement (`lib/workspace/actions.ts:250`), storage-plus-record deletion, account deletion, and upload storage/recording are not single transactions. A failure can leave partial state. This phase reports/checks failures and avoids unsafe uncertain-commit rollback; it does not make those workflows atomic. A later phase should design transaction boundaries and idempotent reconciliation together.
2. **Background processing still lacks durable recovery.** `readUpload` can leave a record in `reading` if the final save fails or execution is terminated. It no longer falsely logs completion, but automatic retry/timeout recovery requires the separately deferred job-processing phase.
3. **Existing API/list limits remain.** Critical financial inputs now fail if exact counts reveal truncation. This intentionally trades availability for correctness for larger workspaces. Other report/history lists retain their existing limits, including the 500-report limit. Proper pagination and query redesign are separate work; no claim of unlimited dataset support is made.
4. **Historical reconstruction remains request-time compatibility behavior.** Missing or unusable originals now block financial views instead of silently omitting months. A separate data review/migration can retire that path after proving persisted coverage. No production records were inspected or migrated here.
5. **Uncertain upload outcomes may leave stored objects needing reconciliation.** Retention is safer than deleting a potentially committed report. No cleanup scheduler, retry framework, or administrative reconciliation workflow was added.
6. **Existing report-coverage business rules remain.** `lib/workspace/noi.ts` and `units.ts` still calculate over eligible confirmed properties/months using their established null/coverage semantics. A successful database query that proves a report has not been supplied is distinct from a failed retrieval. This phase does not redefine reporting eligibility or portfolio coverage UI.
7. **Intentional exceptions:** password-reset public responses remain uniform to prevent account enumeration; failures are now logged but delivery is not promised. Cleanup after completed account deletion is logged without asking the user to repeat deletion. Start Fresh was reviewed but left unchanged, including its existing multi-step/observability limitations, as explicitly requested. Rate-limit fail-open/fail-closed policy is unchanged.

## 9. Risks, assumptions, and verification limits

- Conservative financial checks can make an entire view unavailable because one confirmed record or historical source is unusable, even if other data is valid. This implements the requested correctness-over-availability priority. It does not prove the source reports themselves are accurate.
- Exact counts add database work on the listed critical queries. Their production latency was not measured; no production load tests were run.
- RLS intentionally hides inaccessible rows. A successful empty result remains absence/no access; the application cannot infer whether an unseen row exists without weakening isolation. No such privileged probing was added.
- Mutation confirmation verifies the server response, not cross-service atomicity. Network failure after commit is explicitly uncertain. Concurrent changes and transaction recovery still need the deferred work above.
- Automated checks cover injected HTTP/provider failures and real local RLS/query semantics. No live OAuth provider, SMTP, Anthropic, Sentry-delivery, or production outage test was performed.
- No browser was opened, per repository instructions. Successful visual design was preserved in code; DJ should review the new retry state and failure messages before shipping. Start Fresh was byte-compared, not executed destructively.
- No production data, schema, migration, RLS policy, environment file, dependency, or deployment configuration was changed. No push/deployment or subsequent phase was performed.

Reference material checked: the installed Next.js documentation for error boundaries and `unstable_rethrow`; the installed Supabase auth-client implementation; [Supabase maybeSingle semantics](https://supabase.com/docs/reference/javascript/maybesingle), [Auth error codes](https://supabase.com/docs/guides/auth/debugging/error-codes), and the [Supabase changelog](https://supabase.com/changelog.md). Existing framework behavior and local tests, rather than a new generalized error framework, guide this implementation.

**Phase 2A is complete and stopped for review.**
