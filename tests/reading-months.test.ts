import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import type { Layout } from "@/lib/reading/layout";
import { monthsFromLayout } from "@/lib/reading/read";

/** A T-12 keeps income, expenses and NOI for every month column, not only its latest month. */

function t12(): Uint8Array {
  const ws = XLSX.utils.aoa_to_sheet([
    ["Account", "Sep 2026", "Oct 2026", "Nov 2026", "Nov Budget", "Total"],
    ["Total income", 1000, 1100, 1200, 9999, 3300],
    ["Total expenses", -400, -450, -500, -9999, -1350],
    ["Net operating income", 600, 650, 999, 0, 1950],
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "T12");
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
}

const line = (row: number, role: Layout["lines"][number]["role"]): Layout["lines"][number] => ({ row, kind: "total", section: "other", account: "none", confidence: "high", role, children: [] });

const layout: Layout = {
  report_type: "t12",
  property_name: "Cedar Ridge",
  period: "2026-11",
  sheet: "T12",
  scale: "units",
  label_column: "A",
  columns: [
    { column: "B", meaning: "actual", period: "2026-09" },
    { column: "C", meaning: "actual", period: "2026-10" },
    { column: "D", meaning: "actual", period: "2026-11" },
    { column: "E", meaning: "budget", period: "2026-11" },
    { column: "F", meaning: "total", period: null },
  ],
  lines: [line(2, "total_income"), line(3, "total_expenses"), line(4, "noi")],
  aging: null,
  occupancy: null,
  notes: [],
};

describe("monthsFromLayout", () => {
  it("reads every actual month, skips budget columns, and fixes a NOI that doesn't add up", () => {
    expect(monthsFromLayout(layout, t12())).toEqual({
      "2026-09-01": { totalIncome: 1000, totalExpenses: 400, noi: 600 },
      "2026-10-01": { totalIncome: 1100, totalExpenses: 450, noi: 650 },
      "2026-11-01": { totalIncome: 1200, totalExpenses: 500, noi: 700 },
    });
  });
});
