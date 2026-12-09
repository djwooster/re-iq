"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/controls";
import { cn } from "@/lib/cn";
import { resendCode, verifyCode, type AuthState, type CodeKind } from "@/lib/auth/actions";

const IDLE: AuthState = { status: "idle" };
const RESEND_WAIT = 60;

/**
 * After sign-up (or signing in before confirming) and after "forgot password": the person types the
 * 6-digit code we emailed. A full code submits on its own, so pasting it is enough.
 */
export function CodeForm({ email, kind, next, invite, card }: { email: string; kind: CodeKind; next: string; invite?: boolean; card: string }) {
  const [state, action, pending] = useActionState(verifyCode, IDLE);
  const [code, setCode] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const error = state.status === "error" ? state.message : null;
  const back = invite ? "/invite?mode=login" : "/login";

  const onChange = (value: string) => {
    const digits = value.replace(/\D/g, "").slice(0, 6);
    setCode(digits);
    if (digits.length === 6 && !pending) queueMicrotask(() => form.current?.requestSubmit());
  };

  return (
    <div>
      <div className="text-center">
        <h1 className="text-[20px] font-semibold tracking-[-0.01em] text-fg">Check your email</h1>
        <p className="mx-auto mt-1.5 max-w-[340px] text-[13px] leading-[1.5] text-fg-3">
          {kind === "recovery" ? (
            <>
              If <span className="font-medium text-fg-2">{email}</span> has an account, we sent it a 6-digit code.
            </>
          ) : (
            <>
              We sent a 6-digit code to <span className="font-medium text-fg-2">{email}</span>.
            </>
          )}
        </p>
      </div>

      <div className={cn(card, "mt-6")}>
        <form ref={form} action={action} className="flex flex-col gap-3">
          <input type="hidden" name="email" value={email} />
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="next" value={next} />
          <Field label="Code">
            {(id) => (
              <Input
                id={id}
                name="code"
                value={code}
                onChange={(e) => onChange(e.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                placeholder="000000"
                autoFocus
                required
                className="h-11 text-center font-mono text-[20px] tracking-[0.4em] tabular-nums"
              />
            )}
          </Field>
          {error && (
            <p role="alert" className="text-xs text-unfavorable">
              {error}
            </p>
          )}
          <Button type="submit" variant="primary" loading={pending} disabled={code.length !== 6} className="mt-2 w-full">
            {kind === "recovery" ? "Continue" : "Confirm email"}
          </Button>
        </form>

        <p className="mt-5 text-[12px] leading-[1.6] text-fg-3">
          The code expires in 10 minutes. Not there? Check your junk folder, or <Resend email={email} kind={kind} />.
          {kind === "signup" && (
            <>
              {" "}
              If you already have an account with this email, no code is sent:{" "}
              <Link href={back} className="font-medium text-brand hover:underline">
                sign in
              </Link>{" "}
              or{" "}
              <Link href="/forgot-password" className="font-medium text-brand hover:underline">
                reset your password
              </Link>
              .
            </>
          )}
        </p>

        <p className="mt-6 text-center text-xs text-fg-3">
          <Link href={back} className="font-medium text-fg-2 hover:text-fg">
            Back to sign in
          </Link>
        </p>
      </div>
    </div>
  );
}

/** "send a new one", disabled for a minute after each email (Supabase sends at most one a minute). */
function Resend({ email, kind }: { email: string; kind: CodeKind }) {
  const [wait, setWait] = useState(RESEND_WAIT);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const send = () =>
    start(async () => {
      setNote(null);
      const res = await resendCode(email, kind).catch(() => ({ ok: false }));
      setNote(res.ok ? "New code sent." : "We couldn't send a new code just now.");
      setWait(RESEND_WAIT);
    });

  if (pending) return <span>sending…</span>;
  if (wait > 0)
    return (
      <span>
        send a new one in {wait}s{note && <span className="text-fg-2"> ({note})</span>}
      </span>
    );
  return (
    <>
      <button type="button" onClick={send} className="font-medium text-brand hover:underline">
        send a new one
      </button>
      {note && <span className="text-fg-2"> ({note})</span>}
    </>
  );
}
