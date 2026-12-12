"use server";

import { createHash, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { AccessDenied, getViewer } from "@/lib/auth/access";
import { checkLimit } from "@/lib/auth/rate-limit";
import { log } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { databaseResult, dataUnavailable } from "@/lib/supabase/result";
import { readPending } from "@/lib/reading/run";
import { getUploadContext } from "@/lib/workspace/context";
import { isReportType } from "./report-types";
import { stripMetadata } from "./strip-metadata";
import { ACCEPTED_EXTENSIONS, MAX_UPLOAD_BYTES, REJECTION_MESSAGE, checkFile, extensionOf, isImage, safeFileName } from "./validate";

/**
 * Uploads. The browser can't send 25 MB through our server (Vercel caps request bodies at 4.5 MB),
 * so:
 *  1. startUpload checks access, the rate limit and the org's daily cap, then returns a one-time
 *     signed URL into the private "incoming" bucket, which no client can read.
 *  2. The browser uploads the file there.
 *  3. finalizeUpload reads it back, checks the real contents, strips photo metadata, writes the
 *     result to the private "reports" bucket, records it (record_upload re-checks access), and
 *     deletes the incoming copy whatever happens.
 *  4. After the response, the file is read (lib/reading/run.ts) into a draft for review.
 */

export interface UploadMeta {
  propertyId: string;
  reportType: string;
  period: string; // YYYY-MM
  fileName: string;
}

export type StartResult = { ok: true; uploadId: string; path: string; token: string } | { ok: false; message: string };
export type FinishResult = { ok: true; version: number } | { ok: false; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NO_ACCESS = "You can't upload to this property. Ask the owner to check your access.";
const TRY_AGAIN = "Something went wrong on our side. Try again shortly.";

function checkMeta(meta: UploadMeta): string | null {
  if (!UUID.test(meta.propertyId)) return NO_ACCESS;
  if (!isReportType(meta.reportType)) return "Choose a report type.";
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(meta.period)) return "Choose the month this report covers.";
  if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(extensionOf(meta.fileName))) return REJECTION_MESSAGE.type_not_allowed;
  return null;
}

const pathFor = (orgId: string, meta: UploadMeta, uploadId: string) => `${orgId}/${meta.propertyId}/${uploadId}/${safeFileName(meta.fileName)}`;

/** The org a property belongs to, read as the caller (row-level security hides properties they can't see). */
async function propertyOrg(supabase: Awaited<ReturnType<typeof getUploadContext>>["supabase"], propertyId: string): Promise<string | null> {
  const { data } = await databaseResult(supabase.from("properties").select("org_id").eq("id", propertyId).maybeSingle(), "upload.property");
  return (data?.org_id as string | undefined) ?? null;
}

function accessMessage(status: unknown): string | null {
  if (status === "ok") return null;
  if (status === "org_cap") return "Your organization has reached today's upload limit. Try again tomorrow.";
  if (status === "no_access") return NO_ACCESS;
  return dataUnavailable("upload.access_response");
}

export async function startUpload(meta: UploadMeta, size: number): Promise<StartResult> {
  const { supabase, userId } = await getUploadContext();
  const invalid = checkMeta(meta);
  if (invalid) return { ok: false, message: invalid };
  const orgId = await propertyOrg(supabase, meta.propertyId);
  if (!orgId) return { ok: false, message: NO_ACCESS };
  if (size <= 0) return { ok: false, message: REJECTION_MESSAGE.empty };
  if (size > MAX_UPLOAD_BYTES) return { ok: false, message: REJECTION_MESSAGE.too_large };

  const limit = await checkLimit("upload", userId);
  if (limit === "limited") return { ok: false, message: "You've uploaded a lot in the last hour. Try again later." };
  if (limit === "unavailable") return { ok: false, message: TRY_AGAIN };

  const { data: status } = await databaseResult(supabase.rpc("can_upload", { target_property: meta.propertyId }), "upload.access");
  const denied = accessMessage(status);
  if (denied) return { ok: false, message: denied };

  const admin = createAdminClient();
  if (!admin) return { ok: false, message: TRY_AGAIN };
  const uploadId = randomUUID();
  const path = pathFor(orgId, meta, uploadId);
  const { data, error } = await admin.storage.from("incoming").createSignedUploadUrl(path);
  if (error || !data) {
    log.error("upload.sign_failed");
    return { ok: false, message: TRY_AGAIN };
  }
  return { ok: true, uploadId, path, token: data.token };
}

