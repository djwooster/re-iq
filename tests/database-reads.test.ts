import { beforeEach, describe, expect, it, vi } from "vitest";
import * as queries from "@/lib/workspace/queries";
import { getConfirmedFigures } from "@/lib/workspace/financials";
import { getConfirmedUnits } from "@/lib/workspace/occupancy";
import type { Workspace, UploaderContext } from "@/lib/workspace/context";
import { DataUnavailable } from "@/lib/supabase/result";
import { databaseFixture, failure, reply } from "./database-fixture";

const mocks = vi.hoisted(() => ({ months: vi.fn(), log: vi.fn() }));
vi.mock("@/lib/reading/run", () => ({ addMissingMonths: mocks.months }));
vi.mock("@/lib/logger", () => ({ log: { error: mocks.log } }));
beforeEach(() => vi.clearAllMocks());

const workspace = (client: Workspace["supabase"]): Workspace & UploaderContext => ({
  supabase: client, orgId: "org", userId: "user", orgName: "Org", role: "owner", setupCompletedAt: null, orgs: [],
});
const readers: [string, (ws: Workspace & UploaderContext) => Promise<unknown>, number][] = [
  ["properties", queries.listProperties, 1], ["companies", queries.listCompanies, 1],
  ["managers", queries.getManagers, 3], ["property reports", (ws) => queries.getPropertyReports(ws, "id"), 3],
  ["period uploads", (ws) => queries.getUploadsForPeriod(ws, "2026-11-01"), 1],
  ["latest reports", (ws) => queries.getLatestReports(ws, ["t12"]), 1],
  ["thresholds", queries.getThresholds, 1], ["uploader properties", queries.getUploaderProperties, 1],
  ["uploader history", (ws) => queries.getUploaderHistory(ws, "id"), 1], ["reads", queries.getReportReads, 1],
  ["unread uploads", queries.getUnreadUploads, 2], ["reports", queries.getReports, 3],
  ["one report", (ws) => queries.getReport(ws, "id"), 2],
  ["financial figures", getConfirmedFigures, 1], ["occupancy", getConfirmedUnits, 1],
];

describe("database read failures", () => {
  for (const [name, read, requests] of readers) {
    for (let failed = 0; failed < requests; failed++) {
      it(`${name}: rejects failure in operation ${failed + 1}, including parallel siblings`, async () => {
        const db = databaseFixture(...Array.from({ length: requests }, (_, i) => i === failed ? failure() : reply([])));
        await expect(read(workspace(db.client))).rejects.toBeInstanceOf(DataUnavailable);
        expect(JSON.stringify(mocks.log.mock.calls)).not.toMatch(/private|resident|secret payload/);
      });
    }
  }

  it("preserves genuine empty results and absent records", async () => {
    await expect(queries.listProperties(workspace(databaseFixture(reply([])).client))).resolves.toEqual([]);
    await expect(getConfirmedFigures(workspace(databaseFixture(reply([])).client))).resolves.toEqual({});
    await expect(getConfirmedUnits(workspace(databaseFixture(reply([])).client))).resolves.toEqual({});
    await expect(queries.getReport(workspace(databaseFixture(reply(null), reply(null)).client), "id")).resolves.toBeNull();
  });

  it("does not make an owner-only invite query for a member", async () => {
    const db = databaseFixture(reply([]), reply([]));
    await expect(queries.getManagers({ ...workspace(db.client), role: "member" })).resolves.toEqual({ uploaders: [], invites: [] });
    expect(db.fetch).toHaveBeenCalledTimes(2);
  });

  it("rejects transport failures without exposing their message", async () => {
    const db = databaseFixture(new Error("resident@example.test secret"));
    await expect(queries.listProperties(workspace(db.client))).rejects.toThrow("We couldn't verify your data");
  });

  it.each([queries.listProperties, getConfirmedFigures, getConfirmedUnits])("rejects a capped financial input instead of trusting its partial rows", async (read) => {
    const db = databaseFixture(reply([], 200, { "Content-Range": "*/1001" }));
    await expect(read(workspace(db.client))).rejects.toBeInstanceOf(DataUnavailable);
  });
});

describe("confirmed financial data", () => {
  const figures = { totalIncome: 100, totalExpenses: 100, noi: 0 };
  const row = { id: "read", property_id: "property", period: "2026-11-01", report_type: "income_statement", confirmed_at: "2026-12-01", figures, months: { "2026-11-01": figures }, has_layout: null };

  it("preserves real zero values and the existing financial calculation", async () => {
    const db = databaseFixture(reply([row]));
    await expect(getConfirmedFigures(workspace(db.client))).resolves.toEqual({ property: { "2026-11-01": { income: 100, expenses: 100, noi: 0 } } });
  });

  it("preserves null income instead of substituting zero when NOI is known", async () => {
    const db = databaseFixture(reply([{ ...row, months: { "2026-11-01": { ...figures, totalIncome: null } } }]));
    const result = await getConfirmedFigures(workspace(db.client));
    expect(result.property["2026-11-01"].income).toBeNull();
  });

  it("does not silently drop a confirmed report with unusable totals", async () => {
    const db = databaseFixture(reply([{ ...row, months: { "2026-11-01": { totalIncome: null, totalExpenses: null, noi: null } } }]));
    await expect(getConfirmedFigures(workspace(db.client))).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("does not fall back to one month if historical months could not be recovered", async () => {
    mocks.months.mockResolvedValue(new Map());
    const db = databaseFixture(reply([{ ...row, months: null, has_layout: "Sheet1" }]));
    await expect(getConfirmedFigures(workspace(db.client))).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("propagates historical-storage failure even when other valid reports are present", async () => {
    mocks.months.mockRejectedValue(new DataUnavailable());
    const db = databaseFixture(reply([row, { ...row, id: "old", months: null, has_layout: "Sheet1" }]));
    await expect(getConfirmedFigures(workspace(db.client))).rejects.toBeInstanceOf(DataUnavailable);
  });
});
