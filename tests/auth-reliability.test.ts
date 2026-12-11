import { AuthApiError, AuthInvalidJwtError, AuthSessionMissingError, type SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseFixture, failure, reply } from "./database-fixture";
import { DataUnavailable } from "@/lib/supabase/result";
import { verifiedClaims } from "@/lib/auth/access-rules";
import { getViewer, AccessDenied } from "@/lib/auth/access";
import { getWorkspace, getUploader } from "@/lib/workspace/context";
import { getAccount } from "@/lib/workspace/account";
import { signIn, verifyCode, updatePassword, signOut, requestPasswordReset } from "@/lib/auth/actions";
import { acceptInvite } from "@/lib/auth/invites";

const state = vi.hoisted(() => ({ client: null as SupabaseClient | null, log: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/lib/supabase/env", () => ({ AUTH_ENABLED: true }));
vi.mock("@/lib/logger", () => ({ log: { error: state.log } }));
vi.mock("@sentry/nextjs", () => ({ setUser: vi.fn(), setTag: vi.fn() }));
vi.mock("@/lib/auth/rate-limit", () => ({ checkLimit: async () => "ok" }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(() => { throw new Error("redirect"); }) }));

beforeEach(() => vi.clearAllMocks());
function client(...responses: Response[]) {
  const db = databaseFixture(...responses);
  state.client = db.client;
  vi.spyOn(db.client.auth, "getClaims").mockResolvedValue({ data: { claims: { sub: "user" } }, error: null } as never);
  return db.client;
}

describe("authentication and workspace lookup reliability", () => {
  it.each([new AuthSessionMissingError(), new AuthInvalidJwtError("invalid"), new AuthApiError("expired", 400, "refresh_token_not_found")])("keeps invalid/missing sessions distinct from outages", async (error) => {
    const db = client();
    vi.mocked(db.auth.getClaims).mockResolvedValue({ data: null, error });
    await expect(verifiedClaims(db)).resolves.toBeNull();
    await expect(getViewer()).resolves.toEqual({ kind: "anonymous" });
  });

  it("rejects auth service failure instead of returning anonymous", async () => {
    const db = client();
    vi.mocked(db.auth.getClaims).mockResolvedValue({ data: null, error: new AuthApiError("sensitive provider detail", 503, "unexpected_failure") });
    await expect(getViewer()).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("rejects a thrown auth transport error", async () => {
    const db = client();
    vi.mocked(db.auth.getClaims).mockRejectedValue(new Error("transport"));
    await expect(getViewer()).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("rejects failed membership reads instead of removing permissions", async () => {
    client(failure());
    await expect(getViewer()).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("retains genuinely missing membership as no access", async () => {
    client(reply([]));
    await expect(getViewer()).resolves.toMatchObject({ kind: "user", access: "none" });
  });

  it("does not turn a failed workspace query into AccessDenied", async () => {
    client(reply([{ org_id: "org", role: "owner" }]), failure());
    await expect(getWorkspace()).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("does not turn a failed uploader query into AccessDenied", async () => {
    client(reply([{ org_id: "org", role: "uploader" }]), failure());
    await expect(getUploader()).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("still denies a successful workspace query with no membership", async () => {
    client(reply([{ org_id: "org", role: "owner" }]), reply([]));
    await expect(getWorkspace()).rejects.toBeInstanceOf(AccessDenied);
  });

  it("does not reinterpret account-load failure as signed out", async () => {
    client(reply([{ org_id: "org", role: "owner" }]), reply([{ org_id: "org", role: "owner", orgs: { name: "Org", setup_completed_at: null } }]), failure());
    await expect(getAccount()).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("keeps a known invalid invite distinct from a database permission/configuration failure", async () => {
    client(reply([]), reply({ code: "42501", message: "invite_invalid" }, 403));
    await expect(acceptInvite("a".repeat(64))).resolves.toEqual({ ok: false });
    client(reply([]), reply({ code: "42501", message: "permission denied for schema" }, 403));
    await expect(acceptInvite("a".repeat(64))).rejects.toBeInstanceOf(DataUnavailable);
  });
});

describe("auth action errors", () => {
  const form = () => {
    const fd = new FormData();
    fd.set("email", "person@example.test"); fd.set("password", "password123"); fd.set("code", "123456");
    return fd;
  };
  const outage = new AuthApiError("secret", 503, "unexpected_failure");

  it("distinguishes invalid credentials from an auth outage", async () => {
    const db = client();
    const call = vi.spyOn(db.auth, "signInWithPassword");
    call.mockResolvedValue({ data: { user: null, session: null }, error: new AuthApiError("invalid", 400, "invalid_credentials") });
    expect(await signIn({ status: "idle" }, form())).toMatchObject({ message: "That email and password don't match an account." });
    call.mockResolvedValue({ data: { user: null, session: null }, error: outage });
    expect(await signIn({ status: "idle" }, form())).toMatchObject({ message: "Something went wrong on our side. Try again shortly." });
  });

  it("does not call a verification outage an expired code", async () => {
    const db = client();
    vi.spyOn(db.auth, "verifyOtp").mockResolvedValue({ data: { user: null, session: null }, error: outage });
    expect(await verifyCode({ status: "idle" }, form())).toMatchObject({ message: "Something went wrong on our side. Try again shortly." });
  });

  it("does not call a password-update outage an expired session", async () => {
    const db = client();
    vi.spyOn(db.auth, "updateUser").mockResolvedValue({ data: { user: null }, error: outage });
    expect(await updatePassword({ status: "idle" }, form())).toMatchObject({ message: "Something went wrong on our side. Try again shortly." });
  });

  it("does not redirect as successfully signed out when revocation fails", async () => {
    const db = client();
    vi.spyOn(db.auth, "signOut").mockResolvedValue({ error: outage });
    await expect(signOut()).rejects.toBeInstanceOf(DataUnavailable);
  });

  it("logs password-reset failure while preserving the anti-enumeration response", async () => {
    const db = client();
    vi.spyOn(db.auth, "resetPasswordForEmail").mockResolvedValue({ data: null, error: outage });
    expect(await requestPasswordReset({ status: "idle" }, form())).toMatchObject({ status: "sent" });
    expect(state.log).toHaveBeenCalledWith("auth.password_reset_failed");
  });
});
