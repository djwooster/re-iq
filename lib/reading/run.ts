import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { log } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { databaseResult, dataUnavailable } from "@/lib/supabase/result";
import { MODEL } from "./layout";
import { monthsFromLayout, readReport, type Figures } from "./read";

/**
 * Reads uploads in the background (after the upload's response, via `after()`), as the service
 * role: no user is waiting, and the result is a draft until an owner or member confirms it.
 * Callers pass upload ids they already know the user may see.
 */

/** Report types the reader handles today, plus "other" (the user wasn't sure; reading says what it is). */
const READABLE_TYPES = new Set(["income_statement", "t12", "ar_aging", "box_score", "other"]);
const READABLE_FILES = /\.(xlsx|xls|csv)$/i;

export const isReadable = (u: { report_type: string; file_name: string }) => READABLE_TYPES.has(u.report_type) && READABLE_FILES.test(u.file_name);

export type ReadRequest = { mode: "retry" | "reread"; expectedAttempt: string | null };

/** Initial requests never retry failures. Manual requests carry the version the user saw. */
export async function readUpload(uploadId: string, request?: ReadRequest): Promise<boolean> {
  const admin = createAdminClient();
  if (!admin) dataUnavailable("reading.not_configured");
  const { data: upload } = await databaseResult(admin.from("uploads").select("id, org_id, property_id, report_type, file_name, storage_path").eq("id", uploadId).maybeSingle(), "reading.upload");
  if (!upload || !isReadable(upload)) return false;
  const { data: claim } = await databaseResult(admin.rpc("claim_report_read", {
    target_upload: uploadId, read_model: MODEL, request_mode: request?.mode ?? "initial",
    expected_attempt: request?.expectedAttempt ?? null,
  }).maybeSingle(), "reading.claim");
  if (!claim) return false;
  const { attempt_id: attempt, attempt_count: count } = claim as { attempt_id: string; attempt_count: number };
  const started = Date.now();
  log.info("reading.started", { upload: uploadId, attempt, count });

  // Retry only persistence, using exactly the same fenced payload. Never rerun AI on a save error.
  const finish = async (result: unknown, category: string | null, message: string | null) => {
    for (let n = 0; n < 2; n++) {
      try {
        const { data } = await databaseResult(admin.rpc("finish_report_read", {
          target_upload: uploadId, target_attempt: attempt, read_result: result,
          category, safe_error: message,
        }), "reading.save_result");
        if (data !== true) {
          log.info("reading.superseded", { upload: uploadId, attempt, ms: Date.now() - started });
          return false;
        }
        log.info(category ? "reading.failure_saved" : "reading.done", { upload: uploadId, attempt, category, ms: Date.now() - started });
        return true;
      } catch {
        if (n === 1) {
          log.error("reading.persistence_failed", { upload: uploadId, attempt, category: "persistence", ms: Date.now() - started });
          dataUnavailable("reading.save_result");
        }
      }
    }
    return false;
  };
  const fail = (category: string, message: string) => {
    log.error("reading.failed", { upload: uploadId, attempt, category, ms: Date.now() - started });
    return finish(null, category, message);
  };
  if (!process.env.ANTHROPIC_API_KEY) return fail("configuration", "Reading isn't set up yet.");

  let bytes: Uint8Array;
  try {
    const { data: blob, error } = await admin.storage.from("reports").download(upload.storage_path as string);
    if (error) throw error;
    if (!blob) throw new Error("storage");
    bytes = new Uint8Array(await blob.arrayBuffer());
  } catch (error) {
    const missing = typeof error === "object" && error !== null && "status" in error && error.status === 404;
    return fail(missing ? "source_missing" : "storage", missing
      ? "The original file is missing. Upload a new copy."
      : "We couldn't open this file. Try again shortly.");
  }
  let reading;
  try {
    // SDK defaults retry timeouts and server errors. Disable those hidden, potentially paid retries.
    reading = await readReport(new Anthropic({ timeout: 60_000, maxRetries: 0, logLevel: "off" }), upload.file_name as string, bytes, upload.report_type as string);
  } catch (error) {
    let category = "invalid_report";
    if (error instanceof Anthropic.APIConnectionTimeoutError) category = "timeout";
    else if (error instanceof Anthropic.APIConnectionError) category = "temporary";
    else if (error instanceof Anthropic.APIError) {
      const status = error.status ?? 0;
      category = status === 429 ? "rate_limit" : status === 408 ? "timeout"
        : status >= 500 || status === 409 ? "temporary"
        : status === 401 || status === 403 ? "configuration" : "provider_rejected";
    }
    return fail(category, ["timeout", "temporary", "rate_limit"].includes(category)
      ? "The reading service was unavailable. Try again shortly."
      : "We couldn't interpret this report. Check the file before trying again.");
  }
  return finish(reading, null, null);
}

