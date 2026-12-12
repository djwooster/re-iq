import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renameProperty, rereadReport, retryReportRead, deleteReport, confirmReportRead, revokePendingInvite } from "@/lib/workspace/actions";
import { deleteMyAccount } from "@/lib/workspace/delete-account";
import { startUpload, finalizeUpload, downloadUrl } from "@/lib/uploads/actions";
import { DataUnavailable } from "@/lib/supabase/result";
import { databaseFixture, failure, reply } from "./database-fixture";

const state = vi.hoisted(() => ({ client: null as SupabaseClient | null, admin: null as SupabaseClient | null, role: "owner", read: vi.fn(), refresh: vi.fn(), log: vi.fn() }));
vi.mock("@/lib/workspace/context", () => ({
  getWorkspace: async () => ({ supabase: state.client, orgId: "org", userId: "user", role: state.role }),
  getUploadContext: async () => ({ supabase: state.client, userId: "user" }),
}));
vi.mock("@/lib/auth/access", () => ({ getViewer: async () => ({ kind: "user" }), AccessDenied: class extends Error {} }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => state.admin }));
vi.mock("@/lib/auth/rate-limit", () => ({ checkLimit: async () => "ok" }));
vi.mock("@/lib/reading/run", () => ({ readUpload: state.read, readPending: state.read }));
vi.mock("@/lib/logger", () => ({ log: { error: state.log, info: vi.fn() } }));
vi.mock("next/cache", () => ({ revalidatePath: state.refresh }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

const id = "11111111-1111-4111-8111-111111111111";
const meta = { propertyId: id, reportType: "income_statement", period: "2026-11", fileName: "report.csv" };
beforeEach(() => { vi.clearAllMocks(); state.role = "owner"; state.admin = null; });

describe("mutation outcomes", () => {
  it("rejects an update that affected no rows, without refreshing as a success", async () => {
    const db = databaseFixture(reply({ code: "PGRST116", message: "0 rows" }, 406));
    state.client = db.client;
    expect(await renameProperty(id, "Property")).toMatchObject({ ok: false });
    expect(state.refresh).not.toHaveBeenCalled();
    expect(db.fetch.mock.calls[0][1]?.headers).toBeDefined();
    expect(new Headers(db.fetch.mock.calls[0][1]?.headers).get("Accept")).toContain("vnd.pgrst.object");
  });

  it("still succeeds when a targeted update returns its row", async () => {
    state.client = databaseFixture(reply({ id })).client;
    expect(await renameProperty(id, "Property")).toEqual({ ok: true });
    expect(state.refresh).toHaveBeenCalled();
  });

  it("retains the owner boundary before any mutation", async () => {
    state.role = "member";
    const db = databaseFixture(); state.client = db.client;
    expect(await renameProperty(id, "Property")).toMatchObject({ ok: false, message: "Only owners can change this." });
    expect(db.fetch).not.toHaveBeenCalled();
  });

  it("does not start rereading or report success when its authorized lookup fails", async () => {
    state.client = databaseFixture(failure()).client;
    await expect(rereadReport(id, null)).rejects.toBeInstanceOf(DataUnavailable);
    expect(state.read).not.toHaveBeenCalled();
    expect(state.refresh).not.toHaveBeenCalled();
  });

  it.each(["confirmed", "reading"])("does not reread a %s report", async (status) => {
    state.client = databaseFixture(reply({ id, status, attempt_id: id })).client;
    expect(await rereadReport(id, id)).toMatchObject({ ok: false });
    expect(state.read).not.toHaveBeenCalled();
  });
  it("rejects delayed retries from an older screen before calling the reader", async () => {
    state.client = databaseFixture(reply({ id, status: "failed", attempt_id: id })).client;
    expect(await retryReportRead(id, null)).toMatchObject({ ok: false });
    expect(state.read).not.toHaveBeenCalled();
  });
  it("passes the reviewed attempt to the confirmation transaction", async () => {
    const db = databaseFixture(reply(null)); state.client = db.client;
    expect(await confirmReportRead(id, {}, id)).toMatchObject({ ok: true });
    expect(JSON.parse(String(db.fetch.mock.calls[0][1]?.body))).toMatchObject({ expected_attempt: id });
  });
  it("reports a refused claim instead of claiming a reread started", async () => {
    state.client = databaseFixture(reply({ id, status: "read", attempt_id: id })).client;
    state.read.mockResolvedValueOnce(false);
    expect(await rereadReport(id, id)).toMatchObject({ ok: false });
    expect(state.read).toHaveBeenCalledWith(id, { mode: "reread", expectedAttempt: id });
  });
  it("does not remove storage when database deletion fails or is uncertain", async () => {
    state.client = databaseFixture(reply({ id, storage_path: "path" })).client;
    const db = databaseFixture(failure()); state.admin = db.client;
    expect(await deleteReport(id)).toMatchObject({ ok: false });
    expect(db.fetch).toHaveBeenCalledTimes(1);
    expect(String(db.fetch.mock.calls[0][0])).toContain("/rest/v1/uploads");
  });
  it("logs cleanup failure after database deletion without retrying deletion", async () => {
    state.client = databaseFixture(reply({ id, storage_path: "path" })).client;
    const db = databaseFixture(reply({ id }), failure()); state.admin = db.client;
    expect(await deleteReport(id)).toMatchObject({ ok: true });
    expect(String(db.fetch.mock.calls[0][0])).toContain("/rest/v1/uploads");
    expect(String(db.fetch.mock.calls[1][0])).toContain("/storage/v1/object/reports");
    expect(state.log).toHaveBeenCalledWith("workspace.deleteReport_storage_failed", { upload: id });
  });

  it("does not claim an already-consumed invite was revoked", async () => {
    state.client = databaseFixture(reply(false)).client;
    expect(await revokePendingInvite(id)).toMatchObject({ ok: false });
    expect(state.refresh).not.toHaveBeenCalled();
  });

  it.each(["owners", "files"])("stops account deletion when its %s lookup fails", async (stage) => {
    const db = stage === "owners" ? databaseFixture(failure()) : databaseFixture(reply([{ user_id: "user" }]), failure());
    state.admin = db.client;
    const deleteUser = vi.spyOn(db.client.auth.admin, "deleteUser");
    await expect(deleteMyAccount("DELETE")).rejects.toBeInstanceOf(DataUnavailable);
    expect(deleteUser).not.toHaveBeenCalled();
    expect(db.fetch.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
  });
});

describe("upload failures", () => {
  it("does not report an access-RPC outage as lack of upload permission", async () => {
    state.client = databaseFixture(reply({ org_id: "org" }), failure()).client;
    await expect(startUpload(meta, 100)).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("retains a definite access denial", async () => {
    state.client = databaseFixture(reply({ org_id: "org" }), reply("no_access")).client;
    expect(await startUpload(meta, 100)).toMatchObject({ ok: false, message: "You can't upload to this property. Ask the owner to check your access." });
  });

  it("does not report a failed record lookup as an absent download", async () => {
    state.client = databaseFixture(failure()).client;
    await expect(downloadUrl(id)).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("retains a committed report on an uncertain RPC failure and logs incoming cleanup failure", async () => {
    state.client = databaseFixture(reply({ org_id: "org" }), reply("ok"), failure()).client;
    const admin = databaseFixture(new Response("Account,Amount\nIncome,100"), reply({ Key: "path" }), failure());
    state.admin = admin.client;
    expect(await finalizeUpload(meta, id)).toMatchObject({ ok: false, message: "We couldn't confirm whether this upload was saved. Refresh your reports before trying again." });
    expect(state.refresh).not.toHaveBeenCalled();
    const deletes = admin.fetch.mock.calls.filter(([, init]) => init?.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(String(deletes[0][0])).toContain("incoming");
    expect(state.log).toHaveBeenCalledWith("upload.cleanup_failed");
  });

  it("does not turn a successful upload into a failure because temporary cleanup failed", async () => {
    state.client = databaseFixture(reply({ org_id: "org" }), reply("ok"), reply(1)).client;
    state.admin = databaseFixture(new Response("Account,Amount\nIncome,100"), reply({ Key: "path" }), failure()).client;
    expect(await finalizeUpload(meta, id)).toEqual({ ok: true, version: 1 });
    expect(state.log).toHaveBeenCalledWith("upload.cleanup_failed");
  });
});
