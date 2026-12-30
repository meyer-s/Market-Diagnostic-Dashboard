import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ExchangeHistory, { ExchangePanels, type ExchangeReport } from "./ExchangeHistory";

const api = vi.hoisted(() => vi.fn());
vi.mock("../hooks/useApi", () => ({ useApi: api }));
vi.mock("recharts", () => {
  const Empty = () => null;
  return {
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    ComposedChart: ({ data, "aria-label": label }: { data: unknown; "aria-label": string }) =>
      <output aria-label={label}>{JSON.stringify(data)}</output>,
    CartesianGrid: Empty, Tooltip: Empty, Line: Empty, Bar: Empty, XAxis: Empty, YAxis: Empty,
  };
});

const date = "2026-12-29";
const example: ExchangeReport = {
  sessions: ["2026-12-24", "2026-12-28", date],
  window_days: 90,
  issues: {
    checked_at: "2026-12-30T15:00:00Z", latest: "2026-12-28", stale: false, sessions_behind: 1,
    history: [
      { date: "2026-12-24", gap: "volume_mismatch" },
      { date: "2026-12-28", advancing: 2020, declining: 2111, unchanged: 0 },
    ],
  },
  venues: {
    checked_at: "2026-12-30T15:00:00Z", latest: date, stale: false, sessions_behind: 0,
    history: [{ date, american: 101000, nyse: 900000, nasdaq: 700000 }],
  },
};

afterEach(cleanup);

describe("exchange reports", () => {
  it("keeps the issue date separate from venue dates, preserving gaps and genuine zeros", () => {
    render(<ExchangePanels data={example} />);
    const panel = within(screen.getByRole("region", { name: "Nasdaq listed issues" }));
    expect(panel.getByText("2026-12-28 · Net advances -91")).toBeDefined();
    expect(panel.getByText("0")).toBeDefined();
    expect(panel.getByText(/1 session behind/)).toBeDefined();
    const chart = panel.getByLabelText(/Daily Nasdaq advancing/);
    expect(JSON.parse(chart.textContent!)[0].net).toBeNull();
    fireEvent.click(panel.getByText("1 withheld session"));
    expect(panel.getByText("2026-12-24 · Volume or trade count mismatch")).toBeDefined();
    fireEvent.click(screen.getByText(/Daily figures and verification/));
    expect(screen.getByRole("rowheader", { name: date })).toBeDefined();
  });

  it("switches only the trading venue and labels stale reports", () => {
    render(<ExchangePanels data={{ ...example, venues: { ...example.venues, stale: true } }} />);
    expect(screen.getByText(/Historical only/)).toBeDefined();
    for (const [name, value] of [["NYSE American", "101,000"], ["Nasdaq", "700,000"], ["NYSE", "900,000"]]) {
      const button = screen.getByRole("button", { name });
      fireEvent.click(button);
      expect(button.getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByText(value + " shares")).toBeDefined();
      expect(screen.getByLabelText(name + " daily executed share volume")).toBeDefined();
    }
  });

  it("does not display a prior window in place of a missing one", () => {
    const refetch = vi.fn();
    api.mockReturnValue({ data: example, loading: false, error: null, refetch });
    render(<ExchangeHistory days={365} />);
    expect(screen.queryByText("Nasdaq advances & declines")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry reports" }));
    expect(refetch).toHaveBeenCalledOnce();
  });
});
