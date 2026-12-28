import { expect, it } from "vitest";
import { priorSpot } from "./utils/energyDates";
import { intervalCoverage } from "./utils/intradayCoverage";
import { calendarDte, displayLosses } from "./utils/optionDisclosure";
import { basisPoints, billions, observationLabel, observationHistory } from "./utils/indicatorDisplay";
import { formatUpdateDate } from "./components/updates/updateStyles";
import { trendBasis } from "./components/aas/CryptoSubsystemPanel";
import { parseTimestamp } from "./utils/styleUtils";

// Text-only changes are contract checks on the actual templates. Numeric tests use independent fixtures.
import map from "./pages/MarketMap.tsx?raw";
import indicator from "./pages/IndicatorDetail.tsx?raw";
import estate from "./pages/RealEstateDiagnostic.tsx?raw";
import system from "./pages/SystemBreakdown.tsx?raw";
import dashboard from "./pages/Dashboard.tsx?raw";
import options from "./pages/SecretOptions.tsx?raw";
import ag from "./pages/AgricultureIndex.tsx?raw";
import flow from "./pages/InstitutionalFlow.tsx?raw";
import news from "./pages/MarketNews.tsx?raw";
import updates from "./components/updates/UpdatesList.tsx?raw";
import energy from "./pages/EnergyIndex.tsx?raw";

it("CREDIT-UNITS converts percentage points to bp once", () => {
  expect([3.58, .97, 0, -.25].map(basisPoints)).toEqual(["358", "97", "0", "-25"]);
  expect(indicator.match(/basisPoints\(/g)).toHaveLength(3);
});
it("RRP-UNITS retains billions and millions precision", () => {
  expect(billions(.85)).toBe("0.850");
  expect(indicator).toContain("billions(liquidityComponents");
});
it("INTRADAY-TIME reads naive API instants as UTC and respects offsets", () => {
  expect(parseTimestamp("2026-12-28T17:15:00").getTime()).toBe(Date.UTC(2026, 11, 28, 17, 15));
  expect(observationLabel("ENERGY", "2026-07-01T13:00:00+02:00")).toContain("7:00 AM ET");
});
it("RECAP-DATE retains UTC recap dates", () => {
  expect(formatUpdateDate("2026-03-05T23:59:00")).toBe("Mar 5");
  expect(formatUpdateDate("2026-03-06T00:03:00+01:00")).toBe("Mar 5");
});
it("BOND-DATE preserves the calendar key in the attribution chart", () => {
  expect(indicator).toMatch(/BondStressAttributionChart\s+data=\{bondStressAttributionData\}[\s\S]{0,210}timeZone: "UTC"/);
});
it("OBSERVATION-PERIOD distinguishes date keys and monthly periods", () => {
  expect(observationLabel("UNRATE", "2026-11-01T00:00:00")).toBe("Observation month 2026-11");
  expect(observationLabel("SENTIMENT_COMPOSITE", "2026-12-01T00:00:00")).toBe("Observation month 2026-12");
  expect(observationLabel("DGS10", "2026-12-22T00:00:00")).toBe("Observation 2026-12-22");
});
it("SYNTHETIC-TAIL retains only source observations inside the window", () => {
  const rows = [{ timestamp: "2026-12-01" }, { timestamp: "2026-12-24T17:01:00" }, { timestamp: "invalid" }];
  expect(observationHistory(rows, Date.UTC(2026, 11, 3)).map(r => r.timestamp)).toEqual(["2026-12-24T17:01:00.000Z"]);
});
it("ENERGY-GAS never uses future WTI in either chart", () => {
  const quotes = { "2026-12-24": 55, "2026-12-28": 72 };
  expect(priorSpot(quotes, "2026-12-27")).toBe(55);
  expect(priorSpot(quotes, "2026-12-23")).toBeNull();
  expect(priorSpot(quotes, "2027-01-10")).toBeNull();
  expect(energy.match(/priorSpot\(spotMap, g.date\)/g)).toHaveLength(2);
});
it("DTE uses New York calendar days without a price, across DST and UTC midnight", () => {
  expect(calendarDte("2027-01-15", new Date("2026-12-29T01:00Z"))).toBe(18);
  expect(calendarDte("2026-03-09", new Date("2026-03-07T12:00Z"))).toBe(2);
  expect(calendarDte("2026-02-30")).toBeNull();
  expect(calendarDte(null)).toBeNull();
});
it("MISSING-MARK distinguishes loading, unknown, partial and genuine zero", () => {
  const now = new Date();
  expect(displayLosses(null, 0, 0, 0)).toBe("—");
  expect(displayLosses(now, 4, 0, 0)).toBe("—");
  expect(displayLosses(now, 4, 2, 1)).toBe("1 of 2 marked");
  expect(displayLosses(now, 4, 4, 0)).toBe(0);
});
it("ST-01 detects missing slots, duplicates and early closes", () => {
  const days = [{ date: "2026-11-27" }, { date: "2026-11-30" }];
  const slot = { timestamp: "2026-11-27T14:30:00Z" };
  expect(intervalCoverage(days, [slot, slot])).toContain("5 missing of 6");
  expect(intervalCoverage([], [])).toContain("unavailable");
});
it("CRYPTO-EMPTY omits null-only trends but retains zeros", () => {
  expect(trendBasis([{ value: 0 }], [{ value: null }])).toBe("raw");
  expect(trendBasis([], [])).toBe("unavailable");
  expect(trendBasis([{ value: 1 }], [{ value: 0 }])).toBe("raw and smoothed");
});

it.each([
  ["MAP-FLAT", map, 'pct_change === 0 ? "flat"', "pct_change > 0 ? '+' : ''"],
  ["MAP-GEOMETRY", map, "left-2 top-4 bottom-4", "left-12 right-4 top-4 bottom-4"],
  ["MAP-TIME", map, "Loaded {lastUpdated."],
  ["MAP-PROXY", map, "SPY (S&P 500 ETF)", "^RUT (Russell 2000 cash index)"],
  ["MAP-SPARK", map, "Day return ×10 + 50", "trailing scores 3/6/12M"],
  ["PAYOFF", options, "Single-leg exit ", "contract.reward_risk.toFixed(2)"],
  ["RE-SALES", estate, "3-month mean of monthly SAAR", "New Home Sales (3-month mean)"],
  ["RE-MEDIAN", estate, "Median CPI", "All items · one-month annualized %"],
  ["AG-UNIVERSE", ag, "inputs incl. equity proxies"],
  ["NEWS-SYMBOLS", news, "archive?.configured", 'archive ? availableTickers.length : "—"'],
  ["NEWS-CAP", news, "archive?.requested_page === requestedPage", "archive?.total"],
  ["RECAP-LIST", updates, "posts.length} shown"],
  ["COVERAGE", dashboard, "activeIndicators.length} visible indicators"],
  ["TIME-AXIS", system, "First observation", "Equal spacing within each series", "Latest observation"],
  ["BOND-DIRECTION", indicator, 'apiCode === "BOND_MARKET_STABILITY" ? "Current stress (100 − stability)"'],
  ["BOND-VOL", system, "19 absolute yield changes over 20 DGS10 observations"],
  ["FLOW-LINK", flow, "https://finance.yahoo.com/markets/crypto/all/", "Yahoo crypto market table"],
])("%s keeps its data disclosure", (_id, template, ...labels) => {
  for (const label of labels) expect(template).toContain(label);
});
