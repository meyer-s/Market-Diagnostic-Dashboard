import { useState } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import ExchangeBreadth, { type BreadthDay, type Collector } from "./ExchangeBreadth";
import ExchangeCoverage, { type Directory, type Consolidated } from "./ExchangeCoverage";
import ListingBreadth, { type Samples } from "./ListingBreadth";
import { useApi } from "../hooks/useApi";

type Dated = { date: string };
type Count = Dated & { advancing: number; declining: number; unchanged: number };
type Venue = "nyse" | "nasdaq" | "american";
type Volume = Dated & Record<Venue, number>;
type Gap = Dated & { gap: "counts_missing" | "no_comparison" | "volume_mismatch" };
type Series<T> = {
  latest: string | null;
  checked_at: string | null;
  sessions_behind: number | null;
  stale: boolean;
  history: T[];
};
export type ExchangeReport = {
  sessions: string[];
  window_days: number;
  samples?: Samples;
  breadth?: BreadthDay[];
  collector?: Collector;
  directory?: Directory[];
  consolidated?: Consolidated[];
  issues: Series<Count | Gap>;
  venues: Series<Volume>;
};

const venues = { nyse: "NYSE", nasdaq: "Nasdaq", american: "NYSE American" };
const reasons = {
  counts_missing: "Counts missing or invalid",
  no_comparison: "No Cboe comparison",
  volume_mismatch: "Volume or trade count mismatch",
};
const count = (value: number) => value.toLocaleString("en-US");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const axis = { tick: { fill: "#a9b8ca", fontSize: 11 }, axisLine: false, tickLine: false };
const tooltip = { background: "#0c1727", border: "1px solid #42556c", borderRadius: 8, fontSize: 12 };
const shortDay = (date: string) => date.slice(5);
const chartValue = (value: number) => count(value);

function Coverage({ series, total, valid }: { series: Series<Dated>; total: number; valid: number }) {
  const lag = series.sessions_behind;
  const checked = series.checked_at ? new Date(series.checked_at).toLocaleString("en-US", {
    timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }) : "";
  return (
    <p className="mt-1 text-xs leading-5 text-stealth-300">
      {valid} of {total} completed sessions
      {checked && <span> · Checked {checked} ET</span>}
      {series.stale && series.latest && <span className="text-amber-200"> · Historical only</span>}
      {!!lag && <span className="text-amber-200"> · {lag} session{lag === 1 ? "" : "s"} behind</span>}
    </p>
  );
}

