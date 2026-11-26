import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DayShapeMeasurements from "./DayShapeMeasurements";

const model = {
  representation: "detrended_shape",
  model: "kmeans-4",
  algorithm: "kmeans",
  clusters: 4,
  test_assigned: 1,
  validation_stability: 0.81,
  validation_joint_coverage: 1,
  reproduced: true,
  stable: true,
  tree_accuracy: 0.65,
  silhouette: 0.2,
  test_agreement: { ari_all: 0.5, ari_assigned: 0.5, joint_coverage: 1 },
  prototypes: [],
};
const payload = {
  schema_version: 1,
  status: "complete",
  snapshot: "frozen",
  plan_sha256: "plan",
  cohorts: [
    {
      id: "expanded60",
      coverage: {
        tickers: 60,
        sessions: 28000,
        dates: 470,
        test_sessions: 5100,
      },
      results: [
        model,
        {
          ...model,
          model: "hdbscan",
          reproduced: false,
          algorithm: "hdbscan",
          clusters: 0,
          test_assigned: 0,
          test_agreement: { ari_all: 1, ari_assigned: null, joint_coverage: 0 },
        },
      ],
      comparisons: [
        {
          model: "detrended_shape/kmeans-4",
          target: "range",
          baseline: "recency",
          improvement: -4.25,
          lower95: -7,
          upper95: -1,
          simultaneous_lower95: -9.5,
          simultaneous_upper95: 1.0,
          operational_coverage: 0.9,
        },
      ],
    },
  ],
  verification: {
    cohorts: {
      expanded60: {
        density_context_diagnostic: {
          crossing_only_assigned_accuracy: 1,
          assigned_test_rows: 3799,
        },
      },
    },
  },
  measurements: [
    {
      symbol: "AAPL",
      date: "2026-11-25",
      efficiency: 0.42,
      crossings: 2,
      big_move_time: 0.5,
      relative_range: 1.2,
      gap_pct: 0.1,
      raw_path: [0, 0.1, 0.2, 0.3, 0.4, 0.3, 0.4, 0.42],
      detrended_path: [0, 0.04, 0.08, 0.12, 0.16, 0, 0.04, 0],
    },
  ],
  latest: {},
  detrended_control: {
    selection: { k: 2 },
    description: { matched_agreement: 0.983 },
  },
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("Day-shape variants", () => {
  it("shows continuous measurements before the collapsed passing explorer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => payload }),
    );
    render(<DayShapeMeasurements symbol="AAPL" />);
    await screen.findByRole("heading", {
      name: "Completed-session measurements",
    });
    expect(screen.getByText("0.42")).toBeTruthy();
    expect(screen.getByText("1.20×")).toBeTruthy();
    expect(
      screen.getByLabelText("Shape inputs").getAttribute("value"),
    ).toBeNull();
    expect(
      (screen.getByLabelText("Shape inputs") as HTMLSelectElement).value,
    ).toBe("detrended_shape");
    expect(
      screen.getByText("Optional day-shape explorer").closest("details")?.open,
    ).toBe(false);
    fireEvent.click(screen.getByText("Optional day-shape explorer"));
    expect(
      screen
        .getByRole("button", { name: "KMeans · 4" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });
  it("preserves missing ticker coverage without showing another ticker's readings", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => payload }));
    render(<DayShapeMeasurements symbol="NOHISTORY" />);
    expect(await screen.findByText(/NOHISTORY has no completed-session measurements/)).toBeTruthy();
    expect(screen.queryByText("0.42")).toBeNull();
  });

  it("preserves unfavorable error signs and simultaneous uncertainty", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => payload }),
    );
    render(<DayShapeMeasurements symbol="AAPL" />);
    await screen.findByText("Completed server experiment · 60 tickers");
    fireEvent.click(screen.getByText("Optional day-shape explorer"));
    fireEvent.click(
      screen.getByText("Next-day range comparison and research record"),
    );
    expect(screen.getByText("-4.25%")).toBeTruthy();
    expect(screen.getByText("-9.50% to +1.00%")).toBeTruthy();
    expect(screen.getByText("90.0%")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Shape inputs" })).toBeTruthy();
  });
  it("does not turn all-noise density output into a successful type", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => payload }),
    );
    render(<DayShapeMeasurements symbol="AAPL" />);
    await screen.findByText("Completed server experiment · 60 tickers");
    fireEvent.click(screen.getByText("Optional day-shape explorer"));
    fireEvent.click(screen.getByRole("button", { name: "HDBSCAN" }));
    expect(screen.getByText(/HDBSCAN found no supported groups/)).toBeTruthy();
    expect(screen.getByText("Undefined")).toBeTruthy();

    expect(screen.getAllByText("Below threshold")).toHaveLength(1);
  });
  it("can retry a missing comparison publication", async () => {
    const publication = vi.fn().mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ ok: true, json: async () => payload });
    vi.stubGlobal("fetch", (url: string) => url.startsWith("/day-shapes-data/")
      ? publication() : Promise.resolve({ ok: true, json: async () => ({ symbol: "AAPL", measurement: null }) }));
    render(<DayShapeMeasurements symbol="AAPL" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry comparison" }),
    );
    expect(
      await screen.findByText("Completed server experiment · 60 tickers"),
    ).toBeTruthy();
  });
});
