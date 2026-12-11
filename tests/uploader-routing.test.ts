import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The proxy keeps uploaders out of /app, owners out of /upload, and moves invite tokens into a cookie. */

const session = vi.hoisted(() => ({ roles: [] as string[], method: "password", error: false }));
vi.mock("@/lib/logger", () => ({ log: { error: vi.fn() } }));

vi.mock("@/lib/supabase/env", () => ({ AUTH_ENABLED: true, SUPABASE_URL: "https://supabase.test", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" }));
vi.mock("@/lib/supabase/proxy", () => ({
  updateSession: vi.fn(async (request: NextRequest) => ({
    response: NextResponse.next({ request }),
    claims: { sub: "user-1", amr: [{ method: session.method }] },
    supabase: {
      from: () => ({ select: () => ({ eq: async () => ({ data: session.roles.map((role) => ({ role, org_id: "org-1" })), error: session.error ? { message: "database unavailable" } : null }) }) }),
    },
  })),
}));

const { proxy } = await import("@/proxy");
const { updateSession } = await import("@/lib/supabase/proxy");

const go = async (path: string) => {
  const res = await proxy(new NextRequest(new URL(path, "http://localhost:3000")));
  const to = res.headers.get("location");
  return to ? new URL(to).pathname : null;
};

beforeEach(() => {
  session.roles = [];
  session.method = "password";
  session.error = false;
});

describe("routing by role", () => {
  it("returns 503 rather than logging the user out when session verification fails", async () => {
    vi.mocked(updateSession).mockRejectedValueOnce(new Error("auth service down"));
    const res = await proxy(new NextRequest("http://localhost:3000/app"));
    expect(res.status).toBe(503);
    expect(res.headers.get("location")).toBeNull();
  });

  it("returns 503 rather than redirecting on a membership outage", async () => {
    session.error = true;
    const res = await proxy(new NextRequest("http://localhost:3000/app"));
    expect(res.status).toBe(503);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toContain("couldn't verify your access");
  });
  it("sends uploaders from every /app page to /upload", async () => {
    session.roles = ["uploader"];
    for (const path of ["/app", "/app/properties", "/app/managers", "/app/setup", "/app/settings"]) expect(await go(path)).toBe("/upload");
    expect(await go("/upload")).toBeNull();
  });

  it("lets owners into /app and sends them away from /upload", async () => {
    session.roles = ["owner"];
    expect(await go("/app/properties")).toBeNull();
    expect(await go("/app")).toBeNull();
    expect(await go("/upload")).toBe("/app");
  });

  it("gives an uploader nothing through a Google or Microsoft session", async () => {
    session.roles = ["uploader"];
    session.method = "oauth";
    expect(await go("/app")).toBe("/upload");
    expect(await go("/upload")).toBeNull(); // the page itself then shows "No workspace yet": access is "none"
  });
});

describe("invite links", () => {
  it("move the token into an HTTP-only cookie scoped to /invite and continue at a clean URL", async () => {
    const token = "a".repeat(64);
    const res = await proxy(new NextRequest(new URL(`/invite?token=${token}`, "http://localhost:3000")));
    expect(new URL(res.headers.get("location")!).search).toBe("");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`reiq_invite=${token}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Path=\/invite/i);
  });

  it("ignore malformed tokens", async () => {
    const res = await proxy(new NextRequest(new URL("/invite?token=<script>", "http://localhost:3000")));
    expect(res.headers.get("set-cookie") ?? "").not.toContain("reiq_invite");
  });
});
