"use client";

import { Building2, ChevronDown, FileSpreadsheet, Loader2, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Modal } from "@/components/ui/overlay";
import { cn } from "@/lib/cn";
import { formatCurrency } from "@/lib/format";
import type { Check } from "@/lib/reading/read";
import { completeSetup, confirmReportRead, deleteReport, retryReportRead } from "@/lib/workspace/actions";
import { monthLabel } from "@/lib/workspace/format";
import { CHART_OF_ACCOUNTS } from "@/lib/workspace/kpis";
import type { Property, ReportRead } from "@/lib/workspace/queries";
import { Alert, Button, Empty } from "./ui";

/**
 * Setup's Review step: what RE-IQ read from each report, grouped by property. Reports are
 * accordions with one open at a time: confirming or skipping one opens the next, so a month of
 * reports takes little scrolling. Reports with nothing to check can be confirmed together. When
 * none are left, setup finishes and the dashboard opens. Skipped reports wait in Reports → Review.
 * Nothing counts toward the app's numbers until confirmed. While anything is still being read,
 * the page refreshes itself.
 */

export const TYPE_LABEL: Record<string, string> = { income_statement: "Monthly P&L", t12: "T-12", ar_aging: "AR aging", box_score: "Box score", other: "Other report" };

/** Refreshes the page every few seconds while something is still being read. */
export function useRefreshWhileReading(reads: Pick<ReportRead, "status">[]) {
  const router = useRouter();
  const reading = reads.some((r) => r.status === "reading");
  useEffect(() => {
    if (!reading) return;
    const t = window.setInterval(() => router.refresh(), 3000);
    return () => window.clearInterval(t);
  }, [reading, router]);
  return reading;
}

const operatingLines = (read: ReportRead) => (read.result?.lines ?? []).filter((l) => l.kind === "line" && l.section !== "other");
const failingChecks = (read: ReportRead) => (read.result?.checks ?? []).filter((c) => !c.ok);
/** Read, with no failed check and no account the reader was unsure of: nothing for a person to look at. */
const isClean = (read: ReportRead) => read.status === "read" && !failingChecks(read).length && !operatingLines(read).some((l) => l.confidence === "low");

