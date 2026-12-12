"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { getWorkspace } from "./context";
import { log } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { databaseResult } from "@/lib/supabase/result";
import { readUpload } from "@/lib/reading/run";
import { CHART_OF_ACCOUNTS, KPIS } from "./kpis";

/**
 * Owner actions for properties and property managers (uploaders). Each runs as the signed-in user,
 * so row-level security and the database functions re-check that they own the org.
 */

export type Result = { ok: true } | { ok: false; message: string };
export type InviteResult = { ok: true; url: string } | { ok: false; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OWNERS_ONLY = { ok: false, message: "Only owners can change this." } as const;
const TRY_AGAIN = { ok: false, message: "We couldn't confirm that change. Refresh to check before trying again." } as const;

const refresh = () => revalidatePath("/app", "layout");

function readProperty(fd: FormData) {
  const name = String(fd.get("name") ?? "").trim();
  const address = String(fd.get("address") ?? "").trim();
  const units = String(fd.get("unit_count") ?? "").trim();
  if (!name || name.length > 120) return { error: "Give the property a name (up to 120 characters)." } as const;
  if (address.length > 300) return { error: "That address is too long." } as const;
  const unit_count = units === "" ? null : Number(units);
  if (unit_count !== null && (!Number.isInteger(unit_count) || unit_count < 0 || unit_count > 100000)) return { error: "Units should be a whole number." } as const;
  return { value: { name, address: address || null, unit_count } } as const;
}

export async function createProperty(fd: FormData): Promise<Result> {
  const ws = await getWorkspace();
  if (ws.role !== "owner") return OWNERS_ONLY;
  const parsed = readProperty(fd);
  if ("error" in parsed) return { ok: false, message: parsed.error! };
  const { error } = await ws.supabase.from("properties").insert({ org_id: ws.orgId, ...parsed.value });
  if (error) {
    log.error("workspace.createProperty_failed");
    return TRY_AGAIN;
  }
  refresh();
  return { ok: true };
}

export async function updateProperty(id: string, fd: FormData): Promise<Result> {
  const ws = await getWorkspace();
  if (ws.role !== "owner" || !UUID.test(id)) return OWNERS_ONLY;
  const parsed = readProperty(fd);
  if ("error" in parsed) return { ok: false, message: parsed.error! };
  const { error } = await ws.supabase.from("properties").update(parsed.value).eq("id", id).eq("org_id", ws.orgId).select("id").single();
  if (error) {
    log.error("workspace.updateProperty_failed");
    return TRY_AGAIN;
  }
  refresh();
  return { ok: true };
}

const readName = (raw: string) => {
  const name = raw.trim();
  return name && name.length <= 120 ? name : null;
};

/** Setup adds properties by name alone, then uploads to them, so it needs the new id. */
export async function addPropertyNamed(raw: string): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const ws = await getWorkspace();
  if (ws.role !== "owner") return OWNERS_ONLY;
  const name = readName(raw);
  if (!name) return { ok: false, message: "Give the property a name (up to 120 characters)." };
  const { data, error } = await ws.supabase.from("properties").insert({ org_id: ws.orgId, name }).select("id").single();
  if (error || !data) {
    log.error("workspace.addPropertyNamed_failed");
    return TRY_AGAIN;
  }
  refresh();
  return { ok: true, id: data.id as string };
}

/** Renames a property and leaves its address and unit count alone. */
export async function renameProperty(id: string, raw: string): Promise<Result> {
  const ws = await getWorkspace();
  if (ws.role !== "owner" || !UUID.test(id)) return OWNERS_ONLY;
  const name = readName(raw);
  if (!name) return { ok: false, message: "Give the property a name (up to 120 characters)." };
  const { error } = await ws.supabase.from("properties").update({ name }).eq("id", id).eq("org_id", ws.orgId).select("id").single();
  if (error) {
    log.error("workspace.renameProperty_failed");
    return TRY_AGAIN;
  }
  refresh();
  return { ok: true };
}

