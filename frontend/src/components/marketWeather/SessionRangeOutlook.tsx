import { useEffect, useState, type ReactNode } from "react";
import DetailsDisclosure from "../ui/DetailsDisclosure";
import styles from "./SessionRangeOutlook.module.css";

interface Forecast {
  unit?: string;
  early_close?: boolean;
  lead?: number;
  vix_origin?: string | null;
  origin: string;
  target: string;
  opens: string;
  closes: string;
  issued_at: string;
  low: number;
  median: number;
  high: number;
  close: number;
  actual: number | null;
  vix_vix3m: number | null;
  liquidity: number | null;
}

interface Outlook {
  symbol?: string;
  message?: string;
  latest: Forecast | null;
  recent: Forecast[];
  tracking: {
    issued: number;
    scored: number;
    inside: number;
    above: number;
    below: number;
    mean_crps: number | null;
    baseline_crps: number | null;
  };
}


const percent = (v: number) => `${(100 * v).toFixed(2)}%`;
const movement = (value: number, unit: string) => {
  if (unit === "USD") return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: value < .1 ? 4 : 2 });
  return `${value.toLocaleString("en-US", { maximumFractionDigits: value < 1 ? 5 : 2 })} ${unit}`;
};
const sessionDate = (date: string) => new Date(date + "T12:00:00Z").toLocaleDateString("en-US", {
  timeZone: "America/New_York", month: "short", weekday: "short", day: "numeric", year: "numeric",
});
const et = (date: string) => new Date(date).toLocaleString("en-US", {
  timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});

function ContextReading({ label, value, children }: { label: string; value: string | null; children?: ReactNode }) {
  return (
    <div>
      <dt className={styles.label}>{label}</dt>
      <dd className={value === null ? "my-1 text-base font-medium text-stealth-300" : styles.multiple}>
        {value === null ? "Unavailable" : <>{value}<small className="ml-0.5 text-stealth-300">×</small></>}
      </dd>
      {children && <dd className="text-sm text-stealth-300">{children}</dd>}
    </div>
  );
}

