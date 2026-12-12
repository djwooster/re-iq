import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HAS_TEST_DB, admin, cleanup, makeUser, orgsOf, signedIn, type TestUser } from "./supabase";

// Each RPC uses a separate HTTP/database invocation. No in-process mutex or paid AI requests.
describe.skipIf(!HAS_TEST_DB)("report processing transactions", () => {
  let user: TestUser;
  let org: string;
  let property: string;
  beforeAll(async () => {
    user = await makeUser("processing", { full_name: "Test", company: "Processing" });
    [{ org_id: org }] = await orgsOf(user.id);
    const result = await admin().from("properties").insert({ org_id: org, name: "Synthetic property" }).select("id").single();
    expect(result.error).toBeNull();
    property = result.data!.id;
  });
  afterAll(() => cleanup([user], [org]));
  async function upload() {
    // Clear active leases from previous cases, without resetting attempt history.
    const cleared = await admin().from("report_reads").update({ lease_expires_at: "2000-01-01" }).eq("org_id", org).eq("status", "reading");
    expect(cleared.error).toBeNull();
    const id = randomUUID();
    const inserted = await admin().from("uploads").insert({ id, org_id: org, property_id: property,
      report_type: "t12", period: "2026-11-01", file_name: `${id}.csv`, size_bytes: 1,
      content_type: "text/csv", sha256: "a".repeat(64), storage_path: `${org}/${property}/${id}/test.csv`, version: 1 });
    expect(inserted.error).toBeNull();
    return id;
  }
  async function claim(id: string, mode = "initial", expected: string | null = null) {
    const res = await admin().rpc("claim_report_read", { target_upload: id, read_model: "mock", request_mode: mode, expected_attempt: expected });
    expect(res.error).toBeNull();
    return res.data as { id: string; attempt_id: string; attempt_count: number; status: string }[];
  }
  const reading = { layout: { report_type: "t12", period: "2026-11" }, figures: { noi: 10 } };
  async function finish(id: string, attempt: string, category: string | null = null) {
    const res = await admin().rpc("finish_report_read", { target_upload: id, target_attempt: attempt,
      read_result: category ? null : reading, category, safe_error: category ? "Safe failure" : null });
    expect(res.error).toBeNull();
    return res.data;
  }
  async function age(id: string) {
    expect((await admin().from("report_reads").update({ lease_expires_at: "2000-01-01", completed_at: "2000-01-01" }).eq("upload_id", id)).error).toBeNull();
  }
  async function row(id: string) {
    const res = await admin().from("report_reads").select("*").eq("upload_id", id).maybeSingle();
    expect(res.error).toBeNull();
    return res.data;
  }

  it("gives exactly one of eight simultaneous claims ownership", async () => {
    const id = await upload();
    const claims = await Promise.all(Array.from({ length: 8 }, () => claim(id)));
    expect(claims.flat()).toHaveLength(1);
    expect((await row(id))?.attempt_count).toBe(1);
  });
  it("does not retry failures on page-visit initial requests", async () => {
    const id = await upload(); const [a] = await claim(id);
    expect(await finish(id, a.attempt_id, "invalid_report")).toBe(true);
    await age(id);
    expect(await claim(id)).toEqual([]);
    expect((await row(id))?.attempt_count).toBe(1);
  });
  it("recovers interrupted and legacy reading rows without calling AI", async () => {
    const id = await upload(); const [a] = await claim(id); await age(id);
    expect((await admin().rpc("recover_report_reads", { target_org: org })).error).toBeNull();
    expect(await row(id)).toMatchObject({ status: "failed", failure_category: "interrupted", attempt_id: a.attempt_id });
    expect(await claim(id, "retry", a.attempt_id)).toEqual([]); // cooldown
    await age(id);
    const [b] = await claim(id, "retry", a.attempt_id);
    expect(b.attempt_count).toBe(2);
    expect(b.attempt_id).not.toBe(a.attempt_id);
    const legacy = await upload();
    expect((await admin().from("report_reads").insert({ org_id: org, property_id: property, upload_id: legacy, status: "reading", created_at: "2000-01-01" })).error).toBeNull();
    await admin().rpc("recover_report_reads", { target_org: org });
    expect(await row(legacy)).toMatchObject({ status: "failed", failure_category: "interrupted" });
  });
  it("leaves live leases and other organizations alone during recovery", async () => {
    const id = await upload(); await claim(id);
    await admin().rpc("recover_report_reads", { target_org: org });
    expect((await row(id))?.status).toBe("reading");
    await age(id);
    await admin().rpc("recover_report_reads", { target_org: randomUUID() });
    expect((await row(id))?.status).toBe("reading");
  });
  it("rejects expired completions even before recovery has run", async () => {
    const id = await upload(); const [a] = await claim(id); await age(id);
    expect(await finish(id, a.attempt_id)).toBe(false);
    expect(await finish(id, a.attempt_id, "temporary")).toBe(false);
    expect((await row(id))?.result).toBeNull();
  });
  it("fences old success and failure results after a newer claim", async () => {
    const id = await upload(); const [a] = await claim(id);
    await finish(id, a.attempt_id, "temporary"); await age(id);
    const [b] = await claim(id, "retry", a.attempt_id);
    expect(await finish(id, a.attempt_id)).toBe(false);
    expect(await finish(id, a.attempt_id, "temporary")).toBe(false);
    expect(await finish(id, b.attempt_id)).toBe(true);
    expect((await row(id))?.attempt_id).toBe(b.attempt_id);
  });
  it("deduplicates concurrent and delayed manual retries using the observed attempt", async () => {
    const id = await upload(); const [a] = await claim(id);
    await finish(id, a.attempt_id, "timeout"); await age(id);
    const next = (await Promise.all(Array.from({ length: 6 }, () => claim(id, "retry", a.attempt_id)))).flat();
    expect(next).toHaveLength(1);
    await finish(id, next[0].attempt_id, "timeout"); await age(id);
    expect(await claim(id, "retry", a.attempt_id)).toEqual([]);
    expect((await row(id))?.attempt_count).toBe(2);
  });
  it("bounds manual failure retries to three attempts, including reread requests", async () => {
    const id = await upload(); let [a] = await claim(id);
    for (let n = 1; n <= 3; n++) {
      expect(a.attempt_count).toBe(n);
      await finish(id, a.attempt_id, "temporary"); await age(id);
      const next = await claim(id, "retry", a.attempt_id);
      if (n < 3) [a] = next;
      else expect(next).toEqual([]);
    }
    expect(await claim(id, "reread", a.attempt_id)).toEqual([]);
  });
  it("acknowledges a repeated persistence request without changing completion time", async () => {
    const id = await upload(); const [a] = await claim(id);
    expect(await finish(id, a.attempt_id)).toBe(true);
    const first = await row(id);
    expect(await finish(id, a.attempt_id)).toBe(true);
    expect((await row(id))?.completed_at).toBe(first?.completed_at);
  });
  it("preserves confirmed results and account overrides", async () => {
    const id = await upload(); const [a] = await claim(id); await finish(id, a.attempt_id);
    const client = await signedIn(user);
    expect((await client.rpc("confirm_report_read", { read_id: a.id, account_overrides: { "12": "Utilities" }, expected_attempt: a.attempt_id })).error).toBeNull();
    expect(await claim(id, "reread", a.attempt_id)).toEqual([]);
    expect(await finish(id, a.attempt_id, "temporary")).toBe(false);
    expect(await finish(id, a.attempt_id)).toBe(true); // same completion acknowledged only
    expect(await row(id)).toMatchObject({ status: "confirmed", result: reading, overrides: { "12": "Utilities" } });
  });
  it("does not let another tenant read or confirm the attempt", async () => {
    const id = await upload(); const [a] = await claim(id); await finish(id, a.attempt_id);
    const outsider = await makeUser("processing-outsider", { full_name: "Test", company: "Other tenant" });
    const orgs = await orgsOf(outsider.id);
    try {
      const client = await signedIn(outsider);
      expect((await client.from("report_reads").select("id").eq("id", a.id)).data).toEqual([]);
      expect((await client.rpc("confirm_report_read", { read_id: a.id, account_overrides: {}, expected_attempt: a.attempt_id })).error).not.toBeNull();
      expect((await row(id))?.status).toBe("read");
    } finally { await cleanup([outsider], orgs.map((o) => o.org_id)); }
  });
  it.each(["member", "uploader"])("preserves %s authorization after legacy retirement", async (role) => {
    const id = await upload(); const [a] = await claim(id); await finish(id, a.attempt_id);
    const invited = await makeUser(`confirmation-${role}`, { full_name: "Test", signup_via: "invite" });
    try {
      expect((await admin().from("org_members").insert({ org_id: org, user_id: invited.id, role })).error).toBeNull();
      const client = await signedIn(invited);
      const res = await client.rpc("confirm_report_read", { read_id: a.id, account_overrides: {}, expected_attempt: a.attempt_id });
      if (role === "member") {
        expect(res.error).toBeNull();
        expect(await row(id)).toMatchObject({ status: "confirmed", confirmed_by: invited.id });
      } else {
        expect(res.error?.code).toBe("42501");
        expect((await client.from("report_reads").select("id").eq("id", a.id)).data).toEqual([]);
        expect((await row(id))?.status).toBe("read");
      }
    } finally { await cleanup([invited], []); }
  });
  it("serializes confirmation against rereading", async () => {
    const id = await upload(); const [a] = await claim(id); await finish(id, a.attempt_id);
    const client = await signedIn(user);
    const [confirmation, reread] = await Promise.all([
      client.rpc("confirm_report_read", { read_id: a.id, account_overrides: {}, expected_attempt: a.attempt_id }), claim(id, "reread", a.attempt_id),
    ]);
    expect(Boolean(confirmation.error)).toBe(reread.length === 1);
    expect((await row(id))?.status).toBe(confirmation.error ? "reading" : "confirmed");
  });
  it("rejects confirmation from a stale review screen after a replacement draft finishes", async () => {
    const id = await upload(); const [a] = await claim(id); await finish(id, a.attempt_id);
    const [b] = await claim(id, "reread", a.attempt_id); await finish(id, b.attempt_id);
    const client = await signedIn(user);
    expect((await client.rpc("confirm_report_read", { read_id: a.id, account_overrides: {}, expected_attempt: a.attempt_id })).error).not.toBeNull();
    expect((await row(id))?.status).toBe("read");
    expect((await client.rpc("confirm_report_read", { read_id: a.id, account_overrides: {}, expected_attempt: b.attempt_id })).error).toBeNull();
  });
  it("rejects legacy call shapes as well as stale tokens after retirement", async () => {
    const id = await upload(); const [a] = await claim(id); await finish(id, a.attempt_id);
    const [b] = await claim(id, "reread", a.attempt_id); await finish(id, b.attempt_id);
    const client = await signedIn(user);
    const stale = await client.rpc("confirm_report_read", { read_id: a.id, account_overrides: {}, expected_attempt: a.attempt_id });
    expect(stale.error?.code).toBe("42501");
    const legacy = await client.rpc("confirm_report_read", { read_id: a.id, account_overrides: { "12": "Utilities" } });
    expect(legacy.error?.code).toBe("42501");
    expect((await client.rpc("confirm_report_read", { read_id: a.id })).error?.code).toBe("42501");
    expect((await admin().rpc("confirm_report_read", { read_id: a.id, account_overrides: {} })).error?.code).toBe("42501");
    expect(await row(id)).toMatchObject({ status: "read", attempt_id: b.attempt_id, overrides: {} });
    expect((await client.rpc("confirm_report_read", { read_id: a.id, account_overrides: { "12": "Utilities" }, expected_attempt: b.attempt_id })).error).toBeNull();
    expect(await row(id)).toMatchObject({ status: "confirmed", attempt_id: b.attempt_id, overrides: { "12": "Utilities" } });
  });
  it("demonstrates an old direct-write worker can overwrite a newer attempt during mixed-version rollout", async () => {
    const id = await upload(); const [a] = await claim(id); await age(id);
    await admin().rpc("recover_report_reads", { target_org: org }); await age(id);
    const [b] = await claim(id, "retry", a.attempt_id);
    expect(await finish(id, a.attempt_id)).toBe(false);
    // Exact Phase 2A ownership predicate: upload_id + reading, without an attempt token.
    const oldResult = { ...reading, figures: { noi: 999 } };
    const legacyWrite = await admin().from("report_reads").update({ status: "read", result: oldResult })
      .eq("upload_id", id).eq("status", "reading").select("id").single();
    expect(legacyWrite.error).toBeNull();
    expect(await row(id)).toMatchObject({ attempt_id: b.attempt_id, status: "read", result: oldResult });
    expect(await finish(id, b.attempt_id)).toBe(false);
  });
  it("demonstrates old reread deletion can remove a new worker's unconfirmed row", async () => {
    const id = await upload(); const [a] = await claim(id);
    const legacyDelete = await admin().from("report_reads").delete().eq("upload_id", id).neq("status", "confirmed");
    expect(legacyDelete.error).toBeNull();
    expect(await finish(id, a.attempt_id)).toBe(false);
    expect(await row(id)).toBeNull();
  });
  it.skipIf(!process.env.TEST_SUPABASE_DB_URL)("replays the complete Phase 2B sequence from the baseline schema and verifies rollback implications", async () => {
    const url = new URL(process.env.TEST_SUPABASE_DB_URL!);
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("Local database required");
    const id = await upload(); const [a] = await claim(id); await finish(id, a.attempt_id);
    const migrations = ["20261211120000_report_processing_recovery.sql", "20261211121000_confirm_read_attempt.sql", "20261211122000_retire_legacy_confirmation.sql"]
      .map((file) => readFileSync(`supabase/migrations/${file}`, "utf8")).join("\n");
    // Restore the Phase 2A schema inside a transaction, replay all three migrations, then roll back.
    // No database reset, lost local data, or committed privilege changes from this test.
    const sql = `begin;
      drop function public.confirm_report_read(uuid,jsonb,uuid);
      drop function public.claim_report_read(uuid,text,text,uuid);
      drop function public.finish_report_read(uuid,uuid,jsonb,text,text);
      drop function public.recover_report_reads(uuid);
      alter table public.report_reads drop column attempt_id, drop column attempt_count,
        drop column started_at, drop column lease_expires_at, drop column completed_at, drop column failure_category;
      grant execute on function public.confirm_report_read(uuid,jsonb) to authenticated;
      ${migrations}
      do $$ begin
        if has_function_privilege('authenticated', 'public.confirm_report_read(uuid,jsonb)', 'EXECUTE')
          or has_function_privilege('anon', 'public.confirm_report_read(uuid,jsonb)', 'EXECUTE')
          or has_function_privilege('service_role', 'public.confirm_report_read(uuid,jsonb)', 'EXECUTE')
          then raise exception 'legacy still exposed'; end if;
        if not has_function_privilege('authenticated', 'public.confirm_report_read(uuid,jsonb,uuid)', 'EXECUTE')
          then raise exception 'replacement unavailable'; end if;
      end $$;
      set local role authenticated;
      select set_config('request.jwt.claim.sub', '${user.id}', true);
      do $$ begin
        begin
          perform public.confirm_report_read('${a.id}', '{}'::jsonb);
          raise exception 'legacy unexpectedly succeeded';
        exception when insufficient_privilege then null; end;
        begin
          perform public.confirm_report_read('${a.id}', '{}'::jsonb, '${randomUUID()}');
          raise exception 'stale attempt unexpectedly succeeded';
        exception when insufficient_privilege then null; end;
        begin
          perform public.confirm_report_read('${a.id}', '[]'::jsonb, null);
          raise exception 'invalid overrides unexpectedly succeeded';
        exception when check_violation then null; end;
        perform public.confirm_report_read('${a.id}', '{"12":"Utilities"}'::jsonb, null);
        if not exists (select 1 from public.report_reads where id = '${a.id}' and status = 'confirmed'
          and confirmed_by = '${user.id}' and overrides = '{"12":"Utilities"}'::jsonb)
          then raise exception 'replacement did not persist'; end if;
      end $$;
      select set_config('request.jwt.claim.sub', '${randomUUID()}', true);
      do $$ begin
        begin
          perform public.confirm_report_read('${a.id}', '{}'::jsonb, null);
          raise exception 'unauthorized confirmation succeeded';
        exception when insufficient_privilege then null; end;
      end $$;
      reset role;
      -- Prove that restoring the old grant for a code rollback would reopen the bypass.
      grant execute on function public.confirm_report_read(uuid,jsonb) to authenticated;
      set local role authenticated;
      select set_config('request.jwt.claim.sub', '${user.id}', true);
      select public.confirm_report_read('${a.id}', '{}'::jsonb);
      rollback;`;
    const result = spawnSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1"], {
      input: sql, encoding: "utf8", env: { ...process.env, PGHOST: url.hostname, PGPORT: url.port,
        PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: url.pathname.slice(1) },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect((await row(id))?.status).toBe("read"); // schema, confirmation and unsafe rollback grant all rolled back
    const client = await signedIn(user);
    expect((await client.rpc("confirm_report_read", { read_id: a.id, account_overrides: {} })).error?.code).toBe("42501");
    expect((await client.rpc("confirm_report_read", { read_id: a.id, account_overrides: {}, expected_attempt: a.attempt_id })).error).toBeNull();
  });
  it("cannot restore a read after upload deletion, including a racing claim", async () => {
    const id = await upload(); const [a] = await claim(id);
    const [deleted] = await Promise.all([admin().from("uploads").delete().eq("id", id), finish(id, a.attempt_id)]);
    expect(deleted.error).toBeNull();
    expect(await row(id)).toBeNull();
    expect(await finish(id, a.attempt_id)).toBe(false);
    expect(await claim(id)).toEqual([]);
    const other = await upload();
    const [removed] = await Promise.all([admin().from("uploads").delete().eq("id", other), claim(other)]);
    expect(removed.error).toBeNull();
    expect(await row(other)).toBeNull();
  });
  it("limits live claims across server invocations to two per organization", async () => {
    const ids = [await upload(), await upload(), await upload(), await upload()];
    const claims = await Promise.all(ids.map((id) => claim(id)));
    expect(claims.flat()).toHaveLength(2);
    const active = claims.findIndex((c) => c.length);
    await finish(ids[active], claims[active][0].attempt_id);
    const pending = claims.findIndex((c) => !c.length);
    expect(await claim(ids[pending])).toHaveLength(1);
  });
  it("does not overwrite reviewed results during historical backfill races", async () => {
    const id = await upload(); const [a] = await claim(id); await finish(id, a.attempt_id);
    const original = (await row(id))!.result;
    const [b] = await claim(id, "reread", a.attempt_id);
    const changed = { ...reading, figures: { noi: 20 } };
    expect((await admin().rpc("finish_report_read", { target_upload: id, target_attempt: b.attempt_id, read_result: changed })).data).toBe(true);
    const stale = await admin().from("report_reads").update({ result: { ...original, months: {} } }).eq("id", a.id).eq("result", JSON.stringify(original)).select("id").single();
    expect(stale.error).not.toBeNull();
    expect((await row(id))?.result).toEqual(changed);
  });
});
