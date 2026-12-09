/**
 * Occupancy and leased from confirmed box scores. Plain functions, usable on the server and in the
 * browser. Portfolio figures weight by units: total occupied ÷ total units, not an average of percents.
 */

export interface MonthUnits {
  units: number;
  occupied: number | null;
  leased: number | null;
}

/** Confirmed box score counts: property ID → period (YYYY-MM-01) → counts. */
export type UnitsByProperty = Record<string, Record<string, MonthUnits>>;

/** Each property's own latest month. */
export function latestUnits(months: Record<string, MonthUnits> | undefined): MonthUnits | null {
  const latest = Object.keys(months ?? {}).sort().at(-1);
  return latest ? months![latest] : null;
}

/** Physical occupancy and leased % for the portfolio in one month, over the properties with a box score for it. */
export function portfolioUnits(byProperty: UnitsByProperty, propertyIds: string[], period: string): { physical: number | null; leased: number | null } {
  const rows = propertyIds.map((id) => byProperty[id]?.[period]).filter((r): r is MonthUnits => Boolean(r));
  const ratio = (pick: (r: MonthUnits) => number | null) => {
    const usable = rows.filter((r) => pick(r) !== null);
    const units = usable.reduce((s, r) => s + r.units, 0);
    return units ? usable.reduce((s, r) => s + pick(r)!, 0) / units : null;
  };
  return { physical: ratio((r) => r.occupied), leased: ratio((r) => r.leased) };
}

/** "94.4%". */
export const percent = (n: number) => `${(n * 100).toFixed(1)}%`;