/** Archiving stops new uploads to the property; its reports stay. */
export async function setPropertyArchived(id: string, archived: boolean): Promise<Result> {
  const ws = await getWorkspace();
  if (ws.role !== "owner" || !UUID.test(id)) return OWNERS_ONLY;
  const { error } = await ws.supabase.from("properties").update({ archived_at: archived ? new Date().toISOString() : null }).eq("id", id).eq("org_id", ws.orgId).select("id").single();
  if (error) {
    log.error("workspace.setPropertyArchived_failed");
    return TRY_AGAIN;
  }
  refresh();
  return { ok: true };
}

/**
 * Deletes a property for good: its stored files, its reports and what was read from them, and
 * manager access to it. Owners only; the person types DELETE to confirm.
 */
export async function deleteProperty(id: string, confirm: string): Promise<Result> {
  const ws = await getWorkspace();
  if (ws.role !== "owner" || !UUID.test(id)) return OWNERS_ONLY;
  if (confirm.trim() !== "DELETE") return { ok: false, message: "Type DELETE to confirm." };
  // Read as the user first: row-level security confirms the property is in their org.
  const { data: property } = await databaseResult(ws.supabase.from("properties").select("id").eq("id", id).eq("org_id", ws.orgId).maybeSingle(), "deleteProperty.lookup");
  if (!property) return TRY_AGAIN;
  const admin = createAdminClient();
  if (!admin) return TRY_AGAIN;
  const { data: uploads } = await databaseResult(admin.from("uploads").select("storage_path", { count: "exact" }).eq("property_id", id).eq("org_id", ws.orgId), "deleteProperty.files");
  const paths = (uploads ?? []).map((u) => u.storage_path as string);
  for (let i = 0; i < paths.length; i += 500) {
    const { error } = await admin.storage.from("reports").remove(paths.slice(i, i + 500));
    if (error) {
      log.error("workspace.deleteProperty_failed");
      return TRY_AGAIN;
    }
  }
  // Uploads, reads and manager access go with it (on delete cascade).
  const { error } = await admin.from("properties").delete().eq("id", id).eq("org_id", ws.orgId).select("id").single();
  if (error) {
    log.error("workspace.deleteProperty_failed");
    return TRY_AGAIN;
  }
  log.info("property.deleted", { property: id, org: ws.orgId, by: ws.userId, files: paths.length });
  refresh();
  return { ok: true };
}

/** Invites a property manager to upload to the chosen properties (none is fine: grant access later). Returns the link, shown once. */
export async function inviteUploader(email: string, propertyIds: string[]): Promise<InviteResult> {
  const ws = await getWorkspace();
  if (ws.role !== "owner") return OWNERS_ONLY;
  const normalized = email.trim().toLowerCase();
  if (normalized.length > 254 || !EMAIL.test(normalized)) return { ok: false, message: "That doesn't look like an email address." };
  if (!propertyIds.every((p) => UUID.test(p))) return TRY_AGAIN;
  const { data: token, error } = await ws.supabase.rpc("create_org_invite", { target_org: ws.orgId, invite_email: normalized, invite_role: "uploader", property_ids: propertyIds });
  if ((error?.code === "23514" && ["invite_conflict", "invalid_property"].includes(error.message)) ||
    (error?.code === "42501" && error.message === "not_allowed")) return { ok: false, message: "This person can't be invited to your organization." };
  if (error || typeof token !== "string") {
    log.error("invite.create_failed");
    return TRY_AGAIN;
  }
  const h = await headers();
  const origin = h.get("origin") ?? `https://${h.get("host")}`;
  refresh();
  return { ok: true, url: `${origin}/invite?token=${token}` };
}

export async function revokePendingInvite(inviteId: string): Promise<Result> {
  const ws = await getWorkspace();
  if (ws.role !== "owner" || !UUID.test(inviteId)) return OWNERS_ONLY;
  const { data, error } = await ws.supabase.rpc("revoke_org_invite", { invite_id: inviteId });
  if (error) {
    log.error("workspace.revokePendingInvite_failed");
    return TRY_AGAIN;
  }
  if (data !== true) return { ok: false, message: "This invite is no longer pending. Refresh to see its current status." };
  refresh();
  return { ok: true };
}

