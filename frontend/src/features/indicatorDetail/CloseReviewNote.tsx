import type { CloseReview, IndicatorHistoryPoint } from "../../types";

export const reviewLabel: Record<CloseReview, string> = {
  pending: "Same-day reading. Close check pending.",
  unchecked: "No comparable close available.",
  matched: "Reading matches the close comparison.",
  differs: "Stored reading differs from the close comparison.",
};

const references: Record<string, string> = {
  VIX: "Cboe daily VIX close",
  SPY: "SPY gap from its 50-day exponential moving average using adjusted closes",
  BREADTH_HEALTH: "RSP/SPY ratio using closing or dividend-adjusted prices",
};

export function CloseReviewNote({ code, latest, points }: {
  code: string;
  latest?: CloseReview;
  points: IndicatorHistoryPoint[];
}) {
  if (!references[code] || !latest) return null;
  const flagged = points.filter(p => p.close_review === "differs").reverse();
  const unchecked = points.filter(p => p.close_review === "unchecked").length;
  return (
    <div className="mb-4 space-y-1 text-xs leading-5 text-stealth-300" aria-label="Daily close comparison" role="group">
      <p>
        <span className={latest === "matched" ? "text-stealth-100" : "text-amber-300"}>{reviewLabel[latest]}</span>
        {" "}We compare the stored reading with the {references[code]} from the next day onward.
        {code === "BREADTH_HEALTH" && " This checks only the ratio. Earlier adjustments through March 19, 2026 are uncertain."}
      </p>
      {unchecked > 0 && <p>{unchecked} unchecked in this chart.</p>}
      {flagged.length > 0 && (
        <details>
          <summary className="cursor-pointer text-amber-300">
            {flagged.length} {flagged.length === 1 ? "difference" : "differences"} marked in amber · View dates
          </summary>
          <p>Timing or later price adjustments can explain a difference. Original scores are preserved.</p>
          <ul className="mt-2 grid max-h-44 gap-1 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
            {flagged.map(point => (
              <li className="tabular-nums" key={point.timestamp}>
                {point.timestamp.slice(0, 10)} · Reading {point.raw_value.toFixed(code === "BREADTH_HEALTH" ? 6 : 2)}{code === "SPY" && "%"}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
