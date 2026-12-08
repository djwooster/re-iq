"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AUTH_ENABLED } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";
import { HOME } from "./access-rules";
import { checkLimit } from "./rate-limit";
import { safeNext } from "./redirect";

export type AuthState = { status: "idle" } | { status: "error"; message: string } | { status: "sent"; email: string };

export type Provider = "google" | "azure";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;
const TRY_AGAIN = "Something went wrong on our side. Try again shortly.";
const str = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

/** The site's own origin, for links in auth emails and OAuth returns. Supabase only accepts allow-listed URLs. */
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
    // The password was right; the old link may have expired or been used by a mail scanner. Send a fresh one.
    const { error: resendError } = await supabase.auth.resend({ type: "signup", email, options: { emailRedirectTo: await origin() } });
    return {
      status: "error",
      message: resendError ? "Confirm your email first. We sent a link a moment ago: check your inbox and junk folder." : `Confirm your email first. We just sent a new link to ${email}: check your inbox and junk folder.`,
    };
  }
  if (error) return { status: "error", message: "That email and password don't match an account." };
  redirect(next);
}

/**
 * The button on /auth/confirm. Links in auth emails open that page rather than using their token,
 * because mail scanners (Outlook's Safe Links especially) open every link and would use it up.
 * Verifying the token hash signs the user in; the token never reaches the page we redirect to.
 */
export async function confirmEmail(_prev: AuthState, fd: FormData): Promise<AuthState> {
  if (!AUTH_ENABLED) return NOT_CONFIGURED;
  const tokenHash = str(fd, "token_hash");
  const type = str(fd, "type");
  const recovery = type === "recovery";
  const expired = { status: "error", message: recovery ? "This reset link has expired or was already used. Request a new one." : "This link has expired or was already used. Sign in, and if your email isn't confirmed yet we'll send a new link." } as const;
  if (!tokenHash || (type !== "email" && !recovery)) return expired;

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) {
    // A link clicked twice in a browser that's already signed in: let them in rather than showing an error.
    if (!recovery && (await supabase.auth.getUser()).data.user) redirect(HOME.dashboard);
    return expired;
  }
  // Sign-up links carry no `next`: invited sign-ups (marked in their metadata) go on to accept the invite.
  const invited = data.user?.user_metadata?.signup_via === "invite";
  redirect(safeNext(str(fd, "next") || (recovery ? "/reset-password" : invited ? "/invite" : null)));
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
    options: { data: invited ? { full_name: name, signup_via: "invite" } : { full_name: name, company }, emailRedirectTo: await origin() },
  });
  if (error) {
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
  if (error || !data.url) return { status: "error", message: "That sign-in option isn't available right now." };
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
    await supabase.auth.resetPasswordForEmail(email, { redirectTo: await origin() });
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
    return { status: "error", message: error.code === "same_password" ? "Choose a password you haven't used here before." : "That reset link has expired. Request a new one." };
  }
  redirect(HOME.dashboard);
}

export async function signOut(): Promise<void> {
  if (AUTH_ENABLED) await (await createClient()).auth.signOut();
  redirect("/login");
}