/** Sets exactly which properties an uploader can upload to. Takes effect immediately. */
export async function setUploaderAccess(userId: string, propertyIds: string[]): Promise<Result> {
  const ws = await getWorkspace();
  if (ws.role !== "owner" || !UUID.test(userId) || !propertyIds.every((p) => UUID.test(p))) return OWNERS_ONLY;
  const { error } = await ws.supabase.rpc("set_uploader_access", { target_org: ws.orgId, target_user: userId, property_ids: propertyIds });
  if (error) {
    log.error("workspace.setUploaderAccess_failed");
    return TRY_AGAIN;
  }
  refresh();
  return { ok: true };
}

/** Removes an uploader from the organization: all property access and the membership. */
export async function removeUploader(userId: string): Promise<Result> {
  const ws = await getWorkspace();
  if (ws.role !== "owner" || !UUID.test(userId)) return OWNERS_ONLY;
  const { error } = await ws.supabase.rpc("remove_uploader", { target_org: ws.orgId, target_user: userId });
  if (error) {
    log.error("workspace.removeUploader_failed");
    return TRY_AGAIN;
  }
  refresh();
  return { ok: true };
}

/** Changes the signed-in person's own name (Supabase user metadata, as set at sign-up). */
export async function updateMyName(name: string): Promise<Result> {
  const ws = await getWorkspace();
  const value = name.trim();
  if (!value || value.length > 100) return { ok: false, message: "Enter your name (up to 100 characters)." };
  const { error } = await ws.supabase.auth.updateUser({ data: { full_name: value } });
  if (error) {
    log.error("workspace.updateMyName_failed");
    return TRY_AGAIN;
  }
  refresh();
  return { ok: true };
}

/** Finishing or skipping setup; remembered on the org, so it holds on any computer. */
export async function completeSetup(): Promise<Result> {
  const ws = await getWorkspace();
  const { error } = await ws.supabase.rpc("complete_setup", { target_org: ws.orgId });
  if (error) {
    log.error("workspace.completeSetup_failed");
    return TRY_AGAIN;
  }
  refresh();
  return { ok: true };
}

export async function renameOrg(name: string): Promise<Result> {
  const ws = await getWorkspace();
  if (ws.role !== "owner") return OWNERS_ONLY;
  const value = name.trim();
  if (!value || value.length > 120) return { ok: false, message: "Enter a name (up to 120 characters)." };
  const { error } = await ws.supabase.rpc("rename_org", { target_org: ws.orgId, new_name: value });
  if (error) {
    log.error("workspace.renameOrg_failed");
    return TRY_AGAIN;
  }
  refresh();
  return { ok: true };
}

/**
 * Saves the targets for one scope (all properties, or one property): replaces that scope's rows with the
 * targets that differ from the defaults. Owners only; row-level security re-checks.
 */
export async function saveThresholds(propertyId: string | null, targets: Record<string, string>): Promise<Result> {
  const ws = await getWorkspace();
  if (ws.role !== "owner") return OWNERS_ONLY;
  if (propertyId !== null && !UUID.test(propertyId)) return TRY_AGAIN;
  const rows = Object.entries(targets)
    .filter(([kpi]) => KPIS.some((k) => k.kpi === kpi))
    .map(([kpi, target]) => ({ kpi, target: target.trim() }));
  if (rows.some((r) => !r.target || r.target.length > 200)) return { ok: false, message: "Each target needs some text (up to 200 characters)." };
  const scope = ws.supabase.from("org_thresholds").delete().eq("org_id", ws.orgId);
  const { error: clearError } = await (propertyId ? scope.eq("property_id", propertyId) : scope.is("property_id", null));
  if (clearError) {
    log.error("workspace.saveThresholds_failed");
    return TRY_AGAIN;
  }
  if (rows.length) {
    const { error } = await ws.supabase.from("org_thresholds").insert(rows.map((r) => ({ org_id: ws.orgId, property_id: propertyId, ...r })));
    if (error) {
      log.error("workspace.saveThresholds_failed");
      return { ok: false, message: "Your targets weren't fully saved. Refresh to check them before trying again." };
    }
  }
  refresh();
  return { ok: true };
}

