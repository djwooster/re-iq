import { AuthApiError, type SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { GET } from "@/app/auth/callback/route";
import { databaseFixture, failure, reply } from "./database-fixture";

const state = vi.hoisted(() => ({ client: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/lib/logger", () => ({ log: { error: vi.fn() } }));
beforeEach(() => vi.clearAllMocks());
const request = () => new NextRequest("http://localhost:3000/auth/callback?code=one-use-code");

function client(response: Response) {
  const { client } = databaseFixture(response);
  state.client = client;
  vi.spyOn(client.auth, "exchangeCodeForSession").mockResolvedValue({ data: { user: { id: "user" } }, error: null } as never);
  vi.spyOn(client.auth, "signOut").mockResolvedValue({ error: null });
  return client;
}

it("does not discard a valid OAuth session because memberships could not be read", async () => {
  const db = client(failure());
  expect((await GET(request())).status).toBe(503);
  expect(db.auth.signOut).not.toHaveBeenCalled();
});

it("keeps successful owner OAuth routing unchanged", async () => {
  client(reply([{ org_id: "org", role: "owner" }]));
  const response = await GET(request());
  expect(new URL(response.headers.get("location")!).pathname).toBe("/app");
});

it("still signs out OAuth uploaders and asks them to use a password", async () => {
  const db = client(reply([{ org_id: "org", role: "uploader" }]));
  const response = await GET(request());
  expect(response.headers.get("location")).toContain("error=use-password");
  expect(db.auth.signOut).toHaveBeenCalled();
});

it("returns service unavailability when code exchange fails upstream", async () => {
  const db = client(reply([]));
  vi.mocked(db.auth.exchangeCodeForSession).mockResolvedValue({ data: { user: null, session: null }, error: new AuthApiError("private", 503, "unexpected_failure") });
  const response = await GET(request());
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("private");
});
