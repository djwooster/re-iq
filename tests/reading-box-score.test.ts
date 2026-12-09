import type Anthropic from "@anthropic-ai/sdk";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import type { Layout } from "@/lib/reading/layout";
import { readReport } from "@/lib/reading/read";

/** A box score's unit counts come from its total row; occupancy and leased are worked out and checked against the report. */

function boxScore(leasedPct: string): Uint8Array {
  const ws = XLSX.utils.aoa_to_sheet([
    ["Copper Mill Apartments"],
    ["Box Score"],
    ["Period: 11/01/2026 - 11/30/2026"],
    [],
    ["Floorplan", "Units", "Occupied", "Vacant", "Notice", "Pre-Leased", "Model/Admin", "Down", "Occupancy %", "Leased %"],
    ["A1", 48, 45, 3, 5, 3, 0, 0, "93.8%", "89.6%"],
    ["B1", 132, 125, 6, 1, 4, 1, 0, "94.7%", "97.0%"],
    ["Total", 180, 170, 9, 6, 7, 1, 0, "94.4%", leasedPct],
    [],
    ["Occupied includes Notice."],
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Box Score");
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
}

const layout: Layout = {
  report_type: "box_score",
  property_name: "Copper Mill Apartments",
  period: "2026-11",
  sheet: "Box Score",
  scale: "units",
  label_column: "A",
  columns: [],
  lines: [],
  aging: null,
  occupancy: {
    total_row: 8,
    units_column: "B",
    occupied_column: "C",
    occupied_includes_notice: true,
    vacant_column: "D",
    notice_column: "E",
    pre_leased_column: "F",
    non_revenue_columns: ["G", "H"],
    occupancy_pct_column: "I",
    leased_pct_column: "J",
  },
  notes: [],
};

const claude = { messages: { parse: async () => ({ stop_reason: "end_turn", parsed_output: layout, usage: { input_tokens: 1, output_tokens: 1 } }) } } as unknown as Anthropic;

describe("reading a box score", () => {
  it("reads the total row and works out occupancy and leased", async () => {
    const reading = await readReport(claude, "Copper Mill Box Score 11.30.26.xlsx", boxScore("95.0%"));
    expect(reading.occupancy).toMatchObject({ units: 180, occupied: 170, vacant: 9, notice: 6, preLeased: 7, nonRevenue: 1 });
    expect(reading.occupancy!.physical).toBeCloseTo(170 / 180);
    expect(reading.occupancy!.leased).toBeCloseTo(171 / 180);
    expect(reading.checks.filter((c) => !c.ok)).toEqual([]);
  });

  it("flags a leased % that the counts don't support", async () => {
    const reading = await readReport(claude, "Copper Mill Box Score 11.30.26.xlsx", boxScore("98.0%"));
    expect(reading.checks.find((c) => c.name === "Leased matches the counts")).toMatchObject({ ok: false, detail: "Report shows 98.0%; its unit counts give 95.0%" });
  });
});
