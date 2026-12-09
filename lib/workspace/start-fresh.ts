"use server";

import { redirect } from "next/navigation";
import { log } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { getWorkspace } from "./context";

/**
 * TESTING ONLY: remove before real customers. Empties the workspace so setup can be run again from
 * the start: every stored report file, upload, read, property, management company and manager
 * property access, and setup is marked unfinished. The org, its people, invites and settings stay.
 * Owners only; runs with the service role after getWorkspace has checked who's asking.
 */
export async function startFresh(confirmation: string): Promise<{ ok: false; message: string }> {
  if (confirmation.trim() !== "DELETE") return { ok: false, message: "Type DELETE to confirm." };
  const ws = await getWorkspace();
  if (ws.role !== "owner") return { ok: false, message: "Only owners can do this." };
  const admin = createAdminClient();
  const failed = { ok: false, message: "That didn't work. Try again shortly." } as const;
  if (!admin) return failed;

  const { data: files, error: listError } = await admin.from("uploads").select("storage_path").eq("org_id", ws.orgId);
  if (listError) return failed;
  const paths = (files ?? []).map((f) => f.storage_path as string);
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await admin.storage.from("reports").remove(paths.slice(i, i + 100));
    if (error) return failed;
  }
  // Properties take their uploads, reads and manager access with them (on delete cascade).
  const steps = [
    () => admin.from("uploads").delete().eq("org_id", ws.orgId),
    () => admin.from("properties").delete().eq("org_id", ws.orgId),
    () => admin.from("management_companies").delete().eq("org_id", ws.orgId),
    () => admin.from("orgs").update({ setup_completed_at: null }).eq("id", ws.orgId),
  ];
  for (const step of steps) {
    const { error } = await step();
    if (error) {
      log.error("workspace.start_fresh_failed");
      return failed;
    }
  }
  log.info("workspace.start_fresh", { org: ws.orgId, by: ws.userId, files: paths.length });
  redirect("/app/setup");
}
