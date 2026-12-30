import { useState } from "react";
import { CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type Reading = {
  date: string;
  compared: number;
  up: number;
  down: number;
  flat: number;
  up_volume: number;
  down_volume: number;
  flat_volume: number;
  range_count: number;
  highs: number | null;
  lows: number | null;
};
type Sample = {
  selected: string;
  size: number;
  eligible: number;
  lag: number;
  history: Reading[];
};
const markets = { N: "NYSE", A: "NYSE American", Q: "Nasdaq" };
type Market = keyof typeof markets;
export type Samples = Partial<Record<Market, Sample>>;

const measures = [
  { name: "Advances & declines", first: "up", second: "down", labels: ["Advancing", "Declining"] },
  { name: "Directional volume", first: "up_volume", second: "down_volume", labels: ["Up shares", "Down shares"] },
  { name: "New highs & lows", first: "highs", second: "lows", labels: ["New highs", "New lows"] },
] as const;
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const format = (value: number | null) => value == null ? "—" : value.toLocaleString("en-US");
const axis = { tickLine: false, axisLine: false, tick: { fontSize: 11, fill: "#a9b8ca" } };

export default function ListingBreadth({ samples, sessions }: { samples: Samples; sessions: string[] }) {
  const [selected, setSelected] = useState<Market>("N");
  const available = (Object.keys(markets) as Market[]).filter(key => samples[key]?.history.length);
  const key = available.includes(selected) ? selected : available[0];
  const sample = samples[key];
  if (!sample?.history.length) return null;
  const latest = sample.history[sample.history.length - 1];
  const dates = new Map(sample.history.map(row => [row.date, row]));
  const rows = sessions.map(date => dates.get(date) ?? { date });
  return (
    <section className="primary-card min-w-0 p-4 sm:p-5" aria-label="Calculated stock samples">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Breadth by listing exchange</h2>
          <p className="mt-1 text-xs leading-5 text-stealth-300">
            {latest.date} · {latest.compared} of {sample.size} sampled stocks compared · {sample.history.length} sessions
          </p>
          {sample.lag > 0 && <p className="text-xs text-amber-200">
            Last usable reading is {sample.lag} session{sample.lag === 1 ? "" : "s"} behind.
          </p>}
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Listing exchange">
          {available.map(symbol => (
            <button key={symbol} type="button" aria-pressed={key === symbol} onClick={() => setSelected(symbol)}
              className={"min-h-10 rounded-lg border px-2.5 text-xs font-semibold " + (key === symbol
                ? "border-sky-400/50 bg-sky-400/10 text-sky-200" : "border-stealth-700 text-stealth-300 hover:text-white")}>
              {markets[symbol]}
            </button>
          ))}
        </div>
      </div>
      <p className="mt-3 text-xs leading-5 text-amber-200">
        Sample estimates only. Each historical series uses listings selected on {sample.selected}.
        Earlier delistings are missing and historical exchange changes are not tracked.
      </p>
      <div className="mt-4 grid min-w-0 gap-5 lg:grid-cols-3">
        {measures.map(({ name, first, second, labels }) => (
          <section className="min-w-0 border-t border-stealth-700 pt-3" key={name} aria-label={name}>
            <h3 className="font-semibold text-stealth-100">{name}</h3>
            <dl className="mt-2 grid grid-cols-2 gap-2 text-xs tabular-nums text-stealth-300">
              {[first, second].map((metric, i) => (
                <div key={metric}>
                  <dt>{labels[i]}</dt>
                  <dd title={format(latest[metric])} className={"mt-1 text-xl font-medium " + (i ? "text-rose-300" : "text-emerald-300")}>
                    {latest[metric] == null ? "—" : compact.format(latest[metric])}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="mt-3 h-40 min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={rows} accessibilityLayer aria-label={markets[key] + " sampled daily " + name}>
                  <CartesianGrid vertical={false} stroke="#314054" strokeDasharray="3 3" />
                  <XAxis {...axis} dataKey="date" tickFormatter={(day: string) => day.slice(5)} minTickGap={20} />
                  <YAxis {...axis} width={45} allowDecimals={false} tickFormatter={n => compact.format(n)} />
                  <Tooltip contentStyle={{ background: "#0c1727", border: "1px solid #42556c", fontSize: 12 }}
                    formatter={(value: number) => format(value)} />
                  <Line dataKey={first} name={labels[0]} stroke="#6ee7b7" strokeWidth={1.6} dot={false} connectNulls={false} isAnimationActive={false} />
                  <Line dataKey={second} name={labels[1]} stroke="#fda4af" strokeWidth={1.6} dot={false} connectNulls={false} isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <p className="text-xs text-stealth-300">
              {first === "up" ? format(latest.flat) + " unchanged"
                : first === "up_volume" ? format(latest.flat_volume) + " shares in unchanged stocks"
                  : format(latest.range_count) + " stocks with 252 prior sessions"}
            </p>
          </section>
        ))}
      </div>
      <details className="mt-4 border-t border-stealth-700">
        <summary className="cursor-pointer pt-3 text-sm font-medium text-stealth-200">{markets[key]} sample · daily readings and method</summary>
        <p className="mt-3 max-w-5xl text-xs leading-5 text-stealth-300">
          We selected {sample.size} of {format(sample.eligible)} eligible common and ordinary share listings by a fixed ticker hash
          from the <a className="underline" href="https://www.nasdaqtrader.com/Trader.aspx?id=SymbolDirDefs" target="_blank" rel="noreferrer">Nasdaq Trader directory</a>.
          Some closed-end funds can qualify. Yahoo Finance daily bars supply prices and volume. Price rounding can affect the count of unchanged stocks. A rise or fall from the prior session’s close assigns that stock’s
          entire share volume to the up or down side. Unchanged stocks stay separate. A new high or low must strictly exceed the
          previous 252 sessions’ range. A stock can set both records on one day.
        </p>
        <p className="mt-2 text-xs leading-5 text-stealth-300">
          A date needs at least 60% of the sample. Highs and lows need continuous history for at least 40% of the sample and
          at least 50 stocks. Dashes indicate unavailable values. The model excludes these estimates.
        </p>
        <div role="region" tabIndex={0} aria-label="Sample readings by session" className="mt-3 max-h-96 overflow-auto">
          <table className="w-full whitespace-nowrap text-right text-xs tabular-nums">
            <thead className="sticky top-0 bg-stealth-950 text-stealth-300"><tr>
              {["Date", "Compared", "Up", "Down", "Flat", "Up shares", "Down shares", "Flat shares", "With history", "Highs", "Lows"].map(label =>
                <th key={label} className="px-3 py-2" scope="col">{label}</th>)}
            </tr></thead>
            <tbody>{[...sessions].reverse().map(day => {
              const row = dates.get(day);
              return <tr key={day} className="border-t border-stealth-800 text-stealth-200">
                <th scope="row" className="px-3 py-2">{day}</th>
                {row ? ([row.compared, row.up, row.down, row.flat, row.up_volume, row.down_volume, row.flat_volume,
                  row.range_count, row.highs, row.lows].map((n, idx) => <td key={idx} className="px-3">{format(n)}</td>))
                  : <td colSpan={10} className="text-center">Insufficient coverage</td>}
              </tr>;
            })}</tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
