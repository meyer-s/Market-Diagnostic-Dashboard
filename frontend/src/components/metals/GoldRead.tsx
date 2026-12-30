import { useEffect } from "react";
import { useApi } from "../../hooks/useApi";

type Regime = { regime?: { overall_regime?: string | null; gold_bias?: string | null } };
type Projection = { metal: string; current_price: number | null; score_total: number | null; source_session_date?: string };

export function GoldPin() {
  const { data, refetch: regime, error: regimeError } = useApi<Regime>("/precious-metals/regime");
  const { data: prices, refetch: quotes, error: quoteError } = useApi<{ projections?: Projection[] }>("/precious-metals/projections/latest");
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) { regime(); quotes(); }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [regime, quotes]);
  const gold = prices?.projections?.find(p => p.metal === "AU");
  const label = (text?: string | null) => text?.replace(/_/g, " ") || "Unavailable";
  return (
    <a className="surface-card flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 text-sm text-stealth-200" href="/metals-indicators">
      <strong className="text-amber-300">Gold futures · {gold?.current_price == null ? "Price unavailable" : `$${gold.current_price.toFixed(2)}/oz`}</strong>
      <span>Gold bias · {label(data?.regime?.gold_bias)}</span>
      <span>Metals regime · {label(data?.regime?.overall_regime)}</span>
      {(quoteError || regimeError) && <span className="text-xs text-amber-300">Refresh failed · last received values</span>}
      <span className="ml-auto text-xs text-sky-300">{gold?.source_session_date} · Open Gold →</span>
    </a>
  );
}

type QuoteCheck = {
  status: "unknown" | "unusable" | "usable";
  checked_at?: string;
  observed_at?: string | null;
  retrieved_at?: string | null;
  session?: string | null;
  source?: string | null;
  missing_time?: boolean;
  fallback?: boolean;
  closing_quote_issue?: string | null;
  risk_free_rate?: number | null;
};

function easternTime(stamp: string) {
  return new Date(stamp).toLocaleString("en-US", {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: "America/New_York",
  }) + " ET";
}

export function GoldOptionsCheck() {
  const { data, refetch } = useApi<QuoteCheck>("/stocks/GLD/options-quality");
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) refetch(); }, 300_000);
    return () => window.clearInterval(timer);
  }, [refetch]);
  const age = data?.checked_at ? Date.now() - Date.parse(data.checked_at) : NaN;
  const check = data && age >= 0 && age <= 900_000 ? data : null;
  const source = check?.source === "yahoo_option_chain" ? "Yahoo" : check?.source?.startsWith("ibkr") ? "IBKR" : null;
  const observed = check?.observed_at && !check.missing_time && Number.isFinite(Date.parse(check.observed_at))
    ? easternTime(check.observed_at) : null;
  return (
    <p className="text-xs leading-5 text-stealth-300" role="status">
      <strong>GLD options · </strong>
      {!check ? "No recent verified chain. A full analysis may take several seconds." : (
        <>
          {check.status === "usable" && observed ? "Usable for the closing session." : "Unavailable for pricing."}
          {check.session && " Underlying close " + check.session + "."}
          {observed ? " Oldest contributing bid/ask " + observed + "." : " Bid/ask timestamps are incomplete."}
          {check.closing_quote_issue === "gateway_unavailable" ? " IBKR was unavailable."
            : check.closing_quote_issue === "insufficient_closing_pairs" ? " Too few matched closing calls and puts."
            : check.closing_quote_issue === "history_unavailable" ? " Closing quote history was unavailable."
            : check.fallback && " The primary provider was unavailable."}
          {check.retrieved_at && " " + (source ?? "Chain") + " retrieved " + easternTime(check.retrieved_at) + "."}
          {check.risk_free_rate != null && " Midpoint IV uses Black-Scholes at " + (check.risk_free_rate * 100).toFixed(2) + "%."}
          {" Checked " + easternTime(check.checked_at!) + "."}
        </>
      )}
    </p>
  );
}
