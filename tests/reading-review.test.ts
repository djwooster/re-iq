import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@/lib/workspace/context";
import { loadReportReview, loadReview } from "@/lib/reading/review";

const state = vi.hoisted(() => ({ recover: vi.fn(), pending: vi.fn(), after: vi.fn(), report: vi.fn(), reads: vi.fn(), unread: vi.fn() }));
vi.mock("@/lib/reading/run", () => ({ recoverStaleReads: state.recover, readPending: state.pending, isReadable: (u: { file_name: string }) => u.file_name.endsWith(".csv") }));
vi.mock("@/lib/workspace/queries", () => ({ getReport: state.report, getReportReads: state.reads, getUnreadUploads: state.unread }));
vi.mock("next/server", () => ({ after: state.after }));
const ws = { orgId: "authorized-org" } as Workspace;
const upload = { id: "upload", property_id: "property", file_name: "synthetic.csv", created_at: "2026-12-11" };
beforeEach(() => { vi.resetAllMocks(); state.unread.mockResolvedValue([]); state.reads.mockResolvedValue([]); });

describe("request-driven recovery", () => {
  it("recovers before loading review states and never schedules existing failed reads", async () => {
    state.reads.mockResolvedValue([{ upload_id: upload.id, status: "failed" }]);
    expect(await loadReview(ws)).toEqual([{ upload_id: upload.id, status: "failed" }]);
    expect(state.recover).toHaveBeenCalledWith(ws.orgId);
    expect(state.recover.mock.invocationCallOrder[0]).toBeLessThan(state.reads.mock.invocationCallOrder[0]);
    expect(state.after).not.toHaveBeenCalled();
  });
  it("retries missing initial dispatch on a subsequent review request", async () => {
    state.unread.mockResolvedValue([upload]);
    expect(await loadReview(ws)).toMatchObject([{ upload_id: upload.id, status: "reading", attempt_count: 0 }]);
    await state.after.mock.calls[0][0]();
    expect(state.pending).toHaveBeenCalledWith([upload.id]);
  });
  it("also recovers on a direct report visit without restarting failed work", async () => {
    state.report.mockResolvedValue({ upload, read: { status: "failed" } });
    await loadReportReview(ws, upload.id);
    expect(state.recover).toHaveBeenCalledWith(ws.orgId);
    expect(state.after).not.toHaveBeenCalled();
  });
  it("shows a readable but unclaimed report as pending on direct visits", async () => {
    state.report.mockResolvedValue({ upload, read: null });
    expect(await loadReportReview(ws, upload.id)).toMatchObject({ read: { status: "reading" } });
    await state.after.mock.calls[0][0]();
    expect(state.pending).toHaveBeenCalledWith([upload.id]);
  });
  it("does not dispatch unsupported or inaccessible reports", async () => {
    state.report.mockResolvedValueOnce(null).mockResolvedValueOnce({ upload: { ...upload, file_name: "synthetic.pdf" }, read: null });
    expect(await loadReportReview(ws, "missing")).toBeNull();
    expect(await loadReportReview(ws, upload.id)).toMatchObject({ read: null });
    expect(state.after).not.toHaveBeenCalled();
  });
  it("does not pretend recovery succeeded when the database is unavailable", async () => {
    state.recover.mockRejectedValue(new Error("unavailable"));
    await expect(loadReview(ws)).rejects.toThrow("unavailable");
    expect(state.reads).not.toHaveBeenCalled();
    expect(state.after).not.toHaveBeenCalled();
  });
});
