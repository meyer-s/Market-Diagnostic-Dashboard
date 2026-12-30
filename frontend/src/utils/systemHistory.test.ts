import { describe, expect, it } from "vitest";
import { weeklyChange } from "./systemHistory";

describe("seven-day composite change", () => {
  const current = { timestamp: "2026-12-30T15:01:02", composite_score: 53.3 };
  it("uses unsmoothed scores for the exact model dates", () => {
    const history = [
      { timestamp: "2026-12-23T23:59:59.999999", composite_score: 51.3 },
      { timestamp: "2026-12-29", composite_score: 20 },
    ];
    expect(weeklyChange(history, current)).toEqual({ points: 2, dates: "Dec 23 – Dec 30" });
  });
  it("does not turn absent score data into a zero or compare adjacent dates", () => {
    expect(weeklyChange([{ timestamp: "2026-12-22", composite_score: 50 }], current)).toBeNull();
    expect(weeklyChange([{ timestamp: "2026-12-23", composite_score: null }], current)).toBeNull();
    expect(weeklyChange([], current)).toBeNull();
  });
  it("retains years across January and shows a real zero change", () => {
    expect(weeklyChange([current], { ...current, timestamp: "2027-01-06" }))
      .toEqual({ points: 0, dates: "Dec 30, 2026 – Jan 6, 2027" });
  });
});
