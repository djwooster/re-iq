# Phase 2B production deployment checklist — approval required

**Executed December 11, 2026 (record at the end).** This repository deploys `main` to Vercel; production Supabase is separate from the tested local stack (`127.0.0.1:55321`, database `127.0.0.1:54322`). Do not use the application's default `.env.local` for local tests: it may point to production. No permanent maintenance code or additional service is required.

## Approve these specifics before starting

- [ ] Record the reviewed commit, Vercel project/team, production Supabase project, every deployment/preview/local process that has production database credentials, and the exact old deployment IDs to retire. Nothing should be inferred from a project name alone.
- [ ] Record the actual maximum execution duration for **old** Vercel functions, including `after()`, and how active invocations/database transactions will be checked. This repo sets no `maxDuration`; the new 60-second API timeout and ten-minute lease are not old-invocation drain deadlines.
- [ ] Choose and verify an existing platform access control that prevents all old requests during the window. [Vercel All Deployments protection](https://vercel.com/docs/deployment-protection) covers production and generated URLs but requires an eligible plan. Freeze access by team members and automation with bypass privileges too. [Project pause](https://vercel.com/docs/projects/managing-projects) covers production service; do not assume it also blocks preview URLs. If existing controls cannot establish the gate, stop and revise the plan rather than deploy concurrently.
- [ ] Approve a short application outage, the three production migrations below, the code release, retirement of old production-capable deployments, and the smoke-test fixture/cleanup. Save the current deployment ID/source commit and normal access-control settings. Confirm the normal database recovery/backup point. Production account settings and duration have **not** been inspected or changed by this task.

## Execute the approved window

1. **Block old admissions and drain.** Gate all deployment URLs, stop local/preview processes using production credentials, pause automated traffic, and prevent new Git-triggered old builds. RE-IQ dispatches through `lib/uploads/actions.ts` after upload and `lib/reading/review.ts` on `/app/setup`, `/app/reports`, and `/app/reports/[id]`. Retry/reread/confirm/delete are server actions; blocking only GET pages or changing DNS is insufficient. Already-open clients must not reach old actions. Wait from the last possible admission through the verified old runtime limit; verify old requests, `after()` work, and associated database transactions have ended. Do not rely only on an absence of log messages. If a drain cannot be established, do not proceed.
2. **Apply the reviewed schema while still gated.** Inspect pending migration versions first; do not blindly run a remote migration command with unrelated pending changes. Apply exactly, in order:
   - `20261211120000_report_processing_recovery.sql`
   - `20261211121000_confirm_read_attempt.sql`
   - `20261211122000_retire_legacy_confirmation.sql`

   All three may run in this single quiesced window before the new app is activated. This follows the repo's schema-before-code convention and avoids selectively skipping the retirement migration. It supersedes the earlier split/post-cutover proposal. Old confirmations intentionally stop working after the third migration; no old application traffic may resume.
3. **Release the reviewed new code while gated.** Only now perform the separately approved push/deploy; `main` auto-deploys on Vercel. Verify the active deployment is the reviewed commit. Keep all entry points gated until schema and code checks pass.
4. **Retire old production-capable execution paths before reopening.** Remove the specifically approved old Vercel deployments that can access production, including immutable/generated URLs; preserve their source commits in Git. Stop old local processes as well. Verify their URLs/actions no longer execute. Do not merely switch the production alias, or restore public access to an old deployment. Deleting a deployment is not a substitute for the earlier drain; queued/running work must already have ended. If an old deployment must be retained, require a verified deny-all execution gate for it, not only a shared password or a team-accessible preview link.
5. **Verify schema and behavior.** In the production SQL editor, run this read-only check (all legacy values must be false; authenticated replacement must be true and other replacement values false):

   ```sql
   select role_name,
     has_function_privilege(role_name, 'public.confirm_report_read(uuid,jsonb)', 'EXECUTE') as legacy,
     has_function_privilege(role_name, 'public.confirm_report_read(uuid,jsonb,uuid)', 'EXECUTE') as replacement
   from (values ('anon'), ('authenticated'), ('service_role')) as roles(role_name);
   ```

   Using only the approved synthetic fixture, verify token-aware confirmation/overrides; stale-token, one-/two-argument legacy, uploader, and foreign-tenant denials. Confirm a persisted result is required before `reading.done`. A production AI call is not required for this confirmation smoke test; use synthetic draft data through the approved administrative fixture procedure. Verify new function execution duration supports normal reading. Open Reports to expose expired reads; choose retries manually rather than resetting all failed reports.
6. **Reopen only the new application.** Restore normal access settings without re-enabling old deployments. Require stale clients to refresh. Monitor `reading.started`, `reading.done`, `reading.interrupted`, `reading.persistence_failed`, and `reading.superseded`; verify report state in the database when acknowledgements are uncertain. Keep log checks free of report contents or credentials.

## Rollback / stop conditions

- If anything fails, keep service gated. Prefer a corrected release using the new RPCs. Retain all three migrations, the retired legacy grants, and report data; do not drop attempt columns or the legacy function body (the replacement still calls it internally).
- A Vercel instant rollback to Phase 2A is **not safe**: its confirmations fail after revocation, and its service-role direct writes/deletes bypass attempt fencing. These behaviors were reproduced locally. Preserve old source for diagnosis, not for an unreviewed automatic rollback.
- Do **not** restore authenticated execute on the legacy RPC to make old code work. A rollback-only local test proved that grant restores the bypass. Any downgrade to Phase 2A requires a separate approved plan and continued traffic isolation; it is not part of this deployment approval.
- Revocation prevents future direct RPC calls but cannot cancel a legacy call already executing. Likewise, new processing RPCs cannot constrain an old service-role direct write. The admission gate, verified drain, and retirement of old URLs are mandatory even with the final migration.

Local evidence: the final migration is applied; all three Phase 2B migrations replay successfully from a Phase 2A-compatible schema inside a rolled-back transaction with existing data. The full automated suite covers RPC access, tenant roles, claims/results, and rollback hazards. No production migration, push, deployment, access-control change, or deployment deletion has been performed.

## Deployment record — December 11, 2026 (UTC December 12)

Adapted to the actual situation: no customer data, DJ the only active user, so the access gate was DJ stopping use of the app rather than platform maintenance controls.

| Step | Evidence |
|---|---|
| Baseline | Production deployment `6378aec` (Phase 2A). Anonymous PostgREST probe: none of the Phase 2B functions existed. Phase 2B committed locally as `4f62c6e`; 210/210 local tests, tsc, lint passed. |
| Gate and drain | RE-IQ dev server (localhost uses production Supabase) stopped; browser tabs closed. `vercel logs`: zero requests on any deployment in the prior 2 hours (function cap 300 s, fluid). Production: 0 of 13 `report_reads` in `reading`. |
| Migration history | `supabase migration list --remote`: 15 earlier migrations match; exactly the 3 Phase 2B migrations pending. `db push --remote --dry-run` listed only those three, in order; no seeds or roles. |
| Migrations | Applied by DJ: `npx supabase db push --remote --yes` (the CLI refuses agent-run production mutations without it). History now matches for all 18. |
| Grants (read-only query) | Legacy `confirm_report_read(uuid,jsonb)`: false for anon, authenticated, service_role. Replacement `(uuid,jsonb,uuid)`: authenticated only. `claim`/`finish`/`recover_report_read(s)`: service_role only. |
| Release | Pushed `main`; deployment `dpl_9wse4W3KrtKmngKGaxioR16jfeEs` READY at `4f62c6e`, aliased to reiq.app, www.reiq.app, re-iq.vercel.app. |
| Skew Protection | Was enabled with a 12-hour max age (not anticipated by the checklist): old tabs would have stayed on old server actions. Threshold (`skewProtectionBoundaryAt`) set to the new deployment's creation time. |
| Old deployments | Not deleted (requires DJ's separate approval). Every generated `*.vercel.app` URL redirects to Vercel SSO; no automation bypass secrets. |
| Smoke test | DJ uploaded reports: 2 × `reading.started` → `reading.done`, both stored `read` with attempt metadata; no failure, `persistence_failed` or `superseded` events. Confirmation verified afterwards; see Final verification below. |

Residual exposure: the Vercel team has 2 owners and 2 viewers; a signed-in member could still open an old deployment URL, where old retry/reread code writes directly (old confirms fail closed at the database). Deleting old production deployments removes this and the Instant Rollback hazard; until then, never Instant Rollback past `4f62c6e`.

### Final verification — December 12, 2026 (UTC)

| Check | Result |
|---|---|
| Live deployment | `dpl_6VYLeJYKeUSPDKn6uBxCyTUjtYmE`, commit `017ec33`, READY; serves reiq.app (redirects to www), www.reiq.app, re-iq.vercel.app. Code identical to reviewed `4f62c6e` (only this file differs). `/` 200; signed-out `/app` and `/upload` redirect to login. |
| Production confirmation | DJ confirmed both smoke-test reports (a T-12 and a box score) at 03:10 UTC. Both `confirmed`, with confirmer recorded and confirmed after their latest read. The legacy RPC is denied to every role, so confirmation can only have gone through the attempt-aware RPC. |
| Dashboard inputs | The T-12 has 12 months with NOI, on an active property with no other confirmed P&L or T-12, so all 12 months feed the dashboard as read. The box score has a period, positive unit count and numeric occupancy. No `data.unavailable` or confirm-failure log events. |
| Logs since deploy | `reading.started` ×2, `reading.done` ×2; no `interrupted`, `persistence_failed`, `superseded` or errors. |
| Protections kept | Vercel Authentication on all deployment URLs (no bypass secrets); Supabase credentials scoped to Production only; Skew Protection threshold at the 4f62c6e deployment. |

**Deferred by DJ to before the first customer (tracked in `TODO.md`):**

1. *Two-tab stale-confirmation test in production.* Covered by local integration tests (stale token rejected with `42501`); not exercised in production.
2. *Deletion of the 44 pre-Phase 2B production deployments* (`dpl_7Qdda8…` `6378aec` back to `dpl_A6PqW1…` `c4f8079`; full list via `vercel ls`). Verified before deferral: none holds a production domain; the cron registration that names `6378aec` defines no jobs; branch-preview aliases belong only to the 11 previews, which stay. Keep `dpl_6VYL…` and `dpl_9wse…` (`4f62c6e`, the only safe Instant Rollback target).

**Remaining operational risks:** until deletion, a signed-in Vercel team member (2 owners, 2 viewers) can run pre-2B code against production from an old deployment URL. Old Retry/Read again writes directly, past attempt fencing; old confirms fail closed. An Instant Rollback to any of them would expose that code publicly, so never roll back past `4f62c6e`. The general Phase 2B limits (no exactly-once AI execution, recovery only on later requests, no scheduler) are unchanged; see PHASE2B-REPORT-PROCESSING.md §7.
