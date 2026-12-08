"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { confirmEmail, type AuthState } from "@/lib/auth/actions";
import { CARD } from "./auth-form";

const IDLE: AuthState = { status: "idle" };

/** The token from the email link goes back to the server only when the person presses the button. */
export function ConfirmForm() {
  const params = useSearchParams();
  const [state, action, pending] = useActionState(confirmEmail, IDLE);
  const recovery = params.get("type") === "recovery";
  const error = state.status === "error" ? state.message : null;

  return (
    <div>
      <div className="text-center">
        <h1 className="text-[20px] font-semibold tracking-[-0.01em] text-fg">{recovery ? "Reset your password" : "Confirm your email"}</h1>
        <p className="mx-auto mt-1.5 max-w-[340px] text-[13px] leading-[1.5] text-fg-3">
          {recovery ? "Continue to choose a new password." : "One click and your account is ready."}
        </p>
      </div>
      <div className={cn(CARD, "mt-6")}>
        <form action={action} className="flex flex-col gap-3">
          <input type="hidden" name="token_hash" value={params.get("token_hash") ?? ""} />
          <input type="hidden" name="type" value={params.get("type") ?? ""} />
          <input type="hidden" name="next" value={params.get("next") ?? ""} />
          {error && (
            <p role="alert" className="text-xs text-unfavorable">
              {error}
            </p>
          )}
          <Button type="submit" variant="primary" loading={pending} className="w-full">
            {recovery ? "Continue" : "Confirm email"}
          </Button>
        </form>
        <p className="mt-6 text-center text-xs text-fg-3">
          <Link href={recovery && error ? "/forgot-password" : "/login"} className="font-medium text-fg-2 hover:text-fg">
            {recovery && error ? "Request a new link" : "Back to sign in"}
          </Link>
        </p>
      </div>
    </div>
  );
}
