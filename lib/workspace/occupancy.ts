import "server-only";
import { databaseResult, dataUnavailable } from "@/lib/supabase/result";
import type { Occupancy } from "@/lib/reading/read";
import type { Workspace } from "./context";
import type { UnitsByProperty } from "./units";

/**
 * Unit counts per property and month, from confirmed box scores only. Between two for the same month,
 * the one confirmed last. Leased is kept as a count of units so the portfolio can weight by size.
 */
export async function getConfirmedUnits(ws: Workspace): Promise<UnitsByProperty> {
  const { data } = await databaseResult(ws.supabase
    .from("report_reads")
    .select("property_id, period, confirmed_at, occupancy:result->occupancy", { count: "exact" })
    .eq("org_id", ws.orgId)
    .eq("status", "confirmed")
    .eq("report_type", "box_score")
    .order("confirmed_at", { ascending: true }), "getConfirmedUnits");

  const out: UnitsByProperty = {};
  for (const r of (data ?? []) as unknown as { property_id: string; period: string | null; occupancy: Occupancy | null }[]) {
    const o = r.occupancy;
    if (!r.period || !o?.units || !Number.isFinite(o.units)) dataUnavailable("occupancy.units_missing");
    (out[r.property_id] ??= {})[r.period.slice(0, 10)] = {
      units: o.units,
      occupied: o.physical === null ? null : o.physical * o.units,
      leased: o.leased === null ? null : o.leased * o.units,
    };
  }
  return out;
}
