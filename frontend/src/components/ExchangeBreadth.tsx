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

type CollectionRun = {
  session: string;
  slot: number;
  status: "running" | "verified" | "incomplete" | "failed" | "unconfirmed";
  started_at: string;
  finished_at?: string;
  markets?: Partial<Record<Market, { verified: boolean; attempted?: number }>>;
};
export type Collector = {
  registration?: { registered_at: string; directory_due: string; collection_due: string };
  scheduled?: CollectionRun;
  backfill?: CollectionRun;
};

function CollectorStatus({ collector }: { collector: Collector }) {
  const run = collector.scheduled ?? collector.backfill;
  const stamp = run?.finished_at ?? run?.started_at;
  const time = stamp ? new Date(stamp).toLocaleString("en-US", {
    timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }) : "";
  return (
    <div className="space-y-1 rounded-lg bg-stealth-900/60 px-3 py-2 text-xs leading-5 text-stealth-300"
      role="status" aria-label="Price collector">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <strong className="text-stealth-100">Nightly price checks</strong>
        {collector.registration && <span>Scheduled for 7:05 and 11:05 p.m. ET on trading days</span>}
      </div>
      {run && <p>
        <span className={run.status === "verified" ? "text-emerald-300" : "text-amber-200"}>
          {collector.scheduled ? "Scheduled pass " + run.slot : "Backfill"} {run.status}
        </span>{" \u00b7 "}Session {run.session}{" \u00b7 "}{time} ET
        {run.markets?.nyse && run.markets?.nasdaq && <span>
          {" \u00b7 "}Additional tickers checked for this session {" "}
          NYSE {number(run.markets.nyse.attempted ?? 0)}, Nasdaq {number(run.markets.nasdaq.attempted ?? 0)}
        </span>}
      </p>}
      {!collector.scheduled && <p>No scheduled run recorded yet.</p>}
    </div>
  );
}

export default function ExchangeBreadth({ history, sessions, collector }: {
  history: BreadthDay[]; sessions: string[]; collector?: Collector;
}) {
  const [selected, setSelected] = useState("");
  const days = new Map(history.map(row => [row.date, row]));
  const latest = sessions[sessions.length - 1];
  const lastChecked = history[history.length - 1]?.date;
  const day = sessions.includes(selected) ? selected : lastChecked ?? latest;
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
      {collector && <CollectorStatus collector={collector} />}
      {lastChecked && lastChecked !== latest && <p className="text-sm text-amber-200">
        The latest completed session ({latest}) is awaiting a coverage check. Showing {day}.
      </p>}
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
          we check up to 384 other exact tickers per pass on each of NYSE and Nasdaq, including ETFs. The second
          pass retries missed work or checks another group. Verification confirms the saved results for each
          run. The listing counts below each measure show the available coverage.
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
