import { useEffect } from "react";
import { useApi } from "../../hooks/useApi";
import DataScroller from "../ui/DataScroller";

type Source = { status: "fresh" | "stale" | "unavailable"; as_of: string | null };
type MarketChange = Source & { value: number | null; change_20: number | null };
type Structure = Source & {
  volatility_ratio: number | null;
  volatility_state: "compressing" | "typical" | "elevated" | null;
  range_break: "above" | "inside" | "below" | null;
};
type MetalReading = {
  price_structure: Structure;
  sensitivity: {
    as_of: string;
    real_yield_beta_pct_per_100bp: number;
    dollar_beta_pct_per_1pct: number;
    r_squared: number;
  } | null;
};
type ScoreContext = {
  status: "ready";
  macro: {
    growth: Source & { value: number | null; previous: number | null };
    real_yields: MarketChange;
    dollar: MarketChange;
  };
  gld: Source & {
    holdings_change_20_pct: number | null;
    estimated_shares_change_20_pct: number | null;
  };
  metals: Record<string, MetalReading>;
  gold_watch: "awaiting_evidence" | "aligned" | "watch" | "mixed";
};

const WATCH_READ = {
  awaiting_evidence: "Awaiting fresh evidence",
  aligned: "Upside conditions aligned",
  watch: "Consolidating with a macro tailwind",
  mixed: "Conditions are mixed",
};
const STRUCTURE_READ = { compressing: "Compressing", typical: "Typical", elevated: "Elevated" };
const RANGE_READ = { above: "Above range", inside: "Inside range", below: "Below range" };
const dateFormatter = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const monthFormatter = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

function sourceDate(date: string | null, monthly = false) {
  if (!date) return "Date unavailable";
  const formatter = monthly ? monthFormatter : dateFormatter;
  return formatter.format(new Date(date + "T00:00:00Z"));
}

