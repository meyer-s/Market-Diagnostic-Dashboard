import { useState } from "react";

const markets = { nyse: "NYSE", american: "NYSE American", nasdaq: "Nasdaq" };
type Market = keyof typeof markets;
type Audit = {
  listed: number;
  pairs: number;
  ranges: number;
  additional_pairs?: number;
  additional_ranges?: number;
  checked_through?: string;
  volume_advancing: number | null;
  volume_declining: number | null;
  new_highs: number | null;
  new_lows: number | null;
};
export type BreadthDay = { date: string } & Partial<Record<Market, Audit>>;

const number = (n: number) => n.toLocaleString("en-US");

function Measure({ label, matched, total, first, second, names }: {
  label: string;
  matched: number;
  total: number;
  first: number | null;
  second: number | null;
  names: [string, string];
}) {
  const ready = matched === total && first != null && second != null;
  return (
    <div className="space-y-1.5">
      <h4 className="text-sm text-stealth-100">{label}</h4>
      <div className="flex flex-wrap justify-between gap-1 text-xs tabular-nums">
        <span className="text-stealth-300">{number(matched)} of {number(total)} listings</span>
        {!ready && <span className="text-amber-200">{matched < total ? number(total - matched) + " missing" : "Unverified"}</span>}
      </div>
      <div aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-stealth-700">
        <div className="h-full rounded-full bg-sky-400" style={{ width: (100 * matched / total) + "%" }} />
      </div>
      <dl className="grid grid-cols-2 gap-2 pt-1 text-xs">
        {names.map((name, i) => <div key={name}>
          <dt className="text-stealth-300">{name}</dt>
          <dd className={"mt-1 break-words font-semibold tabular-nums " + (!ready ? "text-stealth-300"
            : i ? "text-rose-300" : "text-emerald-300")}>
            {ready ? number(i ? second : first) : "Withheld"}
          </dd>
        </div>)}
      </dl>
    </div>
  );
}

export default function ExchangeBreadth({ history, sessions }: { history: BreadthDay[]; sessions: string[] }) {
  const [selected, setSelected] = useState("");
  const days = new Map(history.map(row => [row.date, row]));
  const latest = sessions[sessions.length - 1];
  const day = sessions.includes(selected) ? selected : latest;
  const row = days.get(day);
  return (
    <section aria-label="Exchange-wide price coverage" className="surface-card min-w-0 space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Directional volume &amp; 52-week records</h2>
          <p className="mt-1 text-xs text-stealth-300">Price coverage checked on {history.length} of {sessions.length} completed sessions</p>
        </div>
        <label className="flex items-center gap-2 text-xs text-stealth-300">
          Session
          <select className="min-h-10 rounded-lg border border-stealth-600 bg-stealth-900 px-2 text-sm text-white"
            value={day} onChange={e => setSelected(e.target.value)}>
            {[...sessions].reverse().map(d => <option key={d} value={d}>{d}{days.has(d) ? "" : " · No check"}</option>)}
          </select>
        </label>
      </div>
      <p className="max-w-4xl text-sm leading-6 text-stealth-200">
        Each bar shows how many listings have the required prices. An incomplete set leaves the exchange total withheld.
      </p>
      {row ? <div className="grid min-w-0 gap-3 lg:grid-cols-3">
        {(Object.keys(markets) as Market[]).map(k => {
          const audit = row[k];
          return <section key={k} aria-label={markets[k] + " price coverage"}
            className="min-w-0 space-y-4 rounded-xl border border-stealth-700 p-3 sm:p-4">
            <h3 className="font-semibold text-white">{markets[k]}</h3>
            {audit ? <>
              <Measure label="Directional volume" matched={audit.pairs} total={audit.listed}
                first={audit.volume_advancing} second={audit.volume_declining} names={["Up shares", "Down shares"]} />
              <Measure label="52-week records" matched={audit.ranges} total={audit.listed}
                first={audit.new_highs} second={audit.new_lows} names={["New highs", "New lows"]} />
              {audit.additional_pairs != null && audit.additional_ranges != null && audit.checked_through && (
                <p className="border-t border-stealth-700 pt-3 text-xs leading-5 text-stealth-300">
                  Outside the fixed sample, {number(audit.additional_pairs)} listings have consecutive prices
                  and {number(audit.additional_ranges)} have a full 52-week history. Checked through {audit.checked_through}.
                </p>
              )}
            </> : <p className="text-sm text-amber-200">No coverage check for this market.</p>}
          </section>;
        })}
      </div> : <p className="text-sm text-amber-200">No coverage check for {day}. Select another completed session.</p>}
      <details className="text-xs leading-5 text-stealth-300">
        <summary className="cursor-pointer py-1 text-stealth-100">How the coverage check works</summary>
        <p className="mt-1 max-w-4xl">
          The full list comes from three Nasdaq Trader files published after the close. We match the daily price
          histories from Yahoo Finance to the symbol and listing market. In addition to the fixed samples,
          we rotate through up to 384 other exact tickers per night on each of NYSE and Nasdaq, including ETFs.
          Earlier coverage can grow when later checks confirm prices for the same security name, market and
          fund status. NYSE American has a separate check for additional exact tickers. The bars measure
          price availability here. The fixed stock samples and their performance figures stay separate.
        </p>
        <p className="mt-2 max-w-4xl">
          Up and down shares use the change from the previous session’s close. Unchanged shares are separate.
          NYSE and Nasdaq share totals must also agree with consolidated volume. A record requires an intraday
          high above or low below the prior 252 completed sessions. Ties do not count.
        </p>
      </details>
    </section>
  );
}
