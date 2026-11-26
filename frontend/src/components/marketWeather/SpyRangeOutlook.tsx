import { useEffect, useState } from "react";

interface Forecast {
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

const endpoint = "/market-weather-data/spy-outlook.json";
const percent = (v: number) => `${(100 * v).toFixed(2)}%`;
const usd = (v: number) => v.toLocaleString("en-US", { style: "currency", currency: "USD" });
const sessionDate = (date: string) => new Date(date + "T12:00:00Z").toLocaleDateString("en-US", {
  timeZone: "America/New_York", month: "short", weekday: "short", day: "numeric", year: "numeric",
});
const et = (date: string) => new Date(date).toLocaleString("en-US", {
  timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});

export default function SpyRangeOutlook() {
  const [outlook, setOutlook] = useState<Outlook | null>(null);
  const [failed, setFailed] = useState(false);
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
        if (!response.ok) throw new Error("Forecast unavailable");
        const payload: Outlook = await response.json();
        if (!Array.isArray(payload.recent) || !payload.tracking) throw new Error("Invalid forecast");
        if (!controller.signal.aborted) { setOutlook(payload); setFailed(false); }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally { pending = false; }
    };
    void read();
    const timer = window.setInterval(read, 300_000);
    const resume = () => { if (document.visibilityState === "visible") void read(); };
    document.addEventListener("visibilitychange", resume);
    return () => { controller.abort(); window.clearInterval(timer); document.removeEventListener("visibilitychange", resume); };
  }, []);

  const f = outlook?.latest;
  const stats = outlook?.tracking;
  const beforeOpen = f ? now < Date.parse(f.opens) : false;
  const afterClose = f ? now >= Date.parse(f.closes) : false;
  const shortSession = f && Date.parse(f.closes) - Date.parse(f.opens) < 6.5 * 3_600_000;
  return (
    <section aria-labelledby="spy-outlook-title" className="surface-card-strong p-4 sm:p-5">
      <h2 id="spy-outlook-title" className="text-lg font-semibold text-white">SPY session outlook</h2>
      {!f || !stats ? <p className="mt-2 text-sm text-stealth-300">
        {failed ? "The forecast feed is unavailable." : outlook ? "Waiting for the first pre-open forecast." : "Loading the SPY forecast…"}
      </p> : <>
        <p className="mt-1 text-sm text-stealth-300">
          {beforeOpen ? "Next session" : afterClose ? "Last published session" : "Current session"} · {sessionDate(f.target)}
          {shortSession ? ` · Early close at ${new Date(f.closes).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" })} ET` : ""}
        </p>
        <dl className="mt-4 grid gap-4 sm:grid-cols-[1.35fr_1fr_1fr]">
          <div>
            <dt className="text-sm font-medium text-stealth-200">Forecast high-to-low range · 80% interval</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums text-white">{percent(f.low)}–{percent(f.high)}</dd>
            <dd className="mt-1 text-sm text-stealth-300">{usd(f.low * f.close)}–{usd(f.high * f.close)} of movement · Median {percent(f.median)}</dd>
          </div>
          <div>
            <dt className="text-sm font-medium text-stealth-200">VIX / VIX3M</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums text-white">{f.vix_vix3m == null ? "Unavailable" : `${f.vix_vix3m.toFixed(3)}×`}</dd>
            {f.vix_vix3m != null && <dd className="mt-1 text-sm text-stealth-300">{f.vix_vix3m > 1 ? "Inverted · 1-month above 3-month" : f.vix_vix3m < 1 ? "1-month below 3-month" : "Flat · equal readings"}</dd>}
          </div>
          <div>
            <dt className="text-sm font-medium text-stealth-200">SPY liquidity stress</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums text-white">{f.liquidity == null ? "Unavailable" : `${f.liquidity.toFixed(2)}×`}</dd>
            <dd className="mt-1 text-sm text-stealth-300">Price movement per dollar traded vs. its recent baseline</dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-stealth-300">Inputs at the {sessionDate(f.origin)} close · Issued {et(f.issued_at)} ET
          {shortSession ? " · Calibration includes regular-length sessions." : ""}
        </p>
        {failed && <p className="mt-2 text-sm text-amber-200">Refresh unavailable. Showing the last loaded forecast.</p>}
        <details className="mt-4 border-t border-stealth-700 pt-3 text-sm text-stealth-200">
          <summary className="cursor-pointer font-medium">Forward tracking · {stats.scored} scored · {stats.issued - stats.scored} pending</summary>
          <div className="mt-2 space-y-2">
            {stats.scored > 0 ? <>
              <p>Inside the 80% interval on {stats.inside}/{stats.scored} sessions ({(100*stats.inside/stats.scored).toFixed(1)}%). Above {stats.above} · Below {stats.below}.</p>
              {stats.mean_crps != null && stats.baseline_crps != null && <p>Mean distribution error (CRPS) · Model {(100*stats.mean_crps).toFixed(3)} vs. trailing 60 sessions {(100*stats.baseline_crps).toFixed(3)} percentage points. Lower is better.</p>}
            </> : <p>The first result will appear after the target session closes and the daily range is available.</p>}
            <p className="text-xs text-stealth-300">Each forecast is saved before the regular session opens. Actual range is (session high − low) divided by the previous close.</p>
            <div className="overflow-x-auto"><table className="w-full text-left text-xs tabular-nums">
              <caption className="sr-only">Latest issued SPY forecasts and realized ranges</caption>
              <thead><tr>{["Session", "80% interval", "Actual range", "Result"].map(h => <th key={h} scope="col" className="py-1 pr-3">{h}</th>)}</tr></thead>
              <tbody>{outlook.recent.map(row => <tr key={row.target} className="border-t border-stealth-700">
                <th scope="row" className="py-1 pr-3 font-normal">{row.target}</th>
                <td className="pr-3">{percent(row.low)}–{percent(row.high)}</td>
                <td className="pr-3">{row.actual == null ? "—" : percent(row.actual)}</td>
                <td>{row.actual == null ? "Pending" : row.actual < row.low ? "Below" : row.actual > row.high ? "Above" : "Inside"}</td>
              </tr>)}</tbody>
            </table></div>
          </div>
        </details>
      </>}
    </section>
  );
}
