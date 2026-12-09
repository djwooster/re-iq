import type { Metadata } from "next";
import { Suspense } from "react";
import { SetupFrame } from "@/components/app/setup";
import { SETUP_STEPS, type SetupStep } from "@/lib/workspace/setup-steps";
import { ToastProvider } from "@/components/ui/toast";
import { Review } from "@/components/app/review";
import { SetupProperties } from "@/components/app/setup-properties";
import { closePeriod } from "@/lib/workspace/format";
import { loadReview } from "@/lib/reading/review";
import { getUploadsForPeriod, listProperties } from "@/lib/workspace/queries";
import { requestWorkspace } from "@/lib/workspace/request";

export const metadata: Metadata = { title: "Set up your workspace" };

type Props = { searchParams: Promise<{ step?: string }> };

export default function SetupPage({ searchParams }: Props) {
  return (
    <Suspense>
      <Setup searchParams={searchParams} />
    </Suspense>
  );
}

/** First-run setup: upload reports, review what was read, then the dashboard. Every step works on real records. */
async function Setup({ searchParams }: Props) {
  const params = await searchParams;
  const step: SetupStep = SETUP_STEPS.some((s) => s.id === params.step) ? (params.step as SetupStep) : "properties";
  const ws = await requestWorkspace();
  const properties = await listProperties(ws);
  const active = properties.filter((p) => !p.archived_at);

  let body: React.ReactNode;
  let progress = 0;
  if (step === "properties") {
    const period = closePeriod();
    body = <SetupProperties properties={active} uploads={await getUploadsForPeriod(ws, period)} period={period} />;
  } else {
    // Reports the reader couldn't place (type "other") have nothing to review.
    const reads = (await loadReview(ws)).filter((r) => !(r.status === "read" && r.report_type === "other"));
    progress = reads.length ? reads.filter((r) => r.status === "confirmed").length / reads.length : 0;
    body = <Review properties={properties} reads={reads} />;
  }

  return (
    <ToastProvider>
      <SetupFrame step={step} canContinue={active.length > 0} bare={step !== "review"} progress={progress}>
        {body}
      </SetupFrame>
    </ToastProvider>
  );
}

