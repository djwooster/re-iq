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

export async function readUpload(uploadId: string): Promise<void> {
  const admin = createAdminClient();
  if (!admin) dataUnavailable("reading.not_configured");
  const { data: upload } = await databaseResult(admin.from("uploads").select("id, org_id, property_id, report_type, file_name, storage_path").eq("id", uploadId).maybeSingle(), "reading.upload");
  if (!upload || !isReadable(upload)) return;

  // Claim it: only a new upload, or one whose last read failed, is read again.
  const { data: existing } = await databaseResult(admin.from("report_reads").select("status").eq("upload_id", uploadId).maybeSingle(), "reading.existing");
  if (existing && existing.status !== "failed") return;
  const claim = { upload_id: uploadId, org_id: upload.org_id, property_id: upload.property_id, status: "reading", model: MODEL, error: null };
  const claimed = existing
    ? await databaseResult(admin.from("report_reads").update(claim).eq("upload_id", uploadId).eq("status", "failed").select("id").maybeSingle(), "reading.claim")
    : await admin.from("report_reads").insert(claim).select("id").maybeSingle();
  if (claimed.error?.code === "23505") return; // Another reader claimed the unique upload first.
  if (claimed.error) dataUnavailable("reading.claim");
  if (!claimed.data) return; // Conditional update lost to another reader.

  const fail = async (event: string, message: string) => {
    log.error(event, { upload: uploadId });
    await databaseResult(admin.from("report_reads").update({ status: "failed", error: message }).eq("upload_id", uploadId).eq("status", "reading").select("id").single(), "reading.save_failure");
  };
  if (!process.env.ANTHROPIC_API_KEY) return fail("reading.not_configured", "Reading isn't set up yet.");

  const { data: blob, error: downloadError } = await admin.storage.from("reports").download(upload.storage_path as string);
  if (downloadError || !blob) return fail("reading.download_failed", "We couldn't open this file.");

  let reading;
  try {
    reading = await readReport(new Anthropic(), upload.file_name as string, new Uint8Array(await blob.arrayBuffer()), upload.report_type as string);
  } catch {
    return fail("reading.failed", "We couldn't read this file. Try again, or check it's the report you meant to send.");
  }
  const { layout, ...rest } = reading;
  await databaseResult(admin
    .from("report_reads")
    .update({
      status: "read",
      report_type: layout.report_type,
      period: layout.period && /^\d{4}-\d{2}$/.test(layout.period) ? `${layout.period}-01` : null,
      result: { ...rest, layout },
      read_at: new Date().toISOString(),
    })
    .eq("upload_id", uploadId).eq("status", "reading").select("id").single(), "reading.save_result");
  log.info("reading.done", { upload: uploadId, ms: reading.ms, input_tokens: reading.usage.input_tokens, output_tokens: reading.usage.output_tokens });
}

/** Starts reading every readable upload of these that hasn't been read (or failed last time). */
export async function readPending(uploadIds: string[]): Promise<void> {
  await Promise.all(uploadIds.map((id) => readUpload(id)));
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
      await databaseResult(admin.from("report_reads").update({ result: { ...r.result, months } }).eq("id", r.id).select("id").single(), "reading.months_save");
      filled.set(r.id, months);
    }),
  );
  return filled;
}