export default function SessionRangeOutlook({ symbol }: { symbol: string }) {
  const [outlook, setOutlook] = useState<Outlook | null>(null);
  const [failure, setFailure] = useState("");
  const isSpy = symbol === "SPY";
  const endpoint = isSpy ? "/market-weather-data/spy-outlook.json" : `/market-weather-data/outlook?symbol=${encodeURIComponent(symbol)}`;
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const read = async () => {
      if (pending || controller.signal.aborted) return;
      pending = true;
      setNow(Date.now());
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        const payload: Outlook = await response.json();
        if (!response.ok) throw new Error(payload.message || "The forecast feed is unavailable.");
        if (!isSpy && payload.symbol !== symbol) throw new Error("The forecast feed returned a different instrument.");
        if (!Array.isArray(payload.recent) || !payload.tracking) throw new Error("Invalid forecast");
        if (!controller.signal.aborted) { setOutlook(payload); setFailure(""); }
      } catch (err) {
        if (!controller.signal.aborted) setFailure(err instanceof Error && !err.message.includes("JSON") ? err.message : "The forecast feed is unavailable.");
      } finally { pending = false; }
    };
    void read();
    const timer = window.setInterval(read, 300_000);
    const resume = () => { if (document.visibilityState === "visible") void read(); };
    document.addEventListener("visibilitychange", resume);
    return () => { controller.abort(); window.clearInterval(timer); document.removeEventListener("visibilitychange", resume); };
  }, [endpoint, isSpy, symbol]);

  const f = outlook?.latest;
  const stats = outlook?.tracking;
  const beforeOpen = f ? now < Date.parse(f.opens) : false;
  const afterClose = f ? now >= Date.parse(f.closes) : false;
  const shortSession = f?.early_close ?? (isSpy && f && Date.parse(f.closes) - Date.parse(f.opens) < 6.5 * 3_600_000);
  const medianPosition = f && f.high > f.low ? 100 * (f.median - f.low) / (f.high - f.low) : null;
  return (
    <section aria-labelledby="session-outlook-title" className="surface-card-strong px-4 text-stealth-50 tabular-nums md:px-6">
      <header className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1 border-b border-stealth-700 py-3">
        <h2 id="session-outlook-title" className="text-lg font-bold tracking-tight">{symbol} session outlook</h2>
        {f && <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-stealth-300">
          <span>{beforeOpen ? "Next session" : afterClose ? "Last published session" : "Current session"} · <time dateTime={f.target}>{sessionDate(f.target)}</time></span>
          {shortSession && <span className="text-[var(--field-caution)]">Early close {new Date(f.closes).toLocaleTimeString("en-US", {
            timeZone: "America/New_York", hour: "numeric", minute: "2-digit",
          })} ET</span>}
        </div>}
      </header>
      {!f || !stats ? <p className="py-3 text-sm" role="status">
        {failure || outlook?.message || (outlook ? "Waiting for the first pre-open forecast." : `Loading the ${symbol} forecast…`)}
      </p> : <>
        <div className="grid items-center gap-4 py-4 md:grid-cols-[1fr_1.15fr] md:gap-6 lg:gap-10">
          <div className="min-w-0">
            <h3 className={styles.label}>High-to-low range · 80% interval</h3>
            <p className={styles.interval}>{percent(f.low)}<span className="mx-1 font-normal text-stealth-500">–</span>{percent(f.high)}</p>
            <p className="text-sm text-stealth-300">{movement(f.low * f.close, f.unit ?? "USD")}–{movement(f.high * f.close, f.unit ?? "USD")} of movement{f.lead === 2 ? " at the input close" : ""}</p>
            <div className="max-w-sm">
              {medianPosition !== null && <div className={styles.rail} aria-hidden="true">
                <span className={styles.marker} style={{ left: `${medianPosition}%` }} />
              </div>}
              <p className="w-max text-xs text-stealth-300" style={medianPosition === null ? undefined : {
                marginInlineStart: `clamp(3.5rem, ${medianPosition}%, calc(100% - 3.5rem))`,
              }}>Median <strong className="text-stealth-50">{percent(f.median)}</strong></p>
            </div>
          </div>
          <dl className="grid grid-cols-2 items-start gap-4 self-stretch border-t border-stealth-700 pt-4 md:gap-6 md:border-l md:border-t-0 md:pl-6 md:pt-1">
            <ContextReading label="Market VIX / VIX3M" value={f.vix_vix3m?.toFixed(3) ?? null}>
              {f.vix_vix3m != null && (f.vix_vix3m > 1
                ? <><strong className="text-[var(--field-caution)]">Inverted</strong> · 1-month above 3-month</>
                : f.vix_vix3m < 1 ? "1-month below 3-month" : "Flat · equal readings")}
              {f.vix_origin && f.vix_origin !== f.origin && <span className="block">As of {sessionDate(f.vix_origin)}</span>}
            </ContextReading>
            <ContextReading label={`${symbol} liquidity stress`} value={f.liquidity?.toFixed(2) ?? null}>
              Price movement per dollar traded vs. its recent baseline
            </ContextReading>
          </dl>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 pb-4 text-xs text-stealth-300">
          <span>Inputs at the {sessionDate(f.origin)} close</span>
          <span>Issued <time dateTime={f.issued_at}>{et(f.issued_at)} ET</time></span>
          {shortSession && <span>Calibration includes regular-length sessions.</span>}
        </div>
        {(failure || outlook.message) && <p className="pb-3 text-sm" role="status">{failure || outlook.message} Showing the last saved forecast.</p>}
        <DetailsDisclosure label="Forward tracking" inlinePreview preview={`${stats.scored} scored · ${stats.issued - stats.scored} pending`}>
          <div className="space-y-2 pb-2 text-sm text-stealth-200">
            {stats.scored > 0 ? <>
              <p>Inside the 80% interval on {stats.inside}/{stats.scored} sessions ({(100*stats.inside/stats.scored).toFixed(1)}%). Above {stats.above} · Below {stats.below}.</p>
              {stats.mean_crps != null && stats.baseline_crps != null && <p>Mean distribution error (CRPS) · Model {(100*stats.mean_crps).toFixed(3)} vs. trailing 60 sessions {(100*stats.baseline_crps).toFixed(3)} percentage points. Lower is better.</p>}
            </> : <p>The first result will appear after the target session closes and the daily range is available.</p>}
            <p className="text-stealth-300">{isSpy ? "SPY uses its frozen three-input model with 252-session calibration." : `The ${symbol} interval scales its trailing 20-session average range using up to 252 completed targets for this instrument. Inputs precede the target by ${f.lead ?? 1} trading session${f.lead === 2 ? "s" : ""}.`}</p>
            <p className="text-stealth-300">Each forecast is saved before the regular session opens. Actual range is (session high − low) divided by the previous close.</p>
            <table className={`${styles.history} w-full text-left text-xs sm:text-sm`}>
              <caption className="sr-only">Latest issued {symbol} forecasts and realized ranges</caption>
              <thead className="text-stealth-300"><tr>{["Session", "80% interval", "Actual range", "Result"].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
              <tbody>{outlook.recent.map(row => <tr key={row.target}>
                <th scope="row" className="font-medium">{row.target}</th>
                <td>{percent(row.low)}–{percent(row.high)}</td>
                <td>{row.actual == null ? "—" : percent(row.actual)}</td>
                <td>{row.actual == null ? "Pending" : row.actual < row.low ? "Below" : row.actual > row.high ? "Above" : "Inside"}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </DetailsDisclosure>
      </>}
    </section>
  );
}
