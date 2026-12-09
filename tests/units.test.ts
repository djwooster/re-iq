import { describe, expect, it } from "vitest";
import { latestUnits, percent, portfolioUnits, type UnitsByProperty } from "@/lib/workspace/units";

describe("portfolio occupancy", () => {
  const units: UnitsByProperty = {
    big: { "2026-10-01": { units: 300, occupied: 285, leased: 290 }, "2026-11-01": { units: 300, occupied: 270, leased: 288 } },
    small: { "2026-11-01": { units: 100, occupied: 100, leased: null } },
  };

  it("weights by units, not by averaging percents, and skips what a property didn't report", () => {
    const { physical, leased } = portfolioUnits(units, ["big", "small"], "2026-11-01");
    expect(physical).toBeCloseTo(370 / 400);
    expect(leased).toBeCloseTo(288 / 300);
    expect(portfolioUnits(units, ["small"], "2026-10-01")).toEqual({ physical: null, leased: null });
  });

  it("finds each property's latest month and formats percents", () => {
    expect(latestUnits(units.big)?.occupied).toBe(270);
    expect(latestUnits(undefined)).toBeNull();
    expect(percent(0.9444)).toBe("94.4%");
  });
});