function signed(value: number | null, decimals: number, unit = "") {
  if (value === null) return "Unavailable";
  const rounded = Number(value.toFixed(decimals));
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(decimals)}${unit}`;
}

function sourceLine(source: Source, monthly = false) {
  return [source.as_of && sourceDate(source.as_of, monthly), source.status !== "fresh" && source.status]
    .filter(Boolean).join(" · ");
}

interface ContextMetricProps {
  label: string;
  value: string;
  detail: string;
  href: string;
}
function ContextMetric({ label, value, detail, href }: ContextMetricProps) {
  return (
    <div className="secondary-card min-w-0 p-3">
      <dt><a className="text-sm text-stealth-200 hover:underline" href={href}>{label}</a></dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums text-white">{value}</dd>
      <dd className="mt-1 text-xs text-stealth-300">{detail}</dd>
    </div>
  );
}

export default function MetalScoreContext({ metals }: { metals: { metal: string; metal_name: string }[] }) {
  const { data, loading, error, refetch } = useApi<ScoreContext | { status: "refreshing" }>("/precious-metals/projections/context");
  const refreshing = data?.status === "refreshing";
  useEffect(() => {
    const timer = window.setTimeout(refetch, refreshing ? 5_000 : 300_000);
    return () => window.clearTimeout(timer);
  }, [data, error, refreshing, refetch]);

  return (
    <section className="mb-6 rounded-2xl border border-stealth-700 bg-stealth-950/55 p-4" aria-labelledby="metals-context-heading">
      <h2 id="metals-context-heading" className="text-xl font-bold text-white">Macro, ETF activity &amp; price structure</h2>
      {data?.status === "ready" ? (
        <>
          <dl className="mt-4 grid grid-cols-2 gap-2 xl:grid-cols-4">
            <ContextMetric
              label="U.S. activity"
              value={signed(data.macro.growth.value, 2)}
              detail={data.macro.growth.previous === null
                ? sourceLine(data.macro.growth, true)
                : `${sourceDate(data.macro.growth.as_of, true)} · prior ${signed(data.macro.growth.previous, 2)} · zero is trend growth`}
              href="https://fred.stlouisfed.org/series/CFNAIMA3"
            />
            <ContextMetric
              label="10-year real yield"
              value={signed(data.macro.real_yields.change_20, 0, " bp")}
              detail={data.macro.real_yields.value === null
                ? sourceLine(data.macro.real_yields)
                : `20 observations · ${data.macro.real_yields.value.toFixed(2)}% on ${sourceDate(data.macro.real_yields.as_of)}`}
              href="https://fred.stlouisfed.org/series/DFII10"
            />
            <ContextMetric
              label="Broad U.S. dollar"
              value={signed(data.macro.dollar.change_20, 2, "%")}
              detail={data.macro.dollar.value === null
                ? sourceLine(data.macro.dollar)
                : `20 observations through ${sourceDate(data.macro.dollar.as_of)} · published weekly`}
              href="https://fred.stlouisfed.org/series/DTWEXBGS"
            />
            <ContextMetric
              label="GLD estimated share activity"
              value={signed(data.gld.estimated_shares_change_20_pct, 2, "%")}
              detail={data.gld.holdings_change_20_pct === null
                ? sourceLine(data.gld)
                : `Ounces held ${signed(data.gld.holdings_change_20_pct, 2, "%")} · 20 sessions through ${sourceDate(data.gld.as_of)}`}
              href="https://www.spdrgoldshares.com/usa/gld/"
            />
          </dl>

          <div className="mt-4 rounded-xl border border-stealth-700 bg-stealth-900/50 p-3">
            <h3 className="text-sm font-semibold text-white">Gold upside watch</h3>
            <p className="mt-1 text-sm text-stealth-100">{WATCH_READ[data.gold_watch]}</p>
            <p className="mt-1 text-xs leading-relaxed text-stealth-300">
              Watch for cooler activity, falling real yields and a weaker dollar. Estimated GLD creations and a close above the prior 20-session range add confirmation.
            </p>
          </div>

          <details className="mt-4">
            <summary className="cursor-pointer text-sm font-semibold text-stealth-100 hover:underline">
              Rate sensitivity and consolidation by metal
            </summary>
            <p className="my-2 text-xs leading-relaxed text-stealth-300">
              Rate and dollar sensitivities are fitted price responses across 126 matched observations. Volatility compares 20 with 60 completed price sessions. A ratio of 0.75× or lower is compression. The range uses the prior 20 closes.
            </p>
            <DataScroller label="Metals rate sensitivity and consolidation">
              <table className="w-full min-w-[650px] text-left text-sm">
                <thead className="text-xs text-stealth-300">
                  <tr>
                    <th scope="col" className="p-2">Metal</th>
                    <th scope="col" className="p-2">Real yield +100 bp</th>
                    <th scope="col" className="p-2">Dollar +1%</th>
                    <th scope="col" className="p-2">Fit R² / through</th>
                    <th scope="col" className="p-2">Volatility</th>
                    <th scope="col" className="p-2">20-session range</th>
                  </tr>
                </thead>
                <tbody>
                  {metals.map(({ metal, metal_name }) => {
                    const reading = data.metals[metal];
                    const sensitivity = reading?.sensitivity;
                    const price = reading?.price_structure;
                    return (
                      <tr key={metal} className="border-t border-stealth-700 tabular-nums text-stealth-200">
                        <th scope="row" className="p-2 font-medium text-white">{metal_name}</th>
                        <td className="p-2">{signed(sensitivity?.real_yield_beta_pct_per_100bp ?? null, 1, "%")}</td>
                        <td className="p-2">{signed(sensitivity?.dollar_beta_pct_per_1pct ?? null, 1, "%")}</td>
                        <td className="p-2">{sensitivity ? `${sensitivity.r_squared.toFixed(2)} · ${sourceDate(sensitivity.as_of)}` : "Unavailable"}</td>
                        <td className="p-2">{price?.volatility_ratio != null && price.volatility_state
                          ? `${STRUCTURE_READ[price.volatility_state]} · ${price.volatility_ratio.toFixed(2)}×`
                          : "Unavailable"}</td>
                        <td className="p-2">{price?.range_break ? `${RANGE_READ[price.range_break]} · ${sourceDate(price.as_of)}` : "Unavailable"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DataScroller>
          </details>
        </>
      ) : (
        <p className="mt-2 text-sm text-stealth-300" role="status">
          {loading || refreshing ? "Loading context…" : "Market context is unavailable."}
        </p>
      )}
    </section>
  );
}
