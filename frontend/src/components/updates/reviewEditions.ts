import type { UpdatePostListItem } from "../../types/updates";
import { apiFetch } from "../../utils/apiUtils";

export const reviewCadences = ["monthly", "quarterly", "annual"] as const;
export type ReviewCadence = (typeof reviewCadences)[number];
export const reviewLabel = { monthly: "Monthly review", quarterly: "Quarterly review", annual: "Annual review" };
const monthFormat = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const cutoffFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function reviewEdition(post: UpdatePostListItem) {
  if (!post.tags.includes("periodic-review")) return null;
  for (const cadence of reviewCadences) {
    const prefix = `market-review-${cadence}-`;
    if (!post.tags.includes(cadence) || !post.slug.startsWith(prefix)) continue;
    const match = /^([\da-z-]+?)(?:-through-(\d{4}-\d{2}-\d{2}))?$/.exec(post.slug.slice(prefix.length));
    if (!match) continue;
    const [, period, cutoff] = match;
    let label: string;
    if (cadence === "monthly" && /^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      label = monthFormat.format(new Date(period + "-01T00:00:00Z"));
    } else if (cadence === "quarterly" && /^\d{4}-q[1-4]$/.test(period)) {
      label = period.slice(5).toUpperCase() + " " + period.slice(0, 4);
    } else if (cadence === "annual" && /^\d{4}$/.test(period)) {
      label = period;
    } else {
      return null;
    }
    if (cutoff) {
      const day = new Date(cutoff + "T00:00:00Z");
      if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== cutoff) return null;
      const cutoffPeriod = cadence === "monthly" ? cutoff.slice(0, 7) : cadence === "annual"
        ? cutoff.slice(0, 4) : cutoff.slice(0, 4) + "-q" + (Math.floor(day.getUTCMonth() / 3) + 1);
      if (cutoffPeriod !== period) return null;
      label += " through " + cutoffFormat.format(day);
    }
    return { cadence, period, cutoff, label, post };
  }
  return null;
}

export type ReviewEdition = NonNullable<ReturnType<typeof reviewEdition>>;

export async function loadReviewEditions(signal: AbortSignal) {
  const editions = new Map<string, ReviewEdition>();
  const limit = 100;
  for (let offset = 0; ; offset += limit) {
    const page = await apiFetch<UpdatePostListItem[]>(
      `/updates?q=periodic-review&limit=${limit}&offset=${offset}`,
      { signal, timeoutMs: 20000 },
    );
    for (const post of page) {
      const edition = reviewEdition(post);
      if (edition) editions.set(post.slug, edition);
    }
    if (page.length < limit) break;
  }
  return Array.from(editions.values()).sort((a, b) =>
    b.period.localeCompare(a.period) || Number(!b.cutoff) - Number(!a.cutoff) ||
    (b.cutoff ?? "").localeCompare(a.cutoff ?? ""));
}
