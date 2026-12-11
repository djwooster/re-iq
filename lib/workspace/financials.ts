import "server-only";
import { databaseResult, dataUnavailable } from "@/lib/supabase/result";
import { addMissingMonths } from "@/lib/reading/run";
import type { Workspace } from "./context";
import type { FiguresByProperty } from "./noi";

/** Report types whose totals are income, expenses and NOI: a P&L's month, or each of a T-12's twelve. */
const FINANCIAL_TYPES = ["income_statement", "t12"];

type Figures = { totalIncome: number | null; totalExpenses: number | null; noi: number | null };

interface Row {
  id: string;
  property_id: string;
  period: string | null;
  report_type: string;
  confirmed_at: string | null;
  figures: Figures | null;
  months: Record<string, Figures> | null;
  has_layout: string | null;
}

/**
 * Income, expenses and NOI per property and month, from confirmed P&Ls and T-12s only: nothing read
 * counts until someone confirms it. When a month has both, the monthly P&L wins; between two of the
 * same type, the one confirmed last.
 */
export async function getConfirmedFigures(ws: Workspace): Promise<FiguresByProperty> {
  const { data } = await databaseResult(ws.supabase
    .from("report_reads")
    .select("id, property_id, period, report_type, confirmed_at, figures:result->figures, months:result->months, has_layout:result->layout->>sheet", { count: "exact" })
    .eq("org_id", ws.orgId)
    .eq("status", "confirmed")
    .in("report_type", FINANCIAL_TYPES), "getConfirmedFigures");
  const rows = (data ?? []) as unknown as Row[];

  // Reads stored before every month was kept: fill their months in once (no Claude call).
  const legacy = rows.filter((r) => !r.months && r.has_layout);
  if (legacy.length) {
    const filled = await addMissingMonths(legacy.map((r) => r.id));
    for (const r of legacy) {
      const months = filled.get(r.id);
      if (!months || !Object.keys(months).length) dataUnavailable("financials.months_missing");
      r.months = months;
    }
  }

  // One candidate per property and month; the stored report month stands in when months are missing.
  type Candidate = { property: string; period: string; rank: string; f: Figures };
  const best = new Map<string, Candidate>();
  for (const r of rows) {
    const months = r.months ?? (r.period && r.figures ? { [r.period.slice(0, 10)]: r.figures } : {});
    if (!Object.keys(months).length) dataUnavailable("financials.figures_missing");
    const rank = `${r.report_type === "income_statement" ? 1 : 0}${r.confirmed_at ?? ""}`;
    for (const [period, f] of Object.entries(months)) {
      if (!f || [f.totalIncome, f.totalExpenses, f.noi].some((value) => value !== null && !Number.isFinite(value)) || noiOf(f) === null) dataUnavailable("financials.figures_invalid");
      const key = `${r.property_id}:${period}`;
      const held = best.get(key);
      if (noiOf(f) !== null && (!held || rank > held.rank)) best.set(key, { property: r.property_id, period, rank, f });
    }
  }

  const out: FiguresByProperty = {};
  for (const c of best.values()) (out[c.property] ??= {})[c.period] = { income: c.f.totalIncome, expenses: c.f.totalExpenses, noi: noiOf(c.f)! };
  return out;
}

const noiOf = (f: Figures) => f.noi ?? (f.totalIncome !== null && f.totalExpenses !== null ? f.totalIncome - f.totalExpenses : null);
