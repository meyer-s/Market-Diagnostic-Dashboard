import { describe, expect, it } from "vitest";

import {
  buildSnapshots, calculateResearch, exampleClosures, goldPairs, inferStart, makeExample,
  moveWeights, parseMarketCsv, rateAxis, type RateFix,
} from "./model";

const fixtures = (session: string, effr = 4): RateFix[] => [
  { date: session, effr, low: effr - 0.125, high: effr + 0.125 },
];

describe("Fed Rate Path model", () => {
  it("reproduces the CME September 2022 anchor and 50/75 bp probability split", () => {
    const start = inferStart(100 - 97.4475, 100 - 96.94, 21, 9);
    expect(start).toBeCloseTo(2.335);
    const outcomes = moveWeights((3.06 - start) * 100);
    expect(outcomes.map(([step]) => step * 25)).toEqual([50, 75]);
    expect(outcomes[1][1]).toBeCloseTo(0.90);
    expect(moveWeights(-12.5)).toEqual([[-1, 0.5], [0, 0.5]]);
    expect(moveWeights(-25)).toEqual([[-1, 1]]);
  });

  it("carries consecutive meeting months backward from a quoted full no-meeting month", () => {
    const date = "2026-02-10";
    const closes = [
      ["2026-02", 96],
      ["2026-03", 100 - (18 * 4 + 13 * 3.75) / 31],
      ["2026-04", 100 - (29 * 3.75 + 3.5) / 30],
      ["2026-05", 96.5],
    ] as const;
    const rows = closes.map(([instrument, close]) => ({ date, instrument, close }));
    const [entry] = buildSnapshots(rows, fixtures("2026-02-09"));
    expect(entry.snapshot?.meetings.map(({ date: meeting, midpoint }) => [meeting, midpoint])).toEqual([
      ["2026-03-18", 3.75], ["2026-04-29", 3.5],
    ]);
    expect(entry.snapshot?.meetings[1].outcomes).toEqual([{ low: 3.375, high: 3.625, probability: 1 }]);
    expect(entry.snapshot?.complete).toBe(false);
  });

  it("uses only published fixings and includes realized accrual in the current decision month", () => {
    const date = "2026-12-08";
    const close = 100 - (4.10 + 8 * 4 + 22 * 4.25) / 31;
    const [entry] = buildSnapshots([{ date, instrument: "2026-12", close }], [
      ...fixtures("2026-11-30"), ...fixtures("2026-12-01", 4.10), ...fixtures("2026-12-02"),
      ...fixtures("2026-12-07"), ...fixtures("2026-12-08", 9),
    ]);
    expect(entry.snapshot?.fix.date).toBe("2026-12-07");
    expect(entry.snapshot?.meetings[0].impliedEffr).toBeCloseTo(4.25);
  });

  it("excludes the 2027 strategy meeting and preserves distribution means", () => {
    const { rows, fixes } = makeExample();
    const history = buildSnapshots(rows, fixes);
    const snapshot = history.at(-1)?.snapshot;
    expect(snapshot?.complete).toBe(true);
    expect(snapshot?.meetings.some(({ date }) => date === "2027-10-27")).toBe(false);
    expect(snapshot?.meetings.some(({ date }) => date === "2027-11-17")).toBe(true);
    for (const meeting of snapshot?.meetings ?? []) {
      const mean = meeting.outcomes.reduce((sum, outcome) =>
        sum + ((outcome.low + outcome.high) / 2) * outcome.probability, 0);
      expect(mean).toBeCloseTo(meeting.midpoint);
      expect(meeting.outcomes.reduce((sum, outcome) => sum + outcome.probability, 0)).toBeCloseTo(1);
    }
    const research = calculateResearch(history, history.length - 1, exampleClosures);
    expect(research.beta).not.toBeNull();
    expect(research.standardError).toBeGreaterThan(0);
    expect(research.rSquared).toBeGreaterThanOrEqual(0);
    expect(research.day?.date).toBe("2027-11-17");
    expect(research.week).not.toBeNull();

    const missingDate = history.at(-2)?.date;
    const withGap = history.filter(({ date }) => date !== missingDate);
    expect(calculateResearch(withGap, withGap.length - 1, exampleClosures).day).toBeNull();
  });

  it("stops at a missing delivery month and rejects duplicate or invalid CSV values", () => {
    const { rows, fixes } = makeExample();
    const limited = rows.filter(({ instrument }) => instrument !== "2027-02");
    const snapshot = buildSnapshots(limited, fixes).at(-1)?.snapshot;
    expect(snapshot?.contracts.at(-1)?.month).toBe("2027-01");
    expect(snapshot?.complete).toBe(false);
    const csv = "date,instrument,close\n2026-12-08,2026-12,95.9375";
    expect(parseMarketCsv(csv)).toEqual([{ date: "2026-12-08", instrument: "2026-12", close: 95.9375 }]);
    expect(() => parseMarketCsv(csv + "\n2026-12-08,2026-12,95.9375")).toThrow(/row 3/);
    expect(() => parseMarketCsv(csv.replace("12-08", "02-30"))).toThrow(/row 2/);
  });

  it("ends the sample before the decision and offers hikes, pauses and a funding residual", () => {
    const hike = makeExample("hikes");
    const easing = makeExample("easing");
    const flat = makeExample("flat");
    expect(hike.rows.some(({ date }) => date === "2026-11-26")).toBe(false);
    expect(hike.rows.at(-1)?.date).toBe("2026-12-08");
    const hikePath = buildSnapshots(hike.rows, hike.fixes).at(-1)?.snapshot;
    const easingPath = buildSnapshots(easing.rows, easing.fixes).at(-1)?.snapshot;
    const flatPath = buildSnapshots(flat.rows, flat.fixes).at(-1)?.snapshot;
    expect(hikePath?.meetings.at(-1)?.midpoint).toBeGreaterThan(4.125);
    expect(easingPath?.meetings.at(-1)?.midpoint).toBeLessThan(4.125);
    expect(flatPath?.meetings.at(-1)?.midpoint).toBeCloseTo(4.125);
    expect(flatPath?.contracts.some(({ residualBp }) => Math.abs(residualBp ?? 0) > 0.5)).toBe(true);
    expect(rateAxis([3.27, 4.12])).toEqual({ domain: [3.25, 4.25], ticks: [3.25, 3.5, 3.75, 4, 4.25] });
  });

  it("rebases a completed decision-day snapshot on the announced target without using a future EFFR fix", () => {
    const example = makeExample("hikes");
    const date = "2026-12-09";
    const rows = example.rows.filter((row) => row.date === "2026-12-08").map((row) => ({ ...row, date }));
    const official = example.fixes.map(({ date: day }) => ({ date: day, low: 3.75, high: 4, effr: 3.89 }));
    const decision = { date, effective_date: "2026-12-10", low: 4, high: 4.25, source: "https://www.federalreserve.gov/" };
    const snapshot = buildSnapshots(rows, official, decision)[0].snapshot;
    expect(snapshot?.target).toEqual({ low: 4, high: 4.25 });
    expect(snapshot?.fix.date).toBe("2026-12-08");
    expect(snapshot?.startingEffr).toBeCloseTo(4.14);
    expect(snapshot?.meetings[0]?.date).toBe("2027-01-27");
    expect(buildSnapshots(rows, official)[0].snapshot).toBeNull();
  });

  it("pairs a decision-day ZQ move with the next GC return once and respects the selected date", () => {
    const { rows, fixes } = makeExample();
    const template = buildSnapshots(rows, fixes).at(-1)?.snapshot!;
    const dates = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"];
    const history = dates.map((date, i) => ({
      date,
      snapshot: {
        ...template, date, gold: [100, 101, 102, 105, 107][i],
        meetings: [{ ...template.meetings[1], midpoint: 4 + i / 10 }],
      },
    }));
    const pairs = goldPairs(history, 4, exampleClosures);
    expect(pairs.map(({ date, goldDate }) => [date, goldDate])).toEqual([
      ["2026-12-08", "2026-12-08"], ["2026-12-09", "2026-12-10"], ["2026-12-11", "2026-12-11"],
    ]);
    expect(pairs[1].y).toBeCloseTo(Math.log(105 / 102) * 100);
    expect(goldPairs(history, 2, exampleClosures).map(({ date }) => date)).toEqual(["2026-12-08"]);
    expect(goldPairs(history.filter(({ date }) => date !== "2026-12-10"), 3, exampleClosures)
      .some(({ date }) => date === "2026-12-09")).toBe(false);
  });

  it("rejects import rows before their settlement and on Thanksgiving", () => {
    const clock = { trade_date: "2026-12-09", settled_through: "2026-12-08", closed_sessions: ["2026-11-26"] };
    const header = "date,instrument,close\n";
    expect(() => parseMarketCsv(header + "2026-12-09,2026-12,95.8", clock)).toThrow(/last eligible settlement/);
    expect(() => parseMarketCsv(header + "2026-11-26,2026-12,95.8", clock)).toThrow(/without a scheduled settlement/);
  });
});
