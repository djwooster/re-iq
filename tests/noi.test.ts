import { describe, expect, it } from "vitest";
import { latestPeriod, money, moneyShort, monthlyNoi, portfolioTotals, propertyTotals, windowMonths, type FiguresByProperty } from "@/lib/workspace/noi";

const f = (noi: number, income: number | null = noi * 2, expenses: number | null = noi) => ({ noi, income, expenses });

describe("windowMonths", () => {
  it("covers the month, trailing windows and year to date, across a year end", () => {
    expect(windowMonths("2026-10-01", "Month")).toEqual(["2026-10-01"]);
    expect(windowMonths("2026-02-01", "T-3")).toEqual(["2025-12-01", "2026-01-01", "2026-02-01"]);
    expect(windowMonths("2026-10-01", "T-12")).toHaveLength(12);
    expect(windowMonths("2026-10-01", "T-12")[0]).toBe("2025-11-01");
    expect(windowMonths("2026-03-01", "YTD")).toEqual(["2026-01-01", "2026-02-01", "2026-03-01"]);
  });
});

describe("totals", () => {
  const figures: FiguresByProperty = {
    a: { "2026-09-01": f(100), "2026-10-01": f(110) },
    b: { "2026-10-01": f(50, null) },
    c: { "2026-08-01": f(70) },
  };

  it("counts a property only when every month in the window is confirmed", () => {
    expect(propertyTotals(figures.a, ["2026-09-01", "2026-10-01"])).toEqual({ noi: 210, income: 420, expenses: 210 });
    expect(propertyTotals(figures.b, ["2026-09-01", "2026-10-01"])).toBeNull();
    expect(propertyTotals(undefined, ["2026-10-01"])).toBeNull();
  });

  it("sums the portfolio over the properties that count, leaving income unknown if any lacks it", () => {
    const { totals, counted } = portfolioTotals(figures, ["a", "b", "c"], ["2026-10-01"]);
    expect(counted).toBe(2);
    expect(totals).toEqual({ noi: 160, income: null, expenses: 160 });
    expect(portfolioTotals(figures, ["c"], ["2026-10-01"])).toEqual({ totals: null, counted: 0 });
  });

  it("finds the latest confirmed month among these properties only", () => {
    expect(latestPeriod(figures, ["a", "c"])).toBe("2026-10-01");
    expect(latestPeriod(figures, ["c"])).toBe("2026-08-01");
    expect(latestPeriod(figures, [])).toBeNull();
  });
});

describe("money", () => {
  it("formats tiles short and tables in whole dollars", () => {
    expect(moneyShort(1_240_000)).toBe("$1.24M");
    expect(moneyShort(842_400)).toBe("$842K");
    expect(moneyShort(-12_300)).toBe("−$12K");
    expect(money(41_200.4)).toBe("$41,200");
    expect(money(-3150)).toBe("−$3,150");
  });
});

describe("monthlyNoi", () => {
  it("charts a month only when every property reporting that year has it", () => {
    const figures: FiguresByProperty = {
      a: { "2026-09-01": f(100), "2026-10-01": f(110), "2026-11-01": f(120) },
      b: { "2026-10-01": f(50), "2026-11-01": f(55) },
    };
    const series = monthlyNoi(figures, ["a", "b"], "2026-11-01");
    expect(series).toHaveLength(12);
    expect(series.slice(-3)).toEqual([
      { period: "2026-09-01", noi: null },
      { period: "2026-10-01", noi: 160 },
      { period: "2026-11-01", noi: 175 },
    ]);
  });
});
