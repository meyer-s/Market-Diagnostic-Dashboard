import { useState } from "react";
import { CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

const labels = { nyse: "NYSE", american: "NYSE American", nasdaq: "Nasdaq" };
type Exchange = keyof typeof labels;
type Count = { issues: number; etfs: number };
type Tape = { shares: number; trades: number };
export type Directory = { date: string; published: string } & Record<Exchange, Count>;
export type Consolidated = { date: string } & Record<Exclude<Exchange, "american">, Tape>;

type Props = { sessions: string[]; directory?: Directory[]; consolidated?: Consolidated[] };
const markets = Object.keys(labels) as Exchange[];
const format = (n: number | undefined) => n == null ? "—" : n.toLocaleString("en-US");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const axis = { tickLine: false, axisLine: false, tick: { fill: "#a9b8ca", fontSize: 11 } };

function observation(date: string | undefined, sessions: string[], size: number) {
  if (!date) return "No verified dates in this window";
  const lag = sessions.length - sessions.indexOf(date) - 1;
  return date + " · " + size + " of " + sessions.length + " sessions"
    + (lag > 0 ? " · " + lag + (lag === 1 ? " session behind" : " sessions behind") : "");
}

export default function ExchangeCoverage({ sessions, directory = [], consolidated = [] }: Props) {
  const [metric, setMetric] = useState<"issues" | "shares">("issues");
  if (!directory.length && !consolidated.length) return null;
  const view = !directory.length ? "shares" : !consolidated.length ? "issues" : metric;
  const latest = directory[directory.length - 1];
  const lastVolume = consolidated[consolidated.length - 1];
  const listed = new Map(directory.map(row => [row.date, row]));
  const volumes = new Map(consolidated.map(row => [row.date, row]));
  const rows = sessions.map(date => ({ date, listing: listed.get(date), tape: volumes.get(date) }));
  const isVolume = view === "shares";
  return (
    <section aria-label="Exchange-wide listing history" className="primary-card min-w-0 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Exchange listings and consolidated volume</h2>
          <p className="mt-1 text-xs leading-5 text-stealth-300">
            {isVolume ? observation(lastVolume?.date, sessions, consolidated.length)
              : observation(latest?.date, sessions, directory.length)}
          </p>
        </div>
        {directory.length > 0 && consolidated.length > 0 && (
          <div className="flex gap-1.5" role="group" aria-label="Exchange history measure">
            {(["issues", "shares"] as const).map(key => (
              <button key={key} type="button" aria-pressed={view === key} onClick={() => setMetric(key)}
                className={"min-h-10 rounded-lg border px-3 text-xs font-semibold " + (view === key
                  ? "border-sky-400/50 bg-sky-400/10 text-sky-200" : "border-stealth-700 text-stealth-300 hover:text-white")}>
                {key === "issues" ? "Listed securities" : "Shares traded"}
              </button>
            ))}
          </div>
        )}
      </div>
      <p className="mt-2 text-xs leading-5 text-stealth-300">
        {isVolume ? "Shares traded across all reporting centers, grouped by the security’s listing exchange. Includes off-exchange trades."
          : "All securities in the post-close directories, including ETFs, preferred shares and warrants. A listing can remain on the exchange without trading that day."}
      </p>
      <div className={"mt-4 grid min-w-0 gap-5 " + (isVolume ? "lg:grid-cols-2" : "lg:grid-cols-3")}>
        {markets.map(market => {
          if (isVolume && market === "american") return null;
          const listing = latest?.[market];
          const activity = market === "american" ? undefined : lastVolume?.[market];
          const points = rows.map(row => ({
            date: row.date,
            value: isVolume && market !== "american" ? row.tape?.[market].shares ?? null : row.listing?.[market].issues ?? null,
          }));
          return (
            <section key={market} className="min-w-0 border-t border-stealth-700 pt-3" aria-label={labels[market] + " listing data"}>
              <h3 className="text-sm font-semibold text-stealth-100">{labels[market]}</h3>
              <p className="mt-1 text-xl font-medium tabular-nums text-sky-200">
                {format(isVolume ? activity?.shares : listing?.issues)}
                <span className="ml-1.5 text-xs text-stealth-300">{isVolume ? "shares" : "listings"}</span>
              </p>
              <p className="mt-1 text-xs tabular-nums text-stealth-300">
                {isVolume ? format(activity?.trades) + " trades" : format(listing?.etfs) + " ETFs included"}
              </p>
              <div className="mt-3 h-36 min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={points} accessibilityLayer
                    aria-label={labels[market] + (isVolume ? " consolidated shares by session" : " securities listed by session")}>
                    <CartesianGrid vertical={false} stroke="#314054" strokeDasharray="3 3" />
                    <XAxis {...axis} dataKey="date" tickFormatter={(d: string) => d.slice(5)} minTickGap={20} />
                    <YAxis {...axis} width={46} allowDecimals={false} domain={isVolume ? [0, "auto"] : ["auto", "auto"]}
                      tickFormatter={n => isVolume ? compact.format(n) : format(n)} />
                    <Tooltip contentStyle={{ background: "#0c1727", border: "1px solid #42556c", fontSize: 12 }}
                      formatter={(n: number) => format(n)} />
                    <Line dataKey="value" name={isVolume ? "Shares" : "Listings"} stroke="#7dd3fc" strokeWidth={1.8}
                      dot={{ r: 1.3, strokeWidth: 0, fill: "#7dd3fc" }} connectNulls={false} isAnimationActive={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </section>
          );
        })}
      </div>
      <p className="mt-2 text-xs leading-5 text-amber-200">
        {isVolume ? "Tape B combines NYSE American with Arca and other exchanges. NYSE American volume cannot be isolated."
          : "Gaps mark sessions without matching files. Listing counts do not measure advances, declines or new highs and lows."}
      </p>
      <details className="mt-3 border-t border-stealth-700">
        <summary className="cursor-pointer pt-3 text-sm font-medium text-stealth-200">Daily listings, shares and trades</summary>
        <div className="mt-2 space-y-1 text-xs leading-5 text-stealth-300">
          <p>
            <a className="underline" href="https://www.nasdaqtrader.com/Trader.aspx?id=SymbolDirDefs">Nasdaq Trader</a>
            {" "}directories must agree on the symbols, primary exchange and ETF flags. We exclude test issues.
            Historical checks use <a className="underline" href="https://github.com/supermodo/us-markets-timemachine/tree/9353737ef0e13c7232e12e0e3b932be231959b8d/data/nasdaq">archived files</a> with post-close timestamps.
          </p>
          <p>
            <a className="underline" href="https://www.cboe.com/markets/us/equities/market-statistics/historical-market-volume/">Cboe</a>
            {" "}reports volume for <a className="underline" href="https://www.ctaplan.com/odd-lots">Tapes A and C</a>.
            We sum whole shares per reporting center. Dashes indicate missing data. A measured zero is shown as 0.
          </p>
        </div>
        <div role="region" tabIndex={0} aria-label="Daily exchange coverage" className="mt-3 max-h-96 overflow-auto">
          <table className="w-full whitespace-nowrap text-right text-xs tabular-nums">
            <thead className="sticky top-0 bg-stealth-950 text-stealth-300"><tr>
              {["Date", "NYSE listed", "American listed", "Nasdaq listed", "NYSE shares", "NYSE trades", "Nasdaq shares", "Nasdaq trades"].map(name =>
                <th key={name} className="px-3 py-2" scope="col">{name}</th>)}
            </tr></thead>
            <tbody>{[...rows].reverse().map(({ date, listing, tape }) => (
              <tr key={date} className="border-t border-stealth-800 text-stealth-200">
                <th className="px-3 py-2" scope="row">{date}</th>
                {[...markets.map(m => listing?.[m].issues), tape?.nyse.shares, tape?.nyse.trades,
                  tape?.nasdaq.shares, tape?.nasdaq.trades].map((v, i) => <td key={i} className="px-3">{format(v)}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
