import { NextResponse, type NextRequest } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { fetchRoles, resolveAccess } from "@/lib/auth/access-rules";
import { safeNext } from "@/lib/auth/redirect";
import { createClient } from "@/lib/supabase/server";
import { databaseResult } from "@/lib/supabase/result";
import { log } from "@/lib/logger";

/**
 * Google and Microsoft send people back here with a one-time code, exchanged for a session.
 * Uploaders sign in with email and password only, so a provider session that would only grant
 * uploader access (or nothing) is signed straight back out.
 */
export async function GET(request: NextRequest) {
  // Read request-bound values outside the catch so Next's prerender control flow can propagate.
  const params = request.nextUrl.searchParams;
  try {
    return await callback(request, params);
  } catch (error) {
    unstable_rethrow(error);
    log.error("auth.callback_unavailable");
    return new NextResponse("Sign-in is temporarily unavailable. Please try again shortly.", {
      status: 503, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}

async function callback(request: NextRequest, params: URLSearchParams) {
  const code = params.get("code");
  if (code) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error && (!error.status || error.status >= 500 || error.code === "unexpected_failure")) {
      throw new Error("Sign-in unavailable");
    }
    if (!error && data.user) {
      const roles = await fetchRoles(supabase, data.user.id);
      if (resolveAccess(roles, true) !== "dashboard") {
        await databaseResult(supabase.auth.signOut(), "auth.callback_sign_out");
        return NextResponse.redirect(new URL("/login?error=use-password", request.url));
      }
      return NextResponse.redirect(new URL(safeNext(params.get("next")), request.url));
    }
  }
  return NextResponse.redirect(new URL("/login?error=provider", request.url));
}
