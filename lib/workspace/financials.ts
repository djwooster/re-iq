import "server-only";
import type { Workspace } from "./context";
import type { FiguresByProperty } from "./noi";

/** Report types whose totals are income, expenses and NOI for one month (a T-12's latest month, for now). */
const FINANCIAL_TYPES = ["income_statement", "t12"];

interface Row {
  property_id: string;
  period: string | null;
  report_type: string;
  confirmed_at: string | null;
  figures: { totalIncome: number | null; totalExpenses: number | null; noi: number | null } | null;
}

/**
 * Income, expenses and NOI per property and month, from confirmed P&Ls and T-12s only: nothing read
 * counts until someone confirms it. When a month has both, the monthly P&L wins; between two of the
 * same type, the one confirmed last.
 */
export async function getConfirmedFigures(ws: Workspace): Promise<FiguresByProperty> {
  const { data } = await ws.supabase
    .from("report_reads")
    .select("property_id, period, report_type, confirmed_at, figures:result->figures")
    .eq("org_id", ws.orgId)
    .eq("status", "confirmed")
    .in("report_type", FINANCIAL_TYPES)
    .not("period", "is", null);

  const rank = (r: Row) => `${r.report_type === "income_statement" ? 1 : 0}${r.confirmed_at ?? ""}`;
  const best = new Map<string, Row>();
  for (const r of (data ?? []) as unknown as Row[]) {
    const f = r.figures;
    if (!f || !r.period) continue;
    const noi = f.noi ?? (f.totalIncome !== null && f.totalExpenses !== null ? f.totalIncome - f.totalExpenses : null);
    if (noi === null) continue;
    const key = `${r.property_id}:${r.period.slice(0, 10)}`;
    const held = best.get(key);
    if (!held || rank(r) > rank(held)) best.set(key, r);
  }

  const out: FiguresByProperty = {};
  for (const r of best.values()) {
    const f = r.figures!;
    const noi = f.noi ?? f.totalIncome! - f.totalExpenses!;
    (out[r.property_id] ??= {})[r.period!.slice(0, 10)] = { income: f.totalIncome, expenses: f.totalExpenses, noi };
  }
  return out;
}
