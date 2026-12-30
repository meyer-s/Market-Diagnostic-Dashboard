import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AgriculturePrices, ChicagoEthanol } from "./CommodityPrices";

afterEach(cleanup);

it("separates dated lumber observations and the weekly canola reference", () => {
  render(<AgriculturePrices
    symbols={[{ code: "SYP", ticker: "SYPF27.CME", current_price: 427, points: 80,
      bar_start: "2026-12-30T17:00:00Z", bar_volume: 0 }]}
    canola={{ date: "2026-12-23", price: 721.5, url: "https://www.gov.mb.ca/example.pdf" }}
  />);
  expect(screen.getByText("USD 427.00 / 1,000 board feet")).toBeTruthy();
  expect(screen.getByText(/Zero reported volume/)).toBeTruthy();
  expect(screen.getByText("CAD 721.50 / tonne")).toBeTruthy();
  expect(screen.getByText("Excluded from score")).toBeTruthy();
  expect(screen.getByRole("link").textContent).toContain("2026-12-23");
});

it("identifies CU as a dated reference with no score", () => {
  render(<ChicagoEthanol reference={{
    ticker: "CUF27.NYM", date: "2026-12-21", price: 1.61, bar_start: "2026-12-21T14:00:00Z", points: 10,
  }} />);
  const text = screen.getByRole("group").textContent;
  expect(text).toContain("USD 1.6100 / gal");
  expect(text).toContain("Historical · Excluded from score");
  expect(text).toContain("CUF27.NYM");
});

it("omits unavailable references and never prints an unavailable pine price", () => {
  const { container } = render(<><AgriculturePrices symbols={[{ code: "SYP", ticker: null, points: 0 }]} />
    <ChicagoEthanol /></>);
  expect(container.textContent).toBe("");
});
