import { describe, expect, it } from "vitest";
import { weeklyChange, weeklyDrivers, contribution } from "./systemHistory";

describe("seven-day composite change", () => {
  const current = { timestamp: "2026-12-30T15:01:02", composite_score: 53.3 };
  it("uses unsmoothed scores for the exact model dates", () => {
    const history = [
      { timestamp: "2026-12-23T23:59:59.999999", composite_score: 51.3 },
      { timestamp: "2026-12-29", composite_score: 20 },
    ];
    expect(weeklyChange(history, current)).toEqual({ start: "2026-12-23", points: 2, dates: "Dec 23 – Dec 30" });
  });
  it("does not turn absent score data into a zero or compare adjacent dates", () => {
    expect(weeklyChange([{ timestamp: "2026-12-22", composite_score: 50 }], current)).toBeNull();
    expect(weeklyChange([{ timestamp: "2026-12-23", composite_score: null }], current)).toBeNull();
    expect(weeklyChange([], current)).toBeNull();
  });
  it("retains years across January and shows a real zero change", () => {
    expect(weeklyChange([current], { ...current, timestamp: "2027-01-06" }))
      .toEqual({ start: "2026-12-30", points: 0, dates: "Dec 30, 2026 – Jan 6, 2027" });
  });
});

it("ranks actual point changes, excludes unmatched rows and flags a partial flip", () => {
  const current = {
    timestamp: "2026-12-30", state: "YELLOW", composite_score: 51, red_count: 1, yellow_count: 1,
    partial_codes: ["ENERGY_STABILITY"], weights_used: { ENERGY_STABILITY: 0.039 },
    input_states: { VIX: "GREEN", ENERGY_STABILITY: "RED", A: "YELLOW", B: "GREEN", C: "GREEN" },
    contributions: { VIX: 4, ENERGY_STABILITY: 1, A: 3, B: 4, C: 20 },
  };
  const history = [{
    timestamp: "2026-12-23", composite_score: 49, input_states: { VIX: "RED", ENERGY_STABILITY: "YELLOW", A: "YELLOW", B: "GREEN" },
    contributions: { VIX: 1, ENERGY_STABILITY: 3, A: 3.2, B: 3, C: 0 },
  }];
  const result = weeklyDrivers({ current, history });
  expect(result.movers.map(m => m.points)).toEqual([3, -2, 1]);
  expect(result.flips.map(f => f.unconfirmed)).toEqual([false, true]);
  expect(result.watch).toEqual(["ENERGY_STABILITY"]);
  const pending = weeklyDrivers({ current: { ...current, close_review: { VIX: "pending" } }, history });
  expect(pending.flips[0].unconfirmed).toBe(true);
  expect(pending.watch).toEqual(["ENERGY_STABILITY"]);
  const disputed = weeklyDrivers({ current, history: [{ ...history[0], close_review: { VIX: "differs" } }] });
  expect(disputed.flips[0].unconfirmed).toBe(true);
  expect(disputed.watch).toContain("VIX");
  expect(disputed.change).toEqual(result.change);
  expect(contribution(current, "ENERGY_STABILITY")).toBe("3.9% weight · 1.00 pts");
  expect(weeklyDrivers({ current, history: [] }).comparable).toBe(false);
});
