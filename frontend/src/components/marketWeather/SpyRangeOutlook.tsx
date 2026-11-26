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
  const medianPosition = f && f.high > f.low ? 100 * (f.median - f.low) / (f.high - f.low) : null;
  return (
    <section aria-labelledby="spy-outlook-title" className="surface-card-strong spy-outlook">
      <header className="spy-outlook__header">
        <h2 id="spy-outlook-title">SPY session outlook</h2>
        {f && <div className="spy-outlook__session">
          <span>{beforeOpen ? "Next session" : afterClose ? "Last published session" : "Current session"} · <time dateTime={f.target}>{sessionDate(f.target)}</time></span>
          {shortSession && <span className="spy-outlook__early">Early close {new Date(f.closes).toLocaleTimeString("en-US", {
            timeZone: "America/New_York", hour: "numeric", minute: "2-digit",
          })} ET</span>}
        </div>}
      </header>
      {!f || !stats ? <p className="spy-outlook__notice">
        {failed ? "The forecast feed is unavailable." : outlook ? "Waiting for the first pre-open forecast." : "Loading the SPY forecast…"}
      </p> : <>
        <div className="spy-outlook__body">
          <div className="spy-outlook__forecast">
            <h3 className="spy-outlook__label">High-to-low range · 80% interval</h3>
            <p className="spy-outlook__interval">{percent(f.low)}<span className="spy-outlook__dash">–</span>{percent(f.high)}</p>
            <p className="spy-outlook__dollars">{usd(f.low * f.close)}–{usd(f.high * f.close)} of movement</p>
            <div className="spy-outlook__distribution">
              {medianPosition !== null && <div className="spy-outlook__scale" aria-hidden="true">
                <span style={{ left: `${medianPosition}%` }} />
              </div>}
              <p className="spy-outlook__median" style={medianPosition === null ? undefined : {
                marginInlineStart: `clamp(3.5rem, ${medianPosition}%, calc(100% - 3.5rem))`,
              }}>Median <strong>{percent(f.median)}</strong></p>
            </div>
          </div>
          <dl className="spy-outlook__context">
            <div>
              <dt className="spy-outlook__label">VIX / VIX3M</dt>
              <dd className="spy-outlook__value">{f.vix_vix3m == null ? <span className="spy-outlook__missing">Unavailable</span> : <>{f.vix_vix3m.toFixed(3)}<small>×</small></>}</dd>
              {f.vix_vix3m != null && <dd className="spy-outlook__explanation">{f.vix_vix3m > 1
                ? <><strong className="spy-outlook__inverted">Inverted</strong> · 1-month above 3-month</>
                : f.vix_vix3m < 1 ? "1-month below 3-month" : "Flat · equal readings"}</dd>}
            </div>
            <div>
              <dt className="spy-outlook__label">SPY liquidity stress</dt>
              <dd className="spy-outlook__value">{f.liquidity == null ? <span className="spy-outlook__missing">Unavailable</span> : <>{f.liquidity.toFixed(2)}<small>×</small></>}</dd>
              <dd className="spy-outlook__explanation">Price movement per dollar traded vs. its recent baseline</dd>
            </div>
          </dl>
        </div>
        <div className="spy-outlook__source">
          <span>Inputs at the {sessionDate(f.origin)} close</span>
          <span>Issued <time dateTime={f.issued_at}>{et(f.issued_at)} ET</time></span>
          {shortSession && <span>Calibration includes regular-length sessions.</span>}
        </div>
        {failed && <p className="spy-outlook__notice">Refresh unavailable. Showing the last loaded forecast.</p>}
        <details className="spy-outlook__tracking">
          <summary><span className="spy-outlook__toggle">Forward tracking</span><span className="spy-outlook__counts">{stats.scored} scored · {stats.issued - stats.scored} pending</span></summary>
          <div className="spy-outlook__history">
            {stats.scored > 0 ? <>
              <p>Inside the 80% interval on {stats.inside}/{stats.scored} sessions ({(100*stats.inside/stats.scored).toFixed(1)}%). Above {stats.above} · Below {stats.below}.</p>
              {stats.mean_crps != null && stats.baseline_crps != null && <p>Mean distribution error (CRPS) · Model {(100*stats.mean_crps).toFixed(3)} vs. trailing 60 sessions {(100*stats.baseline_crps).toFixed(3)} percentage points. Lower is better.</p>}
            </> : <p>The first result will appear after the target session closes and the daily range is available.</p>}
            <p className="spy-outlook__explanation">Each forecast is saved before the regular session opens. Actual range is (session high − low) divided by the previous close.</p>
            <table>
              <caption className="sr-only">Latest issued SPY forecasts and realized ranges</caption>
              <thead><tr>{["Session", "80% interval", "Actual range", "Result"].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
              <tbody>{outlook.recent.map(row => <tr key={row.target}>
                <th scope="row">{row.target}</th>
                <td>{percent(row.low)}–{percent(row.high)}</td>
                <td>{row.actual == null ? "—" : percent(row.actual)}</td>
                <td>{row.actual == null ? "Pending" : row.actual < row.low ? "Below" : row.actual > row.high ? "Above" : "Inside"}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </details>
      </>}
    </section>
  );
}
