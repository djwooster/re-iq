import "server-only";
import { databaseResult, dataUnavailable } from "@/lib/supabase/result";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cache } from "react";
import { AccessDenied, getViewer } from "@/lib/auth/access";
import { createClient } from "@/lib/supabase/server";

/**
 * The signed-in user's organization, for real-data screens. Every query runs as the user, so
 * row-level security applies on top of these checks.
 */

export interface Workspace {
  supabase: SupabaseClient;
  userId: string;
  orgId: string;
  orgName: string;
  role: "owner" | "member";
  /** When setup was finished or skipped; null sends the first visit to /app/setup. */
  setupCompletedAt: string | null;
}

/** An owner or member, in their own org (owner first if they belong to several). Once per request, like getViewer. */
export const getWorkspace = cache(async (): Promise<Workspace> => {
  const viewer = await getViewer();
  if (viewer.kind !== "user" || viewer.access !== "dashboard") throw new AccessDenied();
  const supabase = await createClient();
  const { data } = await databaseResult(supabase.from("org_members").select("org_id, role, orgs(name, setup_completed_at)").eq("user_id", viewer.userId).in("role", ["owner", "member"]), "getWorkspace");
  const rows = (data ?? []) as unknown as { org_id: string; role: "owner" | "member"; orgs: { name: string; setup_completed_at: string | null } | null }[];
  const row = rows.find((r) => r.role === "owner") ?? rows[0];
  if (!row) throw new AccessDenied();
  if (!row.orgs) dataUnavailable("workspace.organization_missing");
  return { supabase, userId: viewer.userId, orgId: row.org_id, orgName: row.orgs?.name ?? "", role: row.role, setupCompletedAt: row.orgs?.setup_completed_at ?? null };
});

export interface UploaderContext {
  supabase: SupabaseClient;
  userId: string;
  /** The owner they're working for now. */
  orgId: string;
  /** Every owner they upload for, by name. */
  orgs: { id: string; name: string }[];
}

/** An uploader, working for one of the owners they upload for: `orgId` if it's one of theirs, else the first by name. */
export async function getUploader(orgId?: string): Promise<UploaderContext> {
  const viewer = await getViewer();
  if (viewer.kind !== "user" || viewer.access !== "uploader") throw new AccessDenied();
  const supabase = await createClient();
  const { data } = await databaseResult(supabase.from("org_members").select("org_id, orgs(name)").eq("user_id", viewer.userId).eq("role", "uploader"), "getUploader");
  const orgs = ((data ?? []) as unknown as { org_id: string; orgs: { name: string } | null }[]).map((r) => {
    if (!r.orgs) dataUnavailable("uploader.organization_missing");
    return { id: r.org_id, name: r.orgs.name };
  }).sort((a, b) => a.name.localeCompare(b.name));
  if (!orgs.length) throw new AccessDenied();
  return { supabase, userId: viewer.userId, orgId: orgs.find((o) => o.id === orgId)?.id ?? orgs[0].id, orgs };
}

/** Whoever may upload: an owner or member, or an uploader. Which org an upload belongs to comes from its property; the database re-checks access per property. */
export async function getUploadContext(): Promise<{ supabase: SupabaseClient; userId: string }> {
  const viewer = await getViewer();
  if (viewer.kind === "user" && viewer.access === "dashboard") {
    const { supabase, userId } = await getWorkspace();
    return { supabase, userId };
  }
  const { supabase, userId } = await getUploader();
  return { supabase, userId };
}
