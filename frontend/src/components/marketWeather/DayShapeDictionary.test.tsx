import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  act,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import DayShapeDictionary, { DayShapeArchive } from "./DayShapeDictionary";

vi.mock("./DayShapeMeasurements", () => ({ default: () => null }));

vi.mock("recharts", () => {
  const box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    CartesianGrid: box,
    ComposedChart: box,
    Legend: box,
    Line: box,
    ReferenceLine: box,
    ResponsiveContainer: box,
    Tooltip: box,
    XAxis: box,
    YAxis: box,
  };
});

const session = {
  date: "2026-11-25",
  type: 1,
  path: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7],
  gap_pct: -0.2,
  range_pct: 1.2,
  realized_volatility_pct: 0.8,
};
const older = { ...session, date: "2026-11-24", type: 2 };
const payload = {
  schema_version: 1,
  version: "day-shapes-pca-v0.1",
  publication_id: "publication-one",
  model_snapshot: "e8fcd029efb74c15",
  input_snapshot: "input-one",
  model_sha256: "model-hash",
  plan_sha256: "plan-hash",
  expected_session_date: "2026-11-25",
  published_at: "2026-11-26T00:00:00Z",
  tickers: [
    {
      symbol: "AAPL",
      latest: session,
      sessions: [{ ...older, date: "2026-10-30" }, older, session],
      stale: false,
    },
    { symbol: "MSFT", latest: older, sessions: [older], stale: true },
  ],
  types: [
    {
      id: 1,
      name: "Upward path",
      mean_path: session.path,
      frequency: 0.48,
      test_sessions: 327,
    },
    {
      id: 2,
      name: "Downward path",
      mean_path: session.path,
      frequency: 0.52,
      test_sessions: 361,
    },
  ],
  evaluation: {
    start: "2026-07-27",
    end: "2026-11-24",
    description: {
      matched_agreement: 0.997,
      adjusted_rand: 0.988,
      tree_accuracy: 0.898,
      tree_balanced_accuracy: 0.898,
      reproduced: true,
      test_dates: 86,
      test_sessions: 688,
    },
    comparisons: [
      {
        target: "range",
        baseline: "recency",
        improvement: -4,
        lower95: -7.8,
        upper95: -0.4,
        inconclusive: false,
        funds_improved: 1,
        funds: 8,
      },
      {
        target: "range",
        baseline: "age",
        improvement: 0.7,
        lower95: -0.6,
        upper95: 1.9,
        inconclusive: true,
        funds_improved: 5,
        funds: 8,
      },
    ],
    persistence: {
      repeat_rate: 0.485,
      chance_rate: 0.509,
      excess: -0.024,
      interval: [-0.069, 0.011],
    },
  },
  transitions: [
    { symbol: "AAPL", type: 1, next_type: 2, count: 4, probability: 0.5 },
  ],
  lineage: {
    interpretation: "Experimental intraday extension.",
    stages: [
      {
        id: "recency-audit",
        name: "Recency audit",
        change: "Compare historical references.",
        evidence: "Recent history performed better.",
      },
    ],
  },
};

function openPage() {
  return render(
    <MemoryRouter>
      <DayShapeArchive />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Day-shape Forms", () => {
  it("leads with the current measurements and defers all old Up/Down results", () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    render(
      <MemoryRouter>
        <DayShapeDictionary symbol="AAPL" />
      </MemoryRouter>,
    );
    expect(
      screen.getByRole("heading", { name: "Day shapes" }),
    ).toBeTruthy();
    expect(screen.queryByText("Original hourly study · v0.1")).toBeNull();
    expect(screen.queryByText("AAPL · Upward path")).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("shows higher forecast error with the correct sign and retains inconclusive evidence", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => payload }),
    );
    openPage();
    await screen.findByRole("heading", {
      name: "Original hourly study · v0.1",
    });
    expect(screen.getAllByText("+4.00%").length).toBeGreaterThan(0);
    expect(screen.getByText("+0.40% to +7.80%")).toBeTruthy();
    expect(screen.getByText("Higher error")).toBeTruthy();
    expect(screen.getByText("Inconclusive")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Publication log" })
        .getAttribute("href"),
    ).toBe("/day-shapes-data/publication-log.json");
  });

  it("switches completed sessions and flags stale ticker coverage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => payload }),
    );
    openPage();
    await screen.findByRole("heading", { name: "AAPL · Upward path" });
    expect(screen.getByRole("combobox", { name: "Ticker" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Session" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Session"), {
      target: { value: "2026-11-24" },
    });
    expect(
      screen.getByRole("heading", { name: "AAPL · Downward path" }),
    ).toBeTruthy();
    const october = screen.getByText("October 2026", { selector: "summary" });
    expect(october.closest("details")?.open).toBe(false);
    fireEvent.click(october);
    fireEvent.click(screen.getByRole("button", { name: "AAPL, 2026-10-30, type 2" }));
    expect((screen.getByLabelText("Session") as HTMLSelectElement).value).toBe("2026-10-30");
    expect(screen.getByText("November 2026", { selector: "summary" }).closest("details")?.open).toBe(false);
    fireEvent.change(screen.getByLabelText("Ticker"), {
      target: { value: "MSFT" },
    });
    expect(
      screen.getByRole("heading", { name: "MSFT hourly coverage is behind" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "MSFT · Downward path" }),
    ).toBeTruthy();
  });

  it("recovers from an unavailable publication through the normal retry control", async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValue({ ok: true, json: async () => payload });
    vi.stubGlobal("fetch", fetcher);
    openPage();
    await screen.findByRole("heading", {
      name: "Day-shape results unavailable",
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("heading", {
      name: "Original hourly study · v0.1",
    });
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  });

  it("shows an error when the publication request reaches its deadline", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url, options: RequestInit) =>
          new Promise((_resolve, reject) => {
            options.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      ),
    );
    openPage();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_001);
    });
    expect(
      screen.getByRole("heading", { name: "Day-shape results unavailable" }),
    ).toBeTruthy();
  });
});
