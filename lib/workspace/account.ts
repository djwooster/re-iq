import "server-only";
import { AccessDenied } from "@/lib/auth/access";
import { getWorkspace } from "./context";
import type { Person } from "./queries";
import { databaseResult, dataUnavailable } from "@/lib/supabase/result";

/** The signed-in person, their org and its owners and members, for the shell and settings. */

export interface Account {
  name: string;
  email: string;
  role: "owner" | "member";
  orgName: string;
  team: { userId: string; name: string | null; email: string; role: "owner" | "member" }[];
}

/** Null for signed-out visitors. */
export async function getAccount(): Promise<Account | null> {
  let ws;
  try {
    ws = await getWorkspace();
  } catch (e) {
    if (e instanceof AccessDenied) return null;
    throw e;
  }
  const people = await databaseResult(ws.supabase.rpc("org_people", { target_org: ws.orgId }), "account.people");
  // A failed lookup is an error, not "signed out": null sends the layout to /login, and the proxy sends a signed-in person straight back.
  const team = ((people.data ?? []) as Person[])
    .filter((p): p is Person & { role: "owner" | "member" } => p.role === "owner" || p.role === "member")
    .map((p) => ({ userId: p.user_id, name: p.full_name, email: p.email, role: p.role }));
  // Name and email come from the team list, read live, not from the session token, which keeps an old name until it refreshes.
  const me = team.find((p) => p.userId === ws.userId);
  if (!me) dataUnavailable("account.person_missing");
  return {
    name: me?.name ?? "",
    email: me?.email ?? "",
    role: ws.role,
    orgName: ws.orgName,
    team,
  };
}
