import { isAuthSessionMissingError, AuthInvalidJwtError, type SupabaseClient } from "@supabase/supabase-js";
import { databaseResult, dataUnavailable } from "@/lib/supabase/result";

/** Only invalid/missing credentials mean signed out; service failures must stop routing. */
export async function verifiedClaims(supabase: SupabaseClient) {
  const result = await supabase.auth.getClaims().catch(() => dataUnavailable("auth.claims"));
  const { error } = result;
  if (error) {
    if (isAuthSessionMissingError(error) || error instanceof AuthInvalidJwtError ||
      ["bad_jwt", "session_not_found", "session_expired", "refresh_token_not_found", "refresh_token_already_used", "user_not_found"].includes(error.code ?? "")) return null;
    dataUnavailable("auth.claims");
  }
  return result.data?.claims ?? null;
}

export type Role = "owner" | "member" | "uploader";

/** What a signed-in user may open: the dashboards, the uploader page, or nothing yet. */
export type Access = "dashboard" | "uploader" | "none";

/** Signed in through Google or Microsoft (the JWT's amr claim records how the session started). */
export function viaOAuth(claims: { amr?: unknown } | null | undefined): boolean {
  return Array.isArray(claims?.amr) && claims.amr.some((m) => (m as { method?: string })?.method === "oauth");
}

/**
 * Owners and members get the dashboards. Uploaders get the uploader page, but only with an
 * email-and-password session: an uploader membership grants nothing through Google or Microsoft.
 */
export function resolveAccess(roles: Role[], oauth: boolean): Access {
  if (roles.some((r) => r === "owner" || r === "member")) return "dashboard";
  if (!oauth && roles.includes("uploader")) return "uploader";
  return "none";
}

/** The signed-in user's memberships. RLS returns only their own rows. */
export async function fetchMemberships(supabase: SupabaseClient, userId: string): Promise<{ orgId: string; role: Role }[]> {
  const { data } = await databaseResult(supabase.from("org_members").select("org_id, role").eq("user_id", userId), "fetchMemberships");
  return (data ?? []).map((r) => ({ orgId: r.org_id as string, role: r.role as Role }));
}

export async function fetchRoles(supabase: SupabaseClient, userId: string): Promise<Role[]> {
  return (await fetchMemberships(supabase, userId)).map((m) => m.role);
}

/** Holds an invite token between opening the link and accepting (HTTP-only, /invite only, 7 days). */
export const INVITE_COOKIE = "reiq_invite";

export const HOME: Record<Access, string> = { dashboard: "/app", uploader: "/upload", none: "/upload" };
