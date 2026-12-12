import Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readUpload, readPending, recoverStaleReads, addMissingMonths } from "@/lib/reading/run";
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
    state.admin = databaseFixture(reply(upload), reply({ attempt_id: "attempt", attempt_count: 1 }), new Response("bytes"), failure(), failure()).client;
    await expect(readUpload("upload")).rejects.toBeInstanceOf(DataUnavailable);
    expect(state.info).not.toHaveBeenCalledWith("reading.done", expect.anything());
  });

  it("surfaces failure to persist the failed state", async () => {
    state.read.mockRejectedValue(new Error("parse failure"));
    state.admin = databaseFixture(reply(upload), reply({ attempt_id: "attempt", attempt_count: 1 }), new Response("bytes"), failure(), failure()).client;
    await expect(readUpload("upload")).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("does not read after a lost conditional claim", async () => {
    state.admin = databaseFixture(reply(upload), reply(null)).client;
    await readUpload("upload");
    expect(state.read).not.toHaveBeenCalled();
  });

  it("does not retry a failed report on an initial request", async () => {
    state.admin = databaseFixture(reply(upload), reply(null)).client;
    await readUpload("upload");
    expect(state.read).not.toHaveBeenCalled();
  });
});

describe("bounded processing and safe diagnostics", () => {
  it("retries a result save once without repeating AI", async () => {
    const db = databaseFixture(reply(upload), reply({ attempt_id: "attempt", attempt_count: 1 }), new Response("bytes"), failure(), reply(true));
    state.admin = db.client;
    expect(await readUpload("upload")).toBe(true);
    expect(state.read).toHaveBeenCalledTimes(1);
    const bodies = db.fetch.mock.calls.slice(-2).map((call) => call[1]?.body);
    expect(bodies[0]).toBe(bodies[1]);
    expect(state.info).toHaveBeenCalledWith("reading.done", expect.objectContaining({ attempt: "attempt" }));
    const client = state.read.mock.calls[0][0] as Anthropic;
    expect(client.maxRetries).toBe(0);
    expect(client.timeout).toBe(60_000);
  });
  it("does not log completion for an expired, deleted or superseded attempt", async () => {
    state.admin = databaseFixture(reply(upload), reply({ attempt_id: "attempt", attempt_count: 1 }), new Response("bytes"), reply(false)).client;
    expect(await readUpload("upload")).toBe(false);
    expect(state.info).not.toHaveBeenCalledWith("reading.done", expect.anything());
    expect(state.info).toHaveBeenCalledWith("reading.superseded", expect.anything());
  });
  it.each([
    [new Anthropic.APIConnectionTimeoutError(), "timeout"],
    [new Anthropic.APIConnectionError({ message: "private payload" }), "temporary"],
    [new Anthropic.APIError(429, {}, "private payload", new Headers()), "rate_limit"],
    [new Anthropic.APIError(503, {}, "private payload", new Headers()), "temporary"],
    [new Anthropic.APIError(408, {}, "private payload", new Headers()), "timeout"],
    [new Anthropic.APIError(401, {}, "private payload", new Headers()), "configuration"],
    [new Anthropic.APIError(400, {}, "private payload", new Headers()), "provider_rejected"],
    [new Error("private payload"), "invalid_report"],
  ])("classifies %s without automatic AI retries or raw error logging", async (error, category) => {
    state.read.mockRejectedValue(error);
    const db = databaseFixture(reply(upload), reply({ attempt_id: "attempt", attempt_count: 1 }), new Response("bytes"), reply(true));
    state.admin = db.client;
    await readUpload("upload");
    expect(state.read).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(db.fetch.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ category });
    expect(JSON.stringify(state.error.mock.calls)).not.toContain("private payload");
    expect(state.info).not.toHaveBeenCalledWith("reading.done", expect.anything());
  });
  it("records a thrown storage failure without calling AI", async () => {
    state.admin = databaseFixture(reply(upload), reply({ attempt_id: "attempt", attempt_count: 1 }), failure(), reply(true)).client;
    await readUpload("upload");
    expect(state.read).not.toHaveBeenCalled();
    expect(state.error).toHaveBeenCalledWith("reading.failed", expect.objectContaining({ category: "storage" }));
  });
  it("distinguishes a missing original from temporary storage unavailability", async () => {
    const db = databaseFixture(reply(upload), reply({ attempt_id: "attempt", attempt_count: 1 }), reply({ message: "missing", statusCode: "404" }, 404), reply(true));
    state.admin = db.client;
    await readUpload("upload");
    expect(state.read).not.toHaveBeenCalled();
    expect(state.error).toHaveBeenCalledWith("reading.failed", expect.objectContaining({ category: "source_missing" }));
  });
  it("leaves recovery observable without starting any reads", async () => {
    state.admin = databaseFixture(reply(2)).client;
    await recoverStaleReads("org");
    expect(state.read).not.toHaveBeenCalled();
    expect(state.error).toHaveBeenCalledWith("reading.interrupted", expect.objectContaining({ count: 2 }));
  });
  it("caps and deduplicates a batch while isolating a failed candidate", async () => {
    const db = databaseFixture(reply(null), failure());
    state.admin = db.client;
    await readPending(["first", "first", "second", "third"]);
    expect(db.fetch).toHaveBeenCalledTimes(2);
    expect(state.error).toHaveBeenCalledWith("reading.background_failed", { upload: "second" });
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