export async function finalizeUpload(meta: UploadMeta, uploadId: string): Promise<FinishResult> {
  const { supabase } = await getUploadContext();
  const invalid = checkMeta(meta);
  if (invalid || !UUID.test(uploadId)) return { ok: false, message: invalid ?? NO_ACCESS };
  const orgId = await propertyOrg(supabase, meta.propertyId);
  if (!orgId) return { ok: false, message: NO_ACCESS };
  const admin = createAdminClient();
  if (!admin) return { ok: false, message: TRY_AGAIN };
  const path = pathFor(orgId, meta, uploadId);

  try {
    const { data: status } = await databaseResult(supabase.rpc("can_upload", { target_property: meta.propertyId }), "upload.access");
    const denied = accessMessage(status);
    if (denied) return { ok: false, message: denied };

    const { data: blob, error: readError } = await admin.storage.from("incoming").download(path);
    if (readError || !blob) {
      log.error("upload.download_failed");
      return { ok: false, message: "We couldn't retrieve that file. Try again shortly." };
    }
    const original = new Uint8Array(await blob.arrayBuffer());

    const verdict = checkFile(meta.fileName, original);
    if (!verdict.ok) return { ok: false, message: REJECTION_MESSAGE[verdict.reason] };
    const bytes = isImage(verdict.kind) ? stripMetadata(verdict.kind, original) : original;
    const sha256 = createHash("sha256").update(bytes).digest("hex");

    const { error: writeError } = await admin.storage.from("reports").upload(path, bytes, { contentType: verdict.contentType, upsert: false });
    if (writeError) {
      log.error("upload.store_failed");
      return { ok: false, message: TRY_AGAIN };
    }
    const { data: version, error: recordError } = await supabase.rpc("record_upload", {
      upload_id: uploadId,
      target_property: meta.propertyId,
      report_type: meta.reportType,
      period: `${meta.period}-01`,
      file_name: safeFileName(meta.fileName),
      size_bytes: bytes.length,
      content_type: verdict.contentType,
      sha256,
    });
    if (recordError || typeof version !== "number") {
      log.error("upload.record_failed");
      // A transport failure can occur after commit. Do not delete a possibly committed report.
      // Definite database rejections can safely remove the unrecorded object.
      if (recordError && /^(23|42)/.test(recordError.code)) {
        const cleanup = await admin.storage.from("reports").remove([path]).catch(() => ({ error: true }));
        if (cleanup.error) log.error("upload.rollback_failed");
      }
      return { ok: false, message: recordError?.code === "42501" && recordError.message === "not_allowed" ? NO_ACCESS : "We couldn't confirm whether this upload was saved. Refresh your reports before trying again." };
    }
    revalidatePath("/upload");
    revalidatePath("/app", "layout");
    // Read it once the response is sent; the draft shows in Review when it's done.
    after(() => readPending([uploadId]));
    return { ok: true, version };
  } finally {
    const cleanup = await admin.storage.from("incoming").remove([path]).catch(() => ({ error: true }));
    if (cleanup.error) log.error("upload.cleanup_failed"); // The committed upload remains usable; do not mask its result.
  }
}

/**
 * A 60-second download link for one upload, as an attachment. The record lookup and the signed URL
 * both run as the signed-in user, so row-level security and the storage policy decide access:
 * owners and members of the org, or the uploader who uploaded it while they keep access.
 */
export async function downloadUrl(uploadId: string): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
  const viewer = await getViewer();
  if (viewer.kind !== "user") throw new AccessDenied();
  if (!UUID.test(uploadId)) return { ok: false, message: "That file isn't available." };
  const supabase = await createClient();
  const { data: upload } = await databaseResult(supabase.from("uploads").select("storage_path, file_name").eq("id", uploadId).maybeSingle(), "download.upload");
  if (!upload) return { ok: false, message: "That file isn't available." };
  const { data, error } = await supabase.storage.from("reports").createSignedUrl(upload.storage_path as string, 60, { download: upload.file_name as string });
  if (error || !data) {
    log.error("download.sign_failed");
    return { ok: false, message: "We couldn't prepare the download. Try again shortly." };
  }
  return { ok: true, url: data.signedUrl };
}
