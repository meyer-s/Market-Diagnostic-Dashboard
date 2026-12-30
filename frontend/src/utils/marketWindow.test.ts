import { expect, it } from "vitest";
import { chartDates, marketWindow } from "./marketWindow";

it("counts calendar days through the UTC publication even with gaps and a leap day", () => {
  const points = ["2024-02-28", "2024-02-29", "2024-03-04", "2024-03-05"].map(date => ({ date }));
  const selected = marketWindow("2024-03-04T00:01:00Z", 5)(points);
  expect(selected).toEqual(points.slice(1, 3));
  expect(chartDates(selected)).toContain("2024-02-29 – 2024-03-04");
  expect(marketWindow(undefined, 90)(points)).toEqual([]);
});

it("retains the exact common dates while switching calendar windows", () => {
  const points = Array.from({ length: 366 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), value: i,
  }));
  const asOf = "2027-01-01T06:00:00Z";
  const all = marketWindow(asOf, 365)(points);
  expect(all).toHaveLength(365);
  expect(marketWindow(asOf, 90)(points)).toEqual(all.slice(-90));
});

it("rebases each comparison at its own first valid date without touching the source", () => {
  const points = [
    { date: "2026-11-06", x: 90, y: 72 },
    { date: "2026-11-09", x: 120, y: null },
    { date: "2026-11-10", x: 90, y: 80 },
  ];
  const rows = marketWindow("2026-11-10", 3)(points, true);
  expect(rows.map(p => [p.x, p.y])).toEqual([[100, null], [75, 100]]);
  expect(points[1].x).toBe(120);
});
