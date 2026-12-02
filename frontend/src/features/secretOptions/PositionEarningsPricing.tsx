import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../utils/apiUtils";
import { formatDate, formatDateTime } from "../../utils/styleUtils";

type EarningsPricing = {
  status: string;
  event?: {
    date: string;
    timing: "before_open" | "after_close" | "unknown";
    source: string;
    status: "listed" | "estimated";
  };
  position_days_after_earnings?: number;
  pricing?: {
    expiry: string;
    strike: number;
    move_pct: number;
    premium_per_share: number;
    bid_pct: number;
    ask_pct: number;
    source: string;
    quote_source: string | null;
    snapshot_retrieved_at: string | null;
  } | null;
  history?: {
    reports_checked: number;
    basis: "event_session" | "two_session_window";
    median_absolute_move_pct: number | null;
    moves: { report_date: string; fiscal_period: string; move_pct: number }[];
  } | null;
};

const timingLabels = {
  before_open: "Before the open",
  after_close: "After the close",
  unknown: "Time unlisted",
};

const coverageLabels: Record<string, string> = {
  expires_before: "This position expires before the release.",
  timing_unknown: "The report and expiry share a date. Coverage depends on the release time.",
  event_window_started: "The release window has started for this report.",
};

export default function PositionEarningsPricing({ positionId }: { positionId: number }) {
  const [data, setData] = useState<EarningsPricing | null>(null);
  const [loading, setLoading] = useState(false);
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState(false);
  const priceRequest = useRef<AbortController | null>(null);
  const path = "/secret/options/positions/" + positionId + "/earnings-pricing";

  useEffect(() => {
    const controller = new AbortController();
    void apiFetch<EarningsPricing>(path, { signal: controller.signal, timeoutMs: 12000 })
      .then((response) => {
        if (!controller.signal.aborted) setData(response);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      priceRequest.current?.abort();
    };
  }, [path]);

  async function loadPricing() {
    priceRequest.current?.abort();
    const controller = new AbortController();
    priceRequest.current = controller;
    setRequested(true);
    setLoading(true);
    setError(false);
    try {
      const response = await apiFetch<EarningsPricing>(path + "?include_pricing=true", {
        signal: controller.signal, timeoutMs: 45000,
      });
      if (!controller.signal.aborted) setData(response);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const event = data?.event;
  if (!event || !data) return null;
  const coverage = coverageLabels[data.status];
  const remaining = data.position_days_after_earnings;
  const price = data.pricing;
  const history = data.history;

  return (
    <section aria-label="Earnings pricing" className="my-2 space-y-2 rounded-lg border border-amber-700/40 bg-amber-950/15 p-2.5 text-xs text-stealth-300">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold text-amber-100">Earnings · {formatDate(event.date)}</h3>
          <p className="mt-0.5">{timingLabels[event.timing]} · {event.status === "estimated" ? "Estimated · " : ""}{event.source}</p>
        </div>
        {data.status === "covers_event" && event.status === "listed" && (
          <button type="button" onClick={() => void loadPricing()} disabled={loading}
            className="min-h-9 rounded-md border border-stealth-700 bg-stealth-900/70 px-2 font-semibold text-stealth-100 hover:bg-stealth-800 disabled:opacity-60">
            {loading ? "Checking quotes…" : requested ? "Refresh pricing" : "Check priced move"}
          </button>
        )}
      </div>
      {coverage && <p>{coverage}</p>}
      {remaining != null && (
        <p>{remaining === 0 ? "The position expires on the release day." : "Position expires " + remaining + " calendar " + (remaining === 1 ? "day" : "days") + " after earnings."}</p>
      )}
      {data.status === "covers_event" && event.status === "estimated" && <p>Pricing is available when the event appears on the Nasdaq calendar.</p>}
      {error && <p role="status">The pricing check failed. Refresh to retry.</p>}
      {price && (
        <div>
          <p className="font-semibold text-stealth-100">
            ±{price.move_pct.toFixed(1)}% implied through {formatDate(price.expiry)}
          </p>
          <p className="mt-0.5">
            ATM straddle at {"$" + price.strike.toFixed(2)} · {"$" + price.premium_per_share.toFixed(2)} per share · quoted range {price.bid_pct.toFixed(1)}–{price.ask_pct.toFixed(1)}%
          </p>
          <p className="mt-0.5 text-stealth-400">
            {price.source}{price.quote_source && price.quote_source !== price.source ? " · " + price.quote_source.replace(/_/g, " ") : ""}
            {price.snapshot_retrieved_at ? " · retrieved " + formatDateTime(price.snapshot_retrieved_at) + " ET" : ""}
          </p>
        </div>
      )}
      {requested && !loading && !error && data.status === "covers_event" && !price && (
        <p role="status">A usable two-sided straddle quote was unavailable.</p>
      )}
      {history && history.median_absolute_move_pct !== null && (
        <details>
          <summary className="cursor-pointer font-semibold text-stealth-100">
            Past report moves · {history.median_absolute_move_pct.toFixed(1)}% median absolute {history.basis === "two_session_window" ? "two-session" : "event-session"} move ({history.moves.length} of {history.reports_checked} reports)
          </summary>
          <p className="mt-1">
            {history.basis === "two_session_window"
              ? "Release times are incomplete. Moves span the close before the report date to the close after it."
              : "Moves are measured close to close across the event session."} The straddle prices through its expiry.
          </p>
          <ul className="mt-1 space-y-0.5">
            {history.moves.map((move) => (
              <li key={move.fiscal_period}>
                {formatDate(move.report_date)} · {move.move_pct >= 0 ? "+" : ""}{move.move_pct.toFixed(1)}%
              </li>
            ))}
          </ul>
        </details>
      )}
      {requested && !loading && !error && data.status === "covers_event" && history?.median_absolute_move_pct == null && (
        <p>Past-move comparison requires at least three reports with usable closing prices.</p>
      )}
    </section>
  );
}
