import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readUpload, addMissingMonths } from "@/lib/reading/run";
import { DataUnavailable } from "@/lib/supabase/result";
import { databaseFixture, failure, reply } from "./database-fixture";

const state = vi.hoisted(() => ({ admin: null as SupabaseClient | null, read: vi.fn(), months: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => state.admin }));
vi.mock("@/lib/reading/read", () => ({ readReport: state.read, monthsFromLayout: state.months }));
vi.mock("@/lib/logger", () => ({ log: { info: state.info, error: state.error } }));
const figures = { totalIncome: 100, totalExpenses: 50, noi: 50 };
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv("ANTHROPIC_API_KEY", "test-only");
  state.read.mockResolvedValue({ layout: { report_type: "t12", period: "2026-11" }, ms: 1, usage: { input_tokens: 0, output_tokens: 0 } });
  state.months.mockReturnValue({ "2026-11-01": figures });
});
const upload = { id: "upload", org_id: "org", property_id: "property", report_type: "t12", file_name: "report.csv", storage_path: "path" };
const oldRead = { id: "read", result: { layout: {} }, uploads: { storage_path: "path" } };

describe("reading persistence", () => {
  it("does not log reading.done when saving its result fails", async () => {
    state.admin = databaseFixture(reply(upload), reply(null), reply({ id: "read" }), new Response("bytes"), failure()).client;
    await expect(readUpload("upload")).rejects.toBeInstanceOf(DataUnavailable);
    expect(state.info).not.toHaveBeenCalled();
  });

  it("surfaces failure to persist the failed state", async () => {
    state.read.mockRejectedValue(new Error("parse failure"));
    state.admin = databaseFixture(reply(upload), reply(null), reply({ id: "read" }), new Response("bytes"), failure()).client;
    await expect(readUpload("upload")).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("does not read after a lost conditional claim", async () => {
    state.admin = databaseFixture(reply(upload), reply({ status: "failed" }), reply(null)).client;
    await readUpload("upload");
    expect(state.read).not.toHaveBeenCalled();
  });

  it("still treats a duplicate insert claim as another reader owning the work", async () => {
    state.admin = databaseFixture(reply(upload), reply(null), reply({ code: "23505" }, 409)).client;
    await readUpload("upload");
    expect(state.read).not.toHaveBeenCalled();
  });
});

describe("historical month retrieval", () => {
  it.each(["query", "storage", "save"])("rejects %s failure rather than returning partial months", async (stage) => {
    const responses = stage === "query" ? [failure()] : stage === "storage" ? [reply([oldRead]), failure()] : [reply([oldRead]), new Response("bytes"), failure()];
    state.admin = databaseFixture(...responses).client;
    await expect(addMissingMonths(["read"])).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("requires every requested read to be present", async () => {
    state.admin = databaseFixture(reply([oldRead])).client;
    await expect(addMissingMonths(["read", "missing"])).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("uses months concurrently filled by another request", async () => {
    const months = { "2026-11-01": figures };
    const db = databaseFixture(reply([{ ...oldRead, result: { months } }]));
    state.admin = db.client;
    expect((await addMissingMonths(["read"])).get("read")).toEqual(months);
    expect(db.fetch).toHaveBeenCalledTimes(1);
  });
});
