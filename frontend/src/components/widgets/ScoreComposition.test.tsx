import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ModelDay } from "../../utils/systemHistory";
import ScoreComposition from "./ScoreComposition";

afterEach(cleanup);

const start = {
  timestamp: "2026-12-30T23:59:59",
  composite_score: 42.1,
  contributions: { SPY: 20.03, UNRATE: 22.03 },
  total_count: 2,
};
const end = {
  ...start,
  timestamp: "2026-12-31T23:59:59",
  composite_score: 44,
  contributions: { SPY: 19, UNRATE: 25 },
  close_review: { VIX: "pending" as const },
};

describe("Daily score layers", () => {
  it("uses dated points, keeps the published line and lets readers isolate a family or return to zones", () => {
    const { container } = render(<ScoreComposition history={[start, end]}>Thresholds</ScoreComposition>);
    const chart = screen.getByRole("slider");
    expect(container.querySelectorAll("path[data-input]")).toHaveLength(2);
    expect(container.querySelector('[data-input="SPY"]')?.getAttribute("d")).toContain("L100,44L100,25");
    expect(screen.getByText(/VIX pending/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Economy" }));
    expect(screen.getByText("25.00 pts")).toBeDefined();
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(chart.getAttribute("aria-valuetext")).toBe("2026-12-30, 42.1, Unemployment 22.03");
    expect(screen.getByText("22.03 pts")).toBeDefined();
    expect(screen.queryByText(/VIX pending/)).toBeNull();
    fireEvent.keyDown(chart, { key: "End" });
    expect(screen.getByText("25.00 pts")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Zones" }));
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getByText("Thresholds")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Components" }));
    expect(screen.getByRole("slider")).toBeDefined();
  });

  const invalid: Partial<ModelDay>[] = [
    { contributions: undefined },
    { contributions: { SPY: 44 } },
    { contributions: { SPY: 44, UNRATE: NaN } },
    { contributions: { SPY: 45, UNRATE: -1 } },
    { composite_score: 49 },
    { composite_score: null },
    { timestamp: "2027-01-02" },
  ];
  it.each(invalid)("retains zones if there is no pair of consecutive verified contributions %j", patch => {
    render(<ScoreComposition history={[start, { ...end, ...patch }]}>Thresholds</ScoreComposition>);
    expect(screen.getByText("Thresholds")).toBeDefined();
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("leaves a gap if an intermediate breakdown is absent and supports new inputs", () => {
    const missing = { timestamp: "2027-01-01", composite_score: 50 };
    const next = { timestamp: "2027-01-02", composite_score: 47, contributions: { FUTURE: 47 }, total_count: 1 };
    const { container } = render(<ScoreComposition history={[start, end, missing, next,
      { ...next, timestamp: "2027-01-03" }]}>Thresholds</ScoreComposition>);
    expect(container.querySelector('[data-input="FUTURE"]')?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Other" }));
    expect(screen.getByText("47.00 pts")).toBeDefined();
    fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowLeft" });
    fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowLeft" });
    expect(screen.getByText("Breakdown unavailable")).toBeDefined();
    expect(screen.getByText("—")).toBeDefined();
  });
});
