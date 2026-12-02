import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import PositionEarningsPricing from "./PositionEarningsPricing";
import { apiFetch } from "../../utils/apiUtils";

vi.mock("../../utils/apiUtils", () => ({ apiFetch: vi.fn() }));

const listed = {
  status: "covers_event",
  event: { date: "2026-12-09", timing: "after_close", source: "Nasdaq earnings calendar", status: "listed" },
  position_days_after_earnings: 9,
};

describe("Position earnings pricing", () => {
  it("checks prices on demand and keeps the quote and observed history distinct", async () => {
    const fetch = vi.mocked(apiFetch);
    fetch.mockReset();
    fetch.mockResolvedValueOnce(listed).mockResolvedValueOnce({
      ...listed,
      pricing: {
        expiry: "2026-12-11", strike: 100, move_pct: 6, premium_per_share: 6,
        bid_pct: 5.8, ask_pct: 6.2, source: "ibkr", quote_source: "delayed",
        snapshot_retrieved_at: "2026-12-02T18:00:00Z",
      },
      history: {
        reports_checked: 4, basis: "two_session_window", median_absolute_move_pct: 4.5,
        moves: [
          { report_date: "2026-09-01", fiscal_period: "Jul 2026", move_pct: 3 },
          { report_date: "2026-06-01", fiscal_period: "Apr 2026", move_pct: -4.5 },
          { report_date: "2026-03-01", fiscal_period: "Jan 2026", move_pct: 5 },
        ],
      },
    });
    render(<PositionEarningsPricing positionId={11} />);
    const check = await screen.findByRole("button", { name: "Check priced move" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/expires 9 calendar days after earnings/)).toBeTruthy();
    fireEvent.click(check);
    expect(await screen.findByText("±6.0% implied through Dec 11, 2026")).toBeTruthy();
    expect(screen.getByText(/4.5% median absolute two-session move \(3 of 4 reports\)/)).toBeTruthy();
    expect(fetch.mock.calls[1][0]).toBe("/secret/options/positions/11/earnings-pricing?include_pricing=true");
  });

  it("shows expiry conflict without offering a straddle check", async () => {
    const fetch = vi.mocked(apiFetch);
    fetch.mockReset();
    fetch.mockResolvedValueOnce({ ...listed, status: "expires_before", position_days_after_earnings: undefined });
    render(<PositionEarningsPricing positionId={12} />);
    expect(await screen.findByText("This position expires before the release.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check priced move" })).toBeNull();
  });
});
