/**
 * NOI, income and expenses over a period, from confirmed monthly figures. Plain functions, usable on
 * the server and in the browser.
 *
 * A property counts toward a period only when every month in it is confirmed: a trailing-12 total
 * missing three months would look like a 25% drop. The portfolio total sums the properties that count,
 * and says how many that is.
 */

export interface MonthFigures {
  income: number | null;
  expenses: number | null;
  noi: number;
}

/** Confirmed figures: property ID → period (YYYY-MM-01) → figures. */
export type FiguresByProperty = Record<string, Record<string, MonthFigures>>;

export type PeriodWindow = "Month" | "YTD" | "T-3" | "T-12";

export interface Totals {
  income: number | null;
  expenses: number | null;
  noi: number;
}

/** The months in a window ending at `end` (YYYY-MM-01), oldest first. */
export function windowMonths(end: string, window: PeriodWindow): string[] {
  const y = Number(end.slice(0, 4));
  const m = Number(end.slice(5, 7)) - 1;
  const count = window === "Month" ? 1 : window === "T-3" ? 3 : window === "T-12" ? 12 : m + 1;
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(y, m - (count - 1 - i), 1)).toISOString().slice(0, 10));
}

/** One property over the window, or null when any month is missing. Income or expenses are null when any month lacks them. */
export function propertyTotals(months: Record<string, MonthFigures> | undefined, window: string[]): Totals | null {
  if (!months) return null;
  const rows = window.map((p) => months[p]);
  if (rows.some((r) => !r)) return null;
  const sum = (pick: (r: MonthFigures) => number | null) => (rows.some((r) => pick(r!) === null) ? null : rows.reduce((s, r) => s + pick(r!)!, 0));
  return { noi: sum((r) => r.noi)!, income: sum((r) => r.income), expenses: sum((r) => r.expenses) };
}

/** The portfolio over the window: the sum of properties with every month confirmed, and how many those are. */
export function portfolioTotals(byProperty: FiguresByProperty, propertyIds: string[], window: string[]): { totals: Totals | null; counted: number } {
  const each = propertyIds.map((id) => propertyTotals(byProperty[id], window)).filter((t): t is Totals => t !== null);
  if (!each.length) return { totals: null, counted: 0 };
  const sum = (pick: (t: Totals) => number | null) => (each.some((t) => pick(t) === null) ? null : each.reduce((s, t) => s + pick(t)!, 0));
  return { totals: { noi: sum((t) => t.noi)!, income: sum((t) => t.income), expenses: sum((t) => t.expenses) }, counted: each.length };
}

/** The latest month any of these properties has confirmed figures for, or null. */
export function latestPeriod(byProperty: Record<string, Record<string, unknown>>, propertyIds: string[]): string | null {
  let latest: string | null = null;
  for (const id of propertyIds) for (const p of Object.keys(byProperty[id] ?? {})) if (!latest || p > latest) latest = p;
  return latest;
}

/**
 * Portfolio NOI for each of the 12 months ending at `end`, for the chart. A month has a value only
 * when every property reporting in those 12 months has it, so a property starting or stopping
 * doesn't show as a jump.
 */
export function monthlyNoi(byProperty: FiguresByProperty, propertyIds: string[], end: string): { period: string; noi: number | null }[] {
  const months = windowMonths(end, "T-12");
  const reporting = propertyIds.filter((id) => months.some((p) => byProperty[id]?.[p]));
  return months.map((period) => ({
    period,
    noi: reporting.length && reporting.every((id) => byProperty[id]?.[period]) ? reporting.reduce((s, id) => s + byProperty[id][period].noi, 0) : null,
  }));
}

/** "$1.24M", "$842K", "−$12K": for tiles. */
export function moneyShort(n: number): string {
  const sign = n < 0 ? "−" : "";
  const a = Math.abs(n);
  const body = a >= 1e6 ? `${(a / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M` : a >= 1e3 ? `${Math.round(a / 1e3)}K` : `${Math.round(a)}`;
  return `${sign}$${body}`;
}

/** "$41,200", "−$3,150": for tables. */
export function money(n: number): string {
  return `${n < 0 ? "−" : ""}$${Math.round(Math.abs(n)).toLocaleString("en-US")}`;
}
