import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { CloseReviewNote } from "./CloseReviewNote";

afterEach(cleanup);

it("lists only disputed dates while preserving an open session and original readings", () => {
  const base = { raw_value: 0.315275, score: 66, state: "YELLOW" as const };
  render(<CloseReviewNote code="BREADTH_HEALTH" latest="pending" points={[
    { ...base, timestamp: "2026-03-18", close_review: "unchecked" },
    { ...base, timestamp: "2026-04-10", close_review: "differs" },
    { ...base, timestamp: "2026-04-13", close_review: "matched" },
  ]} />);
  expect(screen.getByText(/Close check pending/)).toBeTruthy();
  expect(screen.getByText(/1 unchecked/)).toBeTruthy();
  expect(screen.getByText(/1 difference marked/)).toBeTruthy();
  expect(screen.getByText(/2026-04-10 .*0.315275/)).toBeTruthy();
  expect(screen.queryByText(/2026-04-13/)).toBeNull();
});

it("does not infer a close verification when metadata is missing", () => {
  const { container } = render(<CloseReviewNote code="VIX" points={[]} />);
  expect(container.childElementCount).toBe(0);
});
