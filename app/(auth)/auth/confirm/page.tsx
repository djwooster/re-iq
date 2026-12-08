import type { Metadata } from "next";
import { Suspense } from "react";
import { ConfirmForm } from "@/components/shell/confirm-form";

export const metadata: Metadata = { title: "Confirm your email" };

/** Where links in auth emails land: a button, so mail scanners that open links can't use them up. */
export default function ConfirmPage() {
  return (
    <Suspense>
      <ConfirmForm />
    </Suspense>
  );
}
