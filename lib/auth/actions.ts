"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AUTH_ENABLED } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";
import { databaseResult } from "@/lib/supabase/result";
import { log } from "@/lib/logger";
import { HOME } from "./access-rules";
import { checkLimit } from "./rate-limit";
import { safeNext } from "./redirect";

export type AuthState = { status: "idle" } | { status: "error"; message: string } | { status: "sent"; email: string };

export type Provider = "google" | "azure";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;
const TRY_AGAIN = "Something went wrong on our side. Try again shortly.";
const str = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

/** The site's own origin, for OAuth returns. Supabase only accepts allow-listed URLs. */
async function origin() {
  const h = await headers();
  return h.get("origin") ?? `https://${h.get("host")}`;
}

/** Without Supabase configured, auth says so instead of failing quietly (a deploy missing its keys). */
const NOT_CONFIGURED = { status: "error", message: "Sign-in isn't available right now. Try again shortly." } as const;

export async function signIn(_prev: AuthState, fd: FormData): Promise<AuthState> {
  const next = safeNext(str(fd, "next"));
  if (!AUTH_ENABLED) return NOT_CONFIGURED;
  const email = str(fd, "email").toLowerCase();
  // Fails open when the limiter is down, so sign-in keeps working.
  if ((await checkLimit("signIn", email)) !== "ok") return { status: "error", message: "That email and password don't match an account." };
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password: String(fd.get("password") ?? "") });
  if (error?.code === "email_not_confirmed") {
    // The password was right but the email was never confirmed: send a fresh code and ask for it.
    const { error: resendError } = await supabase.auth.resend({ type: "signup", email });
    if (resendError) {
      log.error("auth.resend_failed");
      return { status: "error", message: "Confirm your email first. We couldn't send a new code just now. Try again shortly." };
    }
    return { status: "sent", email };
  }
  if (error?.code === "invalid_credentials") return { status: "error", message: "That email and password don't match an account." };
  if (error) {
    log.error("auth.sign_in_failed");
    return { status: "error", message: TRY_AGAIN };
  }
  redirect(next);
}

export type CodeKind = "signup" | "recovery";

/**
 * The 6-digit code from a sign-up or password reset email. Codes replace links because mail scanners
 * (Outlook's Safe Links especially) open every link and would use it up. Attempts are rate-limited
 * per email and IP on top of Supabase's own limit, and fail closed: a code is only 6 digits.
 */
export async function verifyCode(_prev: AuthState, fd: FormData): Promise<AuthState> {
  if (!AUTH_ENABLED) return NOT_CONFIGURED;
  const email = str(fd, "email").toLowerCase();
  const kind: CodeKind = str(fd, "kind") === "recovery" ? "recovery" : "signup";
  const token = str(fd, "code").replace(/\D/g, "");
  if (!EMAIL.test(email)) return { status: "error", message: "Start again from the sign-in page." };
  if (token.length !== 6) return { status: "error", message: "Enter the 6-digit code from the email." };
  const limit = await checkLimit("verifyCode", email);
  if (limit === "unavailable") return { status: "error", message: TRY_AGAIN };
  if (limit === "limited") return { status: "error", message: "Too many tries. Wait a few minutes, then request a new code." };

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({ email, token, type: kind });
  if (error?.code === "otp_expired") return { status: "error", message: "That code is wrong or has expired. Check it, or request a new one." };
  if (error) {
    log.error("auth.verify_failed");
    return { status: "error", message: TRY_AGAIN };
  }
  if (kind === "recovery") redirect("/reset-password");
  // Invited sign-ups (marked in their metadata) go on to accept the invite.
  const invited = data.user?.user_metadata?.signup_via === "invite";
  redirect(invited ? "/invite" : safeNext(str(fd, "next")));
}

/** Sends a new code. Supabase allows one email a minute per address; the form waits that long too. */
export async function resendCode(email: string, kind: CodeKind): Promise<{ ok: boolean }> {
  if (!AUTH_ENABLED) return { ok: false };
  email = email.trim().toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return { ok: false };
  if ((await checkLimit(kind === "recovery" ? "passwordReset" : "signUp", email)) !== "ok") return { ok: false };
  const supabase = await createClient();
  const { error } = kind === "recovery" ? await supabase.auth.resetPasswordForEmail(email) : await supabase.auth.resend({ type: "signup", email });
  if (error) log.error("auth.resend_failed");
  return { ok: !error };
}

