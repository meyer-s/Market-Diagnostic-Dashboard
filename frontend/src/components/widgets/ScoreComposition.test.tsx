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

describe("Daily score views", () => {
  function showBars() {
    fireEvent.click(screen.getByRole("button", { name: "Components" }));
  }

  it("defaults to Trend, shows daily stacked bars with the published line and switches back", () => {
    const { container } = render(<ScoreComposition history={[start, end]}>Thresholds</ScoreComposition>);
    expect(screen.getByRole("button", { name: "Trend" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Thresholds")).toBeDefined();
    expect(screen.queryByRole("slider")).toBeNull();
    showBars();
    const chart = screen.getByRole("slider");
    expect(container.querySelectorAll("path[data-input]")).toHaveLength(2);
    expect(container.querySelector('[data-input="SPY"]')?.getAttribute("d")).toContain(",25h0.84v19h-0.84Z");
    expect(container.querySelector('path[fill="none"]')?.getAttribute("d")).toBe("M0.5,42.1L1.5,44");
    expect(screen.getByText(/VIX pending/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Economy" }));
    expect(screen.getByText("25.00 pts")).toBeDefined();
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(chart.getAttribute("aria-valuetext")).toBe("2026-12-30, 42.1, Unemployment 22.03");
    expect(screen.getByText("22.03 pts")).toBeDefined();
    expect(screen.queryByText(/VIX pending/)).toBeNull();
    fireEvent.keyDown(chart, { key: "End" });
    expect(screen.getByText("25.00 pts")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Trend" }));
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
  it.each(invalid)("retains Trend if there is no pair of consecutive verified contributions %j", patch => {
    render(<ScoreComposition history={[start, { ...end, ...patch }]}>Thresholds</ScoreComposition>);
    expect(screen.queryByRole("button", { name: "Components" })).toBeNull();
    expect(screen.getByText("Thresholds")).toBeDefined();
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("uses gapless calendar slots on long windows and never joins across a missing date", () => {
    const { container } = render(<ScoreComposition history={[
      { ...start, timestamp: "2026-01-01" }, start, end,
    ]}>Thresholds</ScoreComposition>);
    showBars();
    expect(container.querySelector('[data-input="SPY"]')?.getAttribute("d")).toBe(
      "M0,22.03h1v20.03h-1ZM363,22.03h1v20.03h-1ZM364,25h1v19h-1Z"
    );
    expect(container.querySelector('path[fill="none"]')?.getAttribute("d")).toBe("M0.5,42.1M363.5,42.1L364.5,44");
  });

  it("leaves a gap if an intermediate breakdown is absent and supports new inputs", () => {
    const missing = { timestamp: "2027-01-01", composite_score: 50 };
    const next = { timestamp: "2027-01-02", composite_score: 47, contributions: { FUTURE: 47 }, total_count: 1 };
    const { container } = render(<ScoreComposition history={[start, end, missing, next,
      { ...next, timestamp: "2027-01-03" }]}>Thresholds</ScoreComposition>);
    showBars();
    expect(container.querySelector('[data-input="FUTURE"]')?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Other" }));
    expect(screen.getByText("47.00 pts")).toBeDefined();
    fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowLeft" });
    fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowLeft" });
    expect(screen.getByText("Breakdown unavailable")).toBeDefined();
    expect(screen.getByText("—")).toBeDefined();
  });
});
