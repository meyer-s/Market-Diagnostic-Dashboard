import { describe, expect, it, vi } from "vitest";
import type { UpdatePostListItem } from "../../types/updates";
import { apiFetch } from "../../utils/apiUtils";
import { loadReviewEditions, reviewEdition } from "./reviewEditions";

vi.mock("../../utils/apiUtils", () => ({ apiFetch: vi.fn() }));

function entry(cadence: string, period: string): UpdatePostListItem {
  const slug = `market-review-${cadence}-${period}`;
  return { id: slug, slug, created_at: "", title: "", summary: "", status: "YELLOW",
    tags: ["periodic-review", cadence], pinned: false };
}

describe("published review editions", () => {
  it("labels all three reporting periods and ignores unrelated search matches", () => {
    expect(reviewEdition(entry("monthly", "2026-11"))?.label).toBe("November 2026");
    expect(reviewEdition(entry("quarterly", "2026-q3"))?.label).toBe("Q3 2026");
    expect(reviewEdition(entry("annual", "2026"))?.label).toBe("2026");
    expect(reviewEdition(entry("monthly", "2026-13"))).toBeNull();
    expect(reviewEdition({ ...entry("annual", "2026"), tags: ["annual"] })).toBeNull();
  });

  it("finds later pages even when a search page contains only non-review matches and orders backfills by period", async () => {
    const old = entry("quarterly", "2025-q4");
    const newer = entry("quarterly", "2026-q1");
    vi.mocked(apiFetch).mockResolvedValueOnce(Array(100).fill({ ...old, tags: [] }))
      .mockResolvedValueOnce([old, newer]);
    const editions = await loadReviewEditions(new AbortController().signal);
    expect(editions.map((edition) => edition.label)).toEqual(["Q1 2026", "Q4 2025"]);
    expect(vi.mocked(apiFetch).mock.calls[1][0]).toContain("offset=100");
  });

  it("keeps interim editions accessible after the completed period is published", async () => {
    const interim = entry("quarterly", "2026-q4-through-2026-11-30");
    expect(reviewEdition(interim)?.label).toBe("Q4 2026 through Nov 30");
    expect(reviewEdition(entry("annual", "2026-through-2026-11-30"))?.label).toBe("2026 through Nov 30");
    expect(reviewEdition(entry("quarterly", "2026-q4-through-2026-09-30"))).toBeNull();
    vi.mocked(apiFetch).mockResolvedValueOnce([interim, entry("quarterly", "2026-q4")]);
    expect((await loadReviewEditions(new AbortController().signal)).map(x => x.label)).toEqual(["Q4 2026", "Q4 2026 through Nov 30"]);
  });
});