export function Review({ properties, reads, empty = "No reports to read yet. Excel and CSV P&Ls, T-12s, AR agings and box scores are read as they arrive." }: { properties: Property[]; reads: ReportRead[]; empty?: string }) {
  const router = useRouter();
  const reading = useRefreshWhileReading(reads);
  const groups = properties.map((p) => ({ property: p, reads: reads.filter((r) => r.property_id === p.id) })).filter((g) => g.reads.length);
  const ordered = groups.flatMap((g) => g.reads);
  const [skipped, setSkipped] = useState<string[]>([]);
  /** Confirmed or deleted here, before the refreshed reads arrive. */
  const [handled, setHandled] = useState<string[]>([]);
  const isPending = (r: ReportRead) => (r.status === "read" || r.status === "failed") && !skipped.includes(r.id) && !handled.includes(r.id);
  // Until someone opens or closes a report, the first one that needs a look is open (also once reading finishes).
  const [chosen, setChosen] = useState<{ id: string | null } | null>(null);
  const openId = chosen ? chosen.id : (ordered.find(isPending)?.id ?? null);
  const setOpenId = (id: string | null) => setChosen({ id });
  const [finishing, startFinish] = useTransition();
  const [bulk, startBulk] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (!reads.length) return <Empty>{empty}</Empty>;

  /** After `done` (confirmed or skipped), open the next report that needs a look, or finish setup when there's none. */
  const advance = (done: string[], nowSkipped = skipped) => {
    const nowHandled = nowSkipped === skipped ? [...handled, ...done] : handled;
    setHandled(nowHandled);
    const left = ordered.filter((r) => !done.includes(r.id) && (r.status === "read" || r.status === "failed") && !nowSkipped.includes(r.id) && !nowHandled.includes(r.id));
    if (left.length || reading) {
      const from = ordered.findIndex((r) => r.id === done[done.length - 1]);
      setOpenId((ordered.slice(from + 1).find((r) => left.includes(r)) ?? left[0])?.id ?? null);
      return;
    }
    setOpenId(null);
    startFinish(async () => {
      const res = await completeSetup();
      if (!res.ok) return setError("That didn't save. Try again.");
      router.push("/app");
    });
  };

  const clean = ordered.filter((r) => isClean(r) && isPending(r));
  const confirmClean = () =>
    startBulk(async () => {
      setError(null);
      const results = await Promise.all(clean.map((r) => confirmReportRead(r.id, r.overrides ?? {}, r.attempt_id)));
      const failed = results.filter((r) => !r.ok).length;
      router.refresh();
      if (failed) return setError(`${failed} ${failed === 1 ? "report" : "reports"} didn't save. Try again.`);
      advance(clean.map((r) => r.id));
    });

  return (
    <div className="flex flex-col gap-8">
      {(reading || clean.length > 1 || error || finishing) && (
        <div className="flex flex-wrap items-center gap-3">
          {clean.length > 1 && (
            <>
              <p className="text-xs text-fg-2">
                {clean.length} reports have nothing to check.
              </p>
              <Button variant="secondary" disabled={bulk} onClick={confirmClean}>
                {bulk ? "Confirming…" : `Confirm all ${clean.length}`}
              </Button>
            </>
          )}
          {reading && (
            <span className="inline-flex items-center gap-1.5 text-xs text-fg-3">
              <Loader2 className="size-3 animate-spin" /> Reading {reads.filter((r) => r.status === "reading").length}
            </span>
          )}
          {finishing && (
            <span className="inline-flex items-center gap-1.5 text-xs text-fg-3">
              <Loader2 className="size-3 animate-spin" /> Opening your dashboard
            </span>
          )}
          {error && <span className="text-xs text-unfavorable">{error}</span>}
        </div>
      )}
      {groups.map(({ property, reads: own }) => (
        <section key={property.id} className="flex flex-col gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold text-fg">
            <Building2 className="size-4" strokeWidth={1.75} />
            {property.name}
          </h2>
          {own.map((r) => (
            <ReadCard
              key={`${r.id}:${r.attempt_id}`}
              read={r}
              skipped={skipped.includes(r.id)}
              open={openId === r.id}
              onToggle={() => setOpenId(openId === r.id ? null : r.id)}
              onDone={() => advance([r.id])}
              onSkip={() => {
                const next = [...skipped, r.id];
                setSkipped(next);
                advance([r.id], next);
              }}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

function StatusBadge({ status, skipped }: { status: ReportRead["status"]; skipped?: boolean }) {
  if (status === "reading") return <Badge tone="neutral">Reading</Badge>;
  if (status === "confirmed") return <Badge tone="favorable">Confirmed</Badge>;
  if (skipped) return <Badge tone="muted">Skipped</Badge>;
  if (status === "failed") return <Badge tone="unfavorable">Couldn&apos;t read</Badge>;
  return <Badge tone="warning">To review</Badge>;
}

const MONTH = (ym: string | undefined) => {
  const m = ym?.match(/^(\d{4})-(\d{2})/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, 1)).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }) : ym ?? "?";
};

/** A failed check from the reader, in words an owner can act on. Stored checks keep the reader's own wording. */
function checkAlert(c: Check): { title: string; body: string } {
  let m = c.name === "Twelve consecutive months" && c.detail.match(/^(\d+) months, (\S+) to (\S+)$/);
  if (m) return { title: `This T-12 covers ${m[1]} months, not 12`, body: `It runs ${MONTH(m[2])} to ${MONTH(m[3])}. Check the totals before you confirm.` };
  m = c.name === "NOI = income − expenses" && c.detail.match(/^Report shows NOI (.+); income − expenses is (.+)$/);
  if (m) return { title: "NOI doesn't match income minus expenses", body: `The report shows NOI of ${m[1]}, but income minus expenses is ${m[2]}.` };
  m = c.name.endsWith(" adds up") && c.detail.match(/^Shows (.+), its lines add to (.+) \((.+), row \d+\)$/);
  if (m) return { title: `${c.name.replace(/ adds up$/, "")} doesn't add up`, body: `The report shows ${m[1]} for ${MONTH(m[3])}, but the lines under it add to ${m[2]}.` };
  m = c.name === "Aging buckets add up" && c.detail.match(/^Total (.+), buckets add to (.+)$/);
  if (m) return { title: "The aging buckets don't add up", body: `The report's total is ${m[1]}, but its buckets add to ${m[2]}.` };
  m = c.name === "Units add up" && c.detail.match(/^(\d+) units; occupied, vacant and non-revenue add to (\d+)$/);
  if (m) return { title: "The unit counts don't add up", body: `The report shows ${m[1]} units, but occupied, vacant and non-revenue units add to ${m[2]}.` };
  m = (c.name === "Occupancy matches the counts" || c.name === "Leased matches the counts") && c.detail.match(/^Report shows (.+); its unit counts give (.+)$/);
  if (m) return { title: `${c.name.startsWith("Occupancy") ? "Occupancy" : "Leased %"} doesn't match the unit counts`, body: `The report shows ${m[1]}, but its unit counts work out to ${m[2]}.` };
  m = c.name === "Total matches the balances listed" && c.detail.match(/^Total (.+), positive balances add to (.+)$/);
  if (m) return { title: "The total doesn't match the balances listed", body: `The report's total is ${m[1]}, but the balances listed add to ${m[2]}.` };
  return { title: c.name, body: c.detail };
}

/**
 * One report and what was read from it. Given `onToggle` it's an accordion (setup's Review): the
 * header opens and closes it, and Skip for now moves on. Without, it's always open (the Reports page).
 */
export function ReadCard({ read, open = true, skipped, onToggle, onDone, onSkip }: { read: ReportRead; open?: boolean; skipped?: boolean; onToggle?: () => void; onDone?: () => void; onSkip?: () => void }) {
  const router = useRouter();
  const [overrides, setOverrides] = useState<Record<string, string>>(read.overrides ?? {});
  const [showAll, setShowAll] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const result = read.result;
  const file = read.uploads?.file_name ?? "Report";
  const lines = operatingLines(read);
  const unsure = lines.filter((l) => l.confidence === "low");
  const failing = failingChecks(read);
  const accountOf = (row: number, fallback: string) => overrides[String(row)] ?? fallback;
  const readable = result && (read.status === "read" || read.status === "confirmed");

  const confirm = () =>
    start(async () => {
      setError(null);
      const res = await confirmReportRead(read.id, overrides, read.attempt_id);
      if (!res.ok) return setError(res.message);
      router.refresh();
      onDone?.();
    });

  const lineRow = (l: (typeof lines)[number]) => (
    <div key={l.row} className="grid grid-cols-[1fr_auto_200px] items-center gap-3 border-b border-border/70 px-4 py-2 text-xs last:border-b-0">
      <span className="truncate" title={l.label}>
        {l.label}
      </span>
      <span className="num text-fg-2">{l.amount === null ? "—" : formatCurrency(l.amount)}</span>
      <select
        aria-label={`Account for ${l.label}`}
        value={accountOf(l.row, l.account)}
        onChange={(e) => setOverrides((o) => ({ ...o, [String(l.row)]: e.target.value }))}
        className="h-7 rounded-md border border-border bg-surface px-2 text-xs text-fg"
      >
        {CHART_OF_ACCOUNTS.map((a) => (
          <option key={a}>{a}</option>
        ))}
        <option value="none">Not an operating line</option>
      </select>
    </div>
  );

  const heading = (
    <>
      <FileSpreadsheet className="size-3.5 shrink-0 text-fg-3" />
      <span className="min-w-0 flex-1 truncate text-xs font-medium" title={file}>
        {file}
      </span>
      {read.report_type && (
        <span className="text-xs text-fg-2">
          {TYPE_LABEL[read.report_type] ?? read.report_type}
          {read.period && ` · ${monthLabel(read.period)}`}
        </span>
      )}
      {onToggle && failing.length > 0 && read.status !== "confirmed" && <TriangleAlert className="size-3.5 shrink-0 text-warning" strokeWidth={1.75} aria-label="Has something to check" />}
      <StatusBadge status={read.status} skipped={skipped} />
      {onToggle && <ChevronDown className={cn("size-3.5 shrink-0 text-fg-3 transition-transform", open && "rotate-180")} />}
    </>
  );

  return (
    <div className="rounded-lg border border-border bg-surface">
      {onToggle ? (
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left">
          {heading}
        </button>
      ) : (
        <header className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-3 pb-2.5">{heading}</header>
      )}

      {open && read.status === "failed" && (
        <div className="flex flex-col gap-3 border-t border-border px-4 py-3">
          <Alert title="We couldn't read this report">{error ?? read.error ?? "It may be a format we don't read yet. Try again, or delete it and upload a different export."}</Alert>
          {read.attempt_count >= 3 && <p className="text-xs text-muted">The retry limit has been reached. Check the file or contact support.</p>}
          <div className="flex items-center justify-end gap-3">
            {onSkip && (
              <button type="button" onClick={onSkip} className="mr-auto text-xs font-medium text-brand transition-opacity hover:opacity-80">
                Skip for now
              </button>
            )}
            <Button variant="ghost" disabled={pending} onClick={() => setDeleting(true)}>
              Delete
            </Button>
            <Button
              variant="secondary"
              disabled={pending || read.attempt_count >= 3}
              onClick={() =>
                start(async () => {
                  setError(null);
                  const res = await retryReportRead(read.upload_id, read.attempt_id);
                  if (!res.ok) setError(res.message);
                  router.refresh();
                })
              }
            >
              {pending ? "Reading…" : "Try again"}
            </Button>
          </div>
          <Modal
            open={deleting}
            onClose={() => setDeleting(false)}
            title="Delete this report?"
            description={`${file} and anything read from it are removed for everyone in your workspace. This can't be undone.`}
            footer={
              <>
                <Button variant="secondary" onClick={() => setDeleting(false)}>
                  Cancel
                </Button>
                <Button
                  variant="danger-ghost"
                  disabled={pending}
                  onClick={() =>
                    start(async () => {
                      const res = await deleteReport(read.upload_id);
                      setDeleting(false);
                      if (!res.ok) return setError(res.message);
                      router.refresh();
                      onDone?.();
                    })
                  }
                >
                  {pending ? "Deleting…" : "Delete report"}
                </Button>
              </>
            }
          />
        </div>
      )}

      {open && readable && (
        <div className="flex flex-col gap-3 border-t border-border px-4 py-3">
          <Figures result={result} />
          {failing.map((c) => {
            const a = checkAlert(c);
            return (
              <Alert key={c.name + c.detail} title={a.title}>
                {a.body}
              </Alert>
            );
          })}
        </div>
      )}

      {open && readable && lines.length > 0 && (
        <div className="border-t border-border">
          {unsure.length > 0 && !showAll && (
            <>
              <p className="px-4 pt-3 pb-1 text-xs font-medium">Check {unsure.length === 1 ? "this account" : `these ${unsure.length} accounts`}</p>
              {unsure.map(lineRow)}
            </>
          )}
          {showAll && lines.map(lineRow)}
          <button type="button" onClick={() => setShowAll((v) => !v)} className="flex w-full items-center gap-1 px-4 py-2 text-xs text-fg-2 hover:text-fg">
            <ChevronDown className={cn("size-3 transition-transform", showAll && "rotate-180")} />
            {showAll ? "Show fewer lines" : `All ${lines.length} lines`}
          </button>
        </div>
      )}

      {open && readable && (
        <footer className="flex items-center justify-end gap-3 border-t border-border px-4 py-2.5">
          {onSkip && read.status === "read" && (
            <button type="button" onClick={onSkip} className="mr-auto text-xs font-medium text-brand transition-opacity hover:opacity-80">
              Skip for now
            </button>
          )}
          {error && <span className={cn("text-xs text-unfavorable", !onSkip && "mr-auto")}>{error}</span>}
          <Button variant={read.status === "confirmed" ? "secondary" : "primary"} disabled={pending} onClick={confirm}>
            {read.status === "confirmed" ? "Save changes" : "Confirm"}
          </Button>
        </footer>
      )}
    </div>
  );
}

const count = (n: number | null) => (n === null ? null : n.toLocaleString("en-US"));
const share = (n: number | null) => (n === null ? null : `${(n * 100).toFixed(1)}%`);
const dollars = (n: number | null) => (n === null ? null : formatCurrency(n));

function Figures({ result }: { result: NonNullable<ReportRead["result"]> }) {
  const { figures, aging, occupancy } = result;
  const type = result.layout.report_type;
  const items: { label: string; value: string | null }[] =
    type === "box_score" && occupancy
      ? [
          { label: "Units", value: count(occupancy.units) },
          { label: "Occupied", value: count(occupancy.occupied) },
          { label: "Vacant", value: count(occupancy.vacant) },
          { label: "Physical occupancy", value: share(occupancy.physical) },
          { label: "Leased", value: share(occupancy.leased) },
        ]
      : type === "ar_aging"
        ? [{ label: "Owed", value: dollars(aging?.owed ?? aging?.total ?? null) }, ...(aging?.buckets ?? []).map((b) => ({ label: b.label, value: dollars(b.amount) }))]
        : [
            { label: "Total income", value: dollars(figures.totalIncome) },
            { label: "Total expenses", value: dollars(figures.totalExpenses) },
            { label: "NOI", value: dollars(figures.noi) },
          ];
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {items.map((i) => (
        <div key={i.label} className="flex flex-col gap-0.5">
          <dt className="text-xs text-fg-3">{i.label}</dt>
          <dd className="num text-[13px] font-medium">{i.value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