/** Confirms what was read from a report, with any accounts the reviewer changed ({ row: account }). */
export async function confirmReportRead(id: string, overrides: Record<string, string>, expectedAttempt: string | null): Promise<Result> {
  const ws = await getWorkspace();
  if (!UUID.test(id) || (expectedAttempt !== null && !UUID.test(expectedAttempt))) return TRY_AGAIN;
  const accounts = new Set(["none", ...CHART_OF_ACCOUNTS]);
  const entries = Object.entries(overrides ?? {});
  if (entries.length > 500 || !entries.every(([row, account]) => /^\d{1,6}$/.test(row) && accounts.has(account))) return TRY_AGAIN;
  const { error } = await ws.supabase.rpc("confirm_report_read", { read_id: id, account_overrides: Object.fromEntries(entries), expected_attempt: expectedAttempt });
  if (error) {
    log.error("workspace.confirmReportRead_failed");
    return TRY_AGAIN;
  }
  refresh();
  return { ok: true };
}

/** Reads a report again after a failed read. The upload must be one the user can see. */
export async function retryReportRead(uploadId: string, expectedAttempt: string | null): Promise<Result> {
  return requestReportRead(uploadId, expectedAttempt, "retry");
}

async function requestReportRead(uploadId: string, expectedAttempt: string | null, mode: "retry" | "reread"): Promise<Result> {
  const ws = await getWorkspace();
  if (!UUID.test(uploadId) || (expectedAttempt !== null && !UUID.test(expectedAttempt))) return TRY_AGAIN;
  const { data } = await databaseResult(ws.supabase.from("report_reads").select("id, status, attempt_id").eq("upload_id", uploadId).eq("org_id", ws.orgId).maybeSingle(), "rereadReport.lookup");
  if (!data || data.attempt_id !== expectedAttempt || !["read", "failed"].includes(data.status)) return TRY_AGAIN;
  const accepted = await readUpload(uploadId, { mode, expectedAttempt });
  refresh();
  return accepted ? { ok: true } : { ok: false, message: "Reading wasn't started. Refresh to check its status. Wait 30 seconds between retries; failed reports cannot be retried after three attempts. Check the file or contact support." };
}

/** Deletes a report: its stored file, its record and what was read from it. Owners only. */
export async function deleteReport(uploadId: string): Promise<Result> {
  const ws = await getWorkspace();
  if (ws.role !== "owner") return OWNERS_ONLY;
  if (!UUID.test(uploadId)) return TRY_AGAIN;
  // Read as the user first: row-level security confirms the report is in their org.
  const { data: upload } = await databaseResult(ws.supabase.from("uploads").select("id, storage_path").eq("id", uploadId).eq("org_id", ws.orgId).maybeSingle(), "deleteReport.lookup");
  if (!upload) return TRY_AGAIN;
  const admin = createAdminClient();
  if (!admin) return TRY_AGAIN;
  const { error } = await admin.from("uploads").delete().eq("id", uploadId).eq("org_id", ws.orgId).select("id").single();
  if (error) {
    log.error("workspace.deleteReport_failed");
    return TRY_AGAIN;
  }
  const cleanup = await admin.storage.from("reports").remove([upload.storage_path as string]).catch(() => ({ error: true }));
  if (cleanup.error) log.error("workspace.deleteReport_storage_failed", { upload: uploadId });
  log.info("report.deleted", { upload: uploadId, org: ws.orgId, by: ws.userId });
  refresh();
  return { ok: true };
}

/** Reads a report again from scratch (after a fix to the reader, or a wrong read). */
export async function rereadReport(uploadId: string, expectedAttempt: string | null): Promise<Result> {
  return requestReportRead(uploadId, expectedAttempt, "reread");
}