export function ExchangePanels({ data }: { data: ExchangeReport }) {
  const [venue, setVenue] = useState<Venue>("nyse");
  const issues = new Map(data.issues.history.map(row => [row.date, row]));
  const volumes = new Map(data.venues.history.map(row => [row.date, row]));
  const rows = data.sessions.map(date => {
    const entry = issues.get(date);
    const volume = volumes.get(date);
    const valid = entry && !("gap" in entry) ? entry : undefined;
    return {
      date, ...valid, volume,
      net: valid ? valid.advancing - valid.declining : null,
      shares: volume?.[venue] ?? null,
      reason: entry && "gap" in entry ? reasons[entry.gap] : "No report",
    };
  });
  const good = rows.filter(row => row.net !== null);
  const recent = good[good.length - 1];
  const activity = rows.filter(row => row.shares !== null);
  const last = activity[activity.length - 1];
  const gaps = rows.filter(row => row.net === null && issues.has(row.date));
  return (
    <section className="min-w-0 space-y-3" aria-label="Reported exchange history">
      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <section className="primary-card min-w-0 p-4 sm:p-5" aria-label="Nasdaq listed issues">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-white">Nasdaq advances &amp; declines</h2>
            <a className="text-xs text-sky-300 underline" href="https://www.nasdaqtrader.com/Trader.aspx?id=DailyMarketFiles"
              target="_blank" rel="noreferrer">Nasdaq Trader</a>
          </div>
          <Coverage series={data.issues} valid={good.length} total={rows.length} />
          {recent ? <>
            <dl className="mt-4 grid grid-cols-3 gap-2 tabular-nums">
              {([["Advancing", recent.advancing, "text-emerald-300"], ["Declining", recent.declining, "text-rose-300"],
                ["Unchanged", recent.unchanged, "text-stealth-200"]] as const).map(([name, value, color]) => (
                <div key={name}><dt className="text-xs text-stealth-300">{name}</dt>
                  <dd className={"text-xl font-semibold " + color}>{count(value!)}</dd></div>
              ))}
            </dl>
            <p className="mt-2 text-xs text-stealth-300">{recent.date} · Net advances {count(recent.net!)}</p>
            <div className="mt-3 h-48 min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={rows} accessibilityLayer aria-label="Daily Nasdaq advancing and declining issue counts">
                  <CartesianGrid vertical={false} stroke="#314054" strokeDasharray="3 3" />
                  <XAxis {...axis} dataKey="date" tickFormatter={shortDay} minTickGap={24} />
                  <YAxis {...axis} width={42} tickFormatter={value => compact.format(value)} />
                  <Tooltip contentStyle={tooltip} formatter={chartValue} />
                  <Line dataKey="advancing" name="Advancing" stroke="#6ee7b7" strokeWidth={1.6} dot={false} connectNulls={false} isAnimationActive={false} />
                  <Line dataKey="declining" name="Declining" stroke="#fda4af" strokeWidth={1.6} dot={false} connectNulls={false} isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <p className="mt-2 text-xs leading-5 text-stealth-300">
              Counts cover Nasdaq-listed issues across trading venues. Days without usable counts leave a gap.
            </p>
            {gaps.length > 0 && <details className="mt-2 text-xs text-amber-200">
              <summary className="cursor-pointer py-1">{gaps.length} withheld session{gaps.length === 1 ? "" : "s"}</summary>
              <ul>{gaps.map(row => <li className="py-1" key={row.date}>{row.date} · {row.reason}</li>)}</ul>
            </details>}
          </> : <p className="mt-4 text-sm text-amber-200">No usable Nasdaq issue counts in this window.</p>}
        </section>
        <section className="primary-card min-w-0 p-4 sm:p-5" aria-label="Trading venue volume">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-white">Shares traded by venue</h2>
            <a className="text-xs text-sky-300 underline" href="https://www.cboe.com/markets/us/equities/market-statistics/historical-market-volume/"
              target="_blank" rel="noreferrer">Cboe</a>
          </div>
          <Coverage series={data.venues} valid={activity.length} total={rows.length} />
          {last ? <>
            <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Trading venue">
              {(Object.keys(venues) as Venue[]).map(key => (
                <button key={key} type="button" aria-pressed={key === venue} onClick={() => setVenue(key)}
                  className={"min-h-10 rounded-lg border px-2 text-xs font-semibold " + (key === venue
                    ? "border-sky-400/50 bg-sky-400/10 text-sky-200" : "border-stealth-700 text-stealth-300 hover:text-white")}>
                  {venues[key]}
                </button>
              ))}
            </div>
            <p className="mt-3 text-xs text-stealth-300">{last.date} · <span className="tabular-nums text-sky-200">{count(last.shares!)} shares</span></p>
            <div className="mt-3 h-48 min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={rows} accessibilityLayer aria-label={venues[venue] + " daily executed share volume"}>
                  <CartesianGrid vertical={false} stroke="#314054" strokeDasharray="3 3" />
                  <XAxis {...axis} dataKey="date" tickFormatter={shortDay} minTickGap={24} />
                  <YAxis {...axis} width={44} tickFormatter={value => compact.format(value)} />
                  <Tooltip contentStyle={tooltip} cursor={{ fill: "#1e293b" }} formatter={chartValue} />
                  <Bar name="Shares" dataKey="shares" fill="#7dd3fc" isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <p className="mt-2 text-xs leading-5 text-stealth-300">
              All shares executed on the selected exchange, regardless of where the security is listed.
              These totals cannot identify up or down volume.
            </p>
          </> : <p className="mt-4 text-sm text-amber-200">No usable venue volumes in this window.</p>}
        </section>
      </div>
      <details className="surface-card min-w-0 px-4">
        <summary className="cursor-pointer py-3 text-sm font-medium text-stealth-200">Daily figures and verification · {rows.length} sessions</summary>
        <p className="mb-3 max-w-4xl text-xs leading-5 text-stealth-300">
          Cboe venue totals must match their three tape components. We withhold Nasdaq issue counts when
          consolidated shares or trades differ by more than 2% from Cboe’s totals for Nasdaq-listed securities
          (Tape C). This check can flag a suspect date but cannot confirm the direction of each stock.
          A dash means the observation is missing.
        </p>
        <div className="mb-4 max-h-96 overflow-auto" tabIndex={0} role="region" aria-label="Daily exchange readings">
          <table className="w-full whitespace-nowrap text-right text-xs tabular-nums">
            <thead className="sticky top-0 bg-stealth-950 text-stealth-300"><tr>
              {["Session", "Advancing", "Declining", "Unchanged", "NYSE shares", "Nasdaq shares", "NYSE American shares"].map(label =>
                <th scope="col" key={label} className="px-3 py-2">{label}</th>)}
            </tr></thead>
            <tbody>{[...rows].reverse().map(row => <tr key={row.date} className="border-t border-stealth-800 text-stealth-200">
              <th scope="row" className="px-3 py-2">{row.date}</th>
              {row.net == null ? <td colSpan={3} className="px-3 text-center text-amber-200">{row.reason}</td>
                : [row.advancing, row.declining, row.unchanged].map((n, idx) => <td key={idx} className="px-3">{count(n!)}</td>)}
              {(["nyse", "nasdaq", "american"] as const).map(key =>
                <td key={key} className="px-3">{row.volume ? count(row.volume[key]) : "—"}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

export default function ExchangeHistory({ days }: { days: number }) {
  const { data, loading, error, refetch } = useApi<ExchangeReport>(
    "/market-internals/reported-history?days=" + days, { retainPreviousData: false },
  );
  if (loading) return <p role="status" className="text-sm text-stealth-300">Loading daily exchange reports…</p>;
  const hasData = data && (data.issues.latest || data.venues.latest || data.directory?.length
    || data.consolidated?.length || Object.keys(data.samples ?? {}).length);
  if (error || !data || data.window_days !== days || !hasData) {
    return <p className="text-sm text-amber-200">Daily exchange reports are unavailable.{" "}
      <button className="underline" type="button" onClick={refetch}>Retry reports</button></p>;
  }
  return <>
    {data.breadth && <ExchangeBreadth key={days} history={data.breadth} sessions={data.sessions} collector={data.collector} />}
    <ExchangeCoverage directory={data.directory} consolidated={data.consolidated} sessions={data.sessions} />
    {(data.issues.latest || data.venues.latest) && <ExchangePanels data={data} />}
    {data.samples && <ListingBreadth samples={data.samples} sessions={data.sessions} />}
  </>;
}
