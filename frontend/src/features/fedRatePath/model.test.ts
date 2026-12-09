import { describe, expect, it } from "vitest";

import { buildSnapshots, calculateResearch, inferStart, makeExample, moveWeights, parseMarketCsv, type RateFix } from "./model";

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
    const research = calculateResearch(history, fixes, history.length - 1);
    expect(research.beta).not.toBeNull();
    expect(research.day?.date).toBe("2027-11-17");
    expect(research.week).not.toBeNull();

    const missingDate = history.at(-2)?.date;
    const withGap = history.filter(({ date }) => date !== missingDate);
    expect(calculateResearch(withGap, fixes, withGap.length - 1).day).toBeNull();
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
});