/** At most two candidates per request. Remaining unread files are picked up on a later visit. */
export async function readPending(uploadIds: string[]): Promise<void> {
  await Promise.all([...new Set(uploadIds)].slice(0, 2).map(async (id) => {
    try { await readUpload(id); }
    catch { log.error("reading.background_failed", { upload: id }); }
  }));
}

/** Opportunistic expiry does not call AI. The database remains authoritative about lease time. */
export async function recoverStaleReads(orgId: string): Promise<void> {
  const admin = createAdminClient();
  if (!admin) dataUnavailable("reading.not_configured");
  const { data } = await databaseResult(admin.rpc("recover_report_reads", { target_org: orgId }), "reading.recover");
  if (data) log.error("reading.interrupted", { org: orgId, count: data, category: "interrupted" });
}

/**
 * Every month's figures for reads stored before the reader kept them (it kept only the report's own
 * month). Uses the layout already read and the original file: no Claude call, and the read keeps its
 * status, confirmation and account changes. Callers pass read ids the user may see. Returns what it
 * filled in, by read id. Any incomplete result fails the dashboard rather than dropping months.
 */
export async function addMissingMonths(readIds: string[]): Promise<Map<string, Record<string, Figures>>> {
  const filled = new Map<string, Record<string, Figures>>();
  const admin = createAdminClient();
  if (!readIds.length) return filled;
  if (!admin) dataUnavailable("reading.months_not_configured");
  const { data } = await databaseResult(admin.from("report_reads").select("id, result, uploads(storage_path)").in("id", readIds), "reading.months");
  if (!data || data.length !== new Set(readIds).size) dataUnavailable("reading.months_incomplete");
  await Promise.all(
    (data as unknown as { id: string; result: Record<string, unknown> & { layout: Parameters<typeof monthsFromLayout>[0]; months?: Record<string, Figures> }; uploads: { storage_path: string } | null }[]).map(async (r) => {
      // Another request may have completed the existing backfill since the dashboard's query.
      if (r.result?.months && Object.keys(r.result.months).length) {
        filled.set(r.id, r.result.months);
        return;
      }
      if (!r.uploads?.storage_path || !r.result?.layout) dataUnavailable("reading.months_source_missing");
      const { data: blob } = await databaseResult(admin.storage.from("reports").download(r.uploads.storage_path), "reading.months_download");
      if (!blob) dataUnavailable("reading.months_source_missing");
      let months;
      try {
        months = monthsFromLayout(r.result.layout, new Uint8Array(await blob.arrayBuffer()));
      } catch {
        dataUnavailable("reading.months_parse");
      }
      if (!Object.keys(months).length) dataUnavailable("reading.months_empty");
      await databaseResult(admin.from("report_reads").update({ result: { ...r.result, months } }).eq("id", r.id).eq("result", JSON.stringify(r.result)).select("id").single(), "reading.months_save");
      filled.set(r.id, months);
    }),
  );
  return filled;
}
