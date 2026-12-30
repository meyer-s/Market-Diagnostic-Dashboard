import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fixture from "./fixtures/metals-review.json";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PreciousMetalsDiagnostic from "../PreciousMetalsDiagnostic";
const { useApiMock } = vi.hoisted(() => ({ useApiMock: vi.fn() }));
vi.mock("../../hooks/useApi", () => ({ useApi: useApiMock }));
vi.mock("../../components/widgets/OptionsStructureMap", () => ({ OptionsStructureMap: () => <div>Structure chart</div> }));
const refresh = vi.fn();
const refreshContext = vi.fn();
const refreshQuality = vi.fn();
let foreground = true;
beforeEach(() => {
  vi.useFakeTimers(); foreground = true; refresh.mockClear(); refreshContext.mockClear(); refreshQuality.mockClear();
  vi.spyOn(document, "hasFocus").mockImplementation(() => foreground);
  useApiMock.mockImplementation((endpoint: string) => ({ data: endpoint.endsWith("/regime") ? fixture.regime : endpoint.endsWith("projections/latest") ? fixture.projections : null, loading: false, error: null, refetch: endpoint.endsWith("projections/context") ? refreshContext : endpoint.endsWith("/options-quality") ? refreshQuality : refresh }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });
describe("Metals diagnostic data and updates", () => {
  it("continues automatic checks at a lower frequency out of focus", () => {
    render(<PreciousMetalsDiagnostic />);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(refresh).toHaveBeenCalledTimes(5);
    foreground = false; act(() => { window.dispatchEvent(new Event("blur")); vi.advanceTimersByTime(299_999); });
    expect(refresh).toHaveBeenCalledTimes(5);
    act(() => { vi.advanceTimersByTime(1); });
    expect(refresh).toHaveBeenCalledTimes(10);
    expect(refreshContext).toHaveBeenCalledTimes(1);
    expect(refreshQuality).toHaveBeenCalledTimes(1);
  });
  it("shows macro dates, ETF positioning and metal-specific sensitivity beside the scores", () => {
    const baseline = useApiMock.getMockImplementation()!;
    const fresh = { status: "fresh", as_of: "2026-12-01" };
    useApiMock.mockImplementation((endpoint: string) => {
      if (!endpoint.endsWith("projections/context")) return baseline(endpoint);
      return {
        loading: false, error: null, refetch: refreshContext,
        data: {
          status: "ready",
          macro: {
            growth: { ...fresh, as_of: "2026-10-01", value: -0.05, previous: 0.01 },
            real_yields: { ...fresh, value: 2.78, change_20: 14 },
            dollar: { ...fresh, value: null, change_20: null, status: "stale", as_of: "2026-11-10" },
          },
          gld: { ...fresh, holdings_change_20_pct: -0.86, estimated_shares_change_20_pct: -0.82 },
          metals: {
            AU: {
              price_structure: { ...fresh, volatility_ratio: 0.7, volatility_state: "compressing", range_break: "inside" },
              sensitivity: { as_of: "2026-11-27", real_yield_beta_pct_per_100bp: -6, dollar_beta_pct_per_1pct: -1.4, r_squared: 0.27 },
            },
          },
          gold_watch: "awaiting_evidence",
        },
      };
    });
    render(<PreciousMetalsDiagnostic />);
    const region = within(screen.getByRole("region", { name: "Macro, ETF activity & price structure" }));
    expect(region.getByText("Awaiting fresh evidence")).toBeTruthy();
    expect(region.getByText(/Oct 2026/)).toBeTruthy();
    expect(region.getByText(/Nov 10.*stale/)).toBeTruthy();
    expect(region.getByText("-0.82%")).toBeTruthy();
    expect(region.getByText(/Ounces held -0.86%/)).toBeTruthy();
    fireEvent.click(region.getByText("Rate sensitivity and consolidation by metal"));
    const gold = within(region.getByRole("row", { name: /^Gold/ }));
    expect(gold.getByText("-6.0%")).toBeTruthy();
    expect(gold.getByText("Compressing · 0.70×")).toBeTruthy();
  });

  it("describes broad weakness when no metal has positive momentum", () => {
    render(<PreciousMetalsDiagnostic />);
    expect(screen.getAllByText(/None of the 6 tracked metals has positive momentum/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/points to broader participation/)).toBeNull();
    expect(screen.getByText(/60% moving-average trend and 40% directional momentum/)).toBeTruthy();
  });
  it("keeps existing observations visible during an automatic refresh", () => {
    useApiMock.mockImplementation((endpoint: string) => ({ data: endpoint.endsWith("/regime") ? fixture.regime : endpoint.endsWith("projections/latest") ? fixture.projections : null, loading: true, error: null, refetch: refresh }));
    render(<PreciousMetalsDiagnostic />);
    expect(screen.getByRole("heading", {name:"Winners & Losers Right Now"})).toBeTruthy();
  });
  it("distinguishes a high partial monetary score from broad confirmation", () => {
    const regime = structuredClone(fixture.regime);
    Object.assign(regime.price_anchors, {monetary_hedge_strength: 96, monetary_hedge_available_components: 1, monetary_hedge_total_components: 3});
    Object.assign(regime.cb_context, {coverage: {latest_reporting_countries: 54, prior_year_reporting_countries: 101, matched_yoy_countries: 53, scope: "Reporting sample, not all central banks."}});
    useApiMock.mockImplementation((endpoint: string) => ({data: endpoint.endsWith("/regime") ? regime : endpoint.endsWith("projections/latest") ? fixture.projections : null, loading: false, error: null, refetch: refresh}));
    render(<PreciousMetalsDiagnostic />);
    expect(screen.getByText(/Monetary context is incomplete/)).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", {name: "Deep Dive"}));
    const card = screen.getByRole("heading", {name: "Monetary Context"}).closest(".primary-card") as HTMLElement;
    expect(within(card).getByText("96").className).toContain("text-amber-300");
    expect(within(card).getByText(/1\/3 inputs available; partial estimate/)).toBeTruthy();
    expect(screen.getByText(/54 countries in the latest snapshot/)).toBeTruthy();
    expect(screen.getByText(/Positive = real rates below/)).toBeTruthy();
    expect(screen.queryByText(/floor under price/)).toBeNull();
  });
});
