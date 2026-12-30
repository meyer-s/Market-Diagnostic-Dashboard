// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GoldPin, GoldOptionsCheck } from "./GoldRead";
import { goldEvidence } from "./MetalScoreContext";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("../../hooks/useApi", () => ({ useApi: api }));
afterEach(cleanup);

it("pins gold even when a different metal leads and uses the metals classifier", () => {
  api.mockImplementation((path: string) => ({ data: path.endsWith("/regime")
    ? { regime: { overall_regime: "INFLATION_HEDGE", gold_bias: "NEUTRAL" } }
    : { projections: [{ metal: "PT", current_price: 10 }, { metal: "AU", current_price: 3100 }] } }));
  render(<GoldPin />);
  expect(screen.getByText(/INFLATION HEDGE/)).toBeTruthy();
  expect(screen.getByText(/3100.00/)).toBeTruthy();
  expect(screen.getByRole("link").getAttribute("href")).toBe("/metals-indicators");
});

it("does not present an expired chain check as usable", () => {
  api.mockReturnValue({ data: { status: "usable", checked_at: "2000-01-01T00:00:00Z" } });
  render(<GoldOptionsCheck />);
  expect(screen.getByText(/No recent verified chain/)).toBeTruthy();
});

it("separates headwinds from support and excludes missing and stale inputs", () => {
  const fresh = { status: "fresh" as const, as_of: "2026-12-28" };
  const result = goldEvidence({
    status: "ready", gold_watch: "mixed", metals: {},
    macro: { dollar: { ...fresh, value: 120, change_20: 1 },
      growth: { ...fresh, value: 1, previous: 0 },
      real_yields: { ...fresh, status: "stale", value: 2, change_20: 3 } },
    gld: { ...fresh, holdings_change_20_pct: 0.5, estimated_shares_change_20_pct: null },
  });
  expect(result.opposing[0]).toContain("Broad dollar");
  expect(result.supporting[0]).toContain("GLD ounces");
  expect(result.absent).toEqual(["10-year real yield", "Gold range"]);
});

it("labels Yahoo retrieval separately when the closing feed is unavailable", () => {
  api.mockReturnValue({ data: { status: "unusable", source: "yahoo_option_chain", checked_at: new Date().toISOString(),
    retrieved_at: "2026-12-30T17:00:00Z", missing_time: true, closing_quote_issue: "gateway_unavailable" } });
  render(<GoldOptionsCheck />);
  const text = screen.getByRole("status").textContent;
  expect(text).toContain("Unavailable for pricing");
  expect(text).toContain("IBKR was unavailable");
  expect(text).toContain("Yahoo retrieved Dec 30, 12:00:00 PM ET");
  expect(text).not.toContain("Oldest contributing");
});

it("identifies the dated close and oldest quote when timing passes", () => {
  api.mockReturnValue({ data: { status: "usable", source: "ibkr_historical_bid_ask_option_chain",
    session: "2026-12-24", checked_at: new Date().toISOString(), observed_at: "2026-12-24T17:59:00Z" } });
  render(<GoldOptionsCheck />);
  expect(screen.getByRole("status").textContent).toContain("Oldest contributing bid/ask Dec 24, 12:59:00 PM ET");
});
