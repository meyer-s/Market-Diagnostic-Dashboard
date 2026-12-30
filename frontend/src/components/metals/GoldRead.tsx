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

type QuoteCheck = { status: "unknown" | "unusable" | "usable"; checked_at?: string; missing_time?: boolean; fallback?: boolean };

export function GoldOptionsCheck() {
  const { data, refetch } = useApi<QuoteCheck>("/stocks/GLD/options-quality");
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) refetch(); }, 300_000);
    return () => window.clearInterval(timer);
  }, [refetch]);
  const check = data?.checked_at && Date.now() - Date.parse(data.checked_at) <= 900_000 ? data : null;
  return (
    <p className="text-xs leading-5 text-stealth-300" role="status">
      <strong>GLD options · </strong>
      {!check ? "No recent verified chain. A full analysis may take several seconds." : (
        <>
          {check.status === "usable" ? "Usable at last check." : "Unavailable for pricing."}
          {check.missing_time && " Quote timestamps are incomplete."}
          {check.fallback && " The primary provider was unavailable."}
          {" Checked "}{new Date(check.checked_at!).toLocaleTimeString()}.
        </>
      )}
    </p>
  );
}