/**
 * Self sign-up creates a new org with this person as owner (the handle_new_user trigger).
 * From an invite link (invite=1), no org is created; acceptInvite adds them to the inviting org.
 */
export async function signUp(_prev: AuthState, fd: FormData): Promise<AuthState> {
  if (!AUTH_ENABLED) return NOT_CONFIGURED;
  const invited = str(fd, "invite") === "1";
  const name = str(fd, "name").slice(0, 120);
  const company = str(fd, "company").slice(0, 120);
  const email = str(fd, "email").toLowerCase();
  const password = String(fd.get("password") ?? "");
  if (!name || (!company && !invited)) return { status: "error", message: invited ? "Add your name." : "Add your name and company." };
  if (email.length > 254 || !EMAIL.test(email)) return { status: "error", message: "That doesn't look like an email address." };
  if (password.length < MIN_PASSWORD) return { status: "error", message: `Use at least ${MIN_PASSWORD} characters for your password.` };
  const limit = await checkLimit("signUp", email);
  if (limit === "unavailable") return { status: "error", message: TRY_AGAIN };
  if (limit === "limited") return { status: "error", message: "We couldn't create your account just now. Please try again." };

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    // Read by the handle_new_user trigger: company names the new org; signup_via=invite skips it.
    options: { data: invited ? { full_name: name, signup_via: "invite" } : { full_name: name, company } },
  });
  if (error) {
    if (error.code !== "weak_password") log.error("auth.sign_up_failed");
    return { status: "error", message: error.code === "weak_password" ? "Choose a stronger password." : "We couldn't create your account just now. Please try again." };
  }
  // With email confirmation off (local only), Supabase signs the user straight in.
  if (data.session) redirect(invited ? "/invite" : HOME.dashboard);
  return { status: "sent", email };
}

export async function signInWithProvider(provider: Provider, next: string): Promise<AuthState> {
  if (!AUTH_ENABLED) return NOT_CONFIGURED;
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: `${await origin()}/auth/callback?next=${encodeURIComponent(safeNext(next))}`,
      // Microsoft (Azure) doesn't return the email address without this scope.
      scopes: provider === "azure" ? "email" : undefined,
    },
  });
  if (error || !data.url) {
    log.error("auth.provider_failed");
    return { status: "error", message: "That sign-in option isn't available right now." };
  }
  redirect(data.url);
}

/** Reports success whether or not the email has an account (or is rate-limited), so the form reveals nothing. */
export async function requestPasswordReset(_prev: AuthState, fd: FormData): Promise<AuthState> {
  const email = str(fd, "email").toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return { status: "error", message: "That doesn't look like an email address." };
  if (!AUTH_ENABLED) return NOT_CONFIGURED;
  const limit = await checkLimit("passwordReset", email);
  if (limit === "unavailable") return { status: "error", message: TRY_AGAIN };
  if (limit === "ok") {
    const supabase = await createClient();
    // Keep the same public response for all addresses to avoid account enumeration.
    const result = await supabase.auth.resetPasswordForEmail(email).catch(() => ({ error: true }));
    if (result.error) log.error("auth.password_reset_failed");
  }
  return { status: "sent", email };
}

export async function updatePassword(_prev: AuthState, fd: FormData): Promise<AuthState> {
  const password = String(fd.get("password") ?? "");
  if (password.length < MIN_PASSWORD) return { status: "error", message: `Use at least ${MIN_PASSWORD} characters for your password.` };
  if (!AUTH_ENABLED) return NOT_CONFIGURED;
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    if (error.code === "same_password") return { status: "error", message: "Choose a password you haven't used here before." };
    if (["session_not_found", "session_expired", "bad_jwt", "user_not_found"].includes(error.code ?? "")) return { status: "error", message: "Your reset session has expired. Request a new code." };
    log.error("auth.password_update_failed");
    return { status: "error", message: TRY_AGAIN };
  }
  redirect(HOME.dashboard);
}

/** Signs out this browser only; Supabase's default would end the person's sessions everywhere, localhost and prod included. */
export async function signOut(): Promise<void> {
  if (AUTH_ENABLED) await databaseResult((await createClient()).auth.signOut({ scope: "local" }), "auth.sign_out");
  redirect("/login");
}
