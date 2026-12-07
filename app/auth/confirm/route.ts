import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/auth/redirect";
import { createClient } from "@/lib/supabase/server";

/**
 * Links in auth emails land here: confirm sign-up (type=email) and password reset (type=recovery).
 * Verifying the token hash signs the user in; the token never reaches the page we redirect to.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const tokenHash = params.get("token_hash");
  const type = params.get("type") as EmailOtpType | null;
  if (tokenHash && type) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) {
      // The email links are built from the Site URL, so a sign-up link carries no `next`:
      // invited sign-ups (marked in their metadata) go on to accept the invite.
      const invited = data.user?.user_metadata?.signup_via === "invite";
      const next = safeNext(params.get("next") ?? (type === "email" && invited ? "/invite" : null));
      return NextResponse.redirect(new URL(next, request.url));
    }
  }
  return NextResponse.redirect(new URL(`/login?error=${type === "recovery" ? "reset-link" : "confirm-link"}`, request.url));
}
