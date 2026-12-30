import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import IndicatorCard from "./IndicatorCard";

const { apiFetchMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
}));

vi.mock("../../utils/apiUtils", () => ({
  apiFetch: apiFetchMock,
}));

vi.mock("./StateSparkline", () => ({
  default: () => <div aria-label="Score history" />,
}));

describe("IndicatorCard", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("bounds displayed score precision and tolerates a malformed history response", async () => {
    apiFetchMock.mockResolvedValue({ unexpected: "payload" });

    render(
      <MemoryRouter>
        <IndicatorCard
          indicator={{
            code: "BOND_MARKET_STABILITY",
            name: "Bond Market Stability",
            raw_value: 79.35,
            score: 20.654,
            state: "RED",
            timestamp: new Date().toISOString(),
          }}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("Stress 79.35")).not.toBeNull();
    expect(screen.getByText("20.7")).not.toBeNull();
    expect(screen.queryByText(/20\.654/)).toBeNull();
  });
});
