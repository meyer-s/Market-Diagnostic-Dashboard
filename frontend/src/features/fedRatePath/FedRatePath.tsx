import { type ChangeEvent, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import AccessibleChartFrame from "../../components/ui/AccessibleChartFrame";
import DataScroller from "../../components/ui/DataScroller";
import DetailsDisclosure from "../../components/ui/DetailsDisclosure";
import PageHeader from "../../components/ui/PageHeader";
import PageState from "../../components/ui/PageState";
import { useApi } from "../../hooks/useApi";
import { commonGridProps, commonXAxisProps, commonYAxisProps } from "../../utils/chartUtils";
import { type MarketBar, type RateFix, buildSnapshots, calculateResearch, calendarThrough, makeExample, parseMarketCsv } from "./model";
import "./fed-rate-path.css";

type Feed = { reference: RateFix[]; rows: MarketBar[]; configured: boolean };
const example = makeExample();
const dateLabel = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const dateShort = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const monthLabel = new Intl.DateTimeFormat("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });
const utc = (date: string) => new Date(date + "T00:00:00Z");
const rate = (value: number) => value.toFixed(2) + "%";
const range = (low: number, high: number) => `${low.toFixed(2)}–${rate(high)}`;
const signed = (value: number, digits = 1) => {
  const magnitude = Number(Math.abs(value).toFixed(digits));
  return (magnitude ? value < 0 ? "−" : "+" : "") + magnitude.toFixed(digits);
};
const sources = {
  cme: "https://www.cmegroup.com/articles/2023/understanding-the-cme-group-fedwatch-tool-methodology.html",
  nyfed: "https://www.newyorkfed.org/markets/reference-rates/effr",
  calendar: "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
  revision: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261112a.htm",
};

function Stat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="fed-path-stat">
      <dt>{label}</dt>
      <dd><strong>{value}</strong><span>{detail}</span></dd>
    </div>
  );
}

function repricingDetail(repricing: { date: string; bp: number } | null) {
  if (!repricing) return "Comparable sessions unavailable";
  const change = Math.abs(repricing.bp) >= 10
    ? repricing.bp > 0 ? "Large dovish move" : "Large hawkish move"
    : repricing.bp > 0.05 ? "More easing" : repricing.bp < -0.05 ? "More tightening" : "Little change";
  return `${change} · ${dateLabel.format(utc(repricing.date))}`;
}

export default function FedRatePath() {
  const { data, loading, error, refetch } = useApi<Feed>("/fed-rate-path");
  const [mode, setMode] = useState<"example" | "feed" | "import" | null>(null);
  const [input, setInput] = useState<{ name: string; rows: MarketBar[] } | null>(null);
  const [fileError, setFileError] = useState("");
  const [session, setSession] = useState("");
  const [meetingDate, setMeetingDate] = useState("");
  const official = data?.reference ?? [];
  const currentFix = official.at(-1);
  const selectedMode = mode ?? (data?.rows.length ? "feed" : "example");
  const demo = selectedMode === "example";
  const rows = demo ? example.rows : selectedMode === "import" ? input?.rows : data?.rows;
  const fixes = demo ? example.fixes : data?.reference;
  const history = useMemo(() => rows && fixes ? buildSnapshots(rows, fixes) : [], [rows, fixes]);
  const sessions = history.filter((entry) => entry.snapshot?.meetings.length);
  const newest = sessions.at(-1)?.date ?? "";
  const index = history.findIndex((entry) => entry.date === (session || newest) && entry.snapshot?.meetings.length);
  const activeIndex = index >= 0 ? index : history.findIndex((entry) => entry.date === newest);
  const snapshot = history[activeIndex]?.snapshot;
  const activeMeeting = snapshot?.meetings.find((meeting) => meeting.date === meetingDate) ?? snapshot?.meetings[0];
  const research = snapshot && calculateResearch(history, fixes ?? [], activeIndex);
  const baseline = snapshot ? (snapshot.fix.low + snapshot.fix.high) / 2 : 0;
  const lastMeeting = snapshot?.meetings.at(-1);
  const easing = lastMeeting ? (baseline - lastMeeting.midpoint) * 100 : 0;
  const curve = snapshot ? [
    { time: utc(snapshot.date).getTime(), midpoint: baseline },
    ...snapshot.meetings.map((meeting) => ({ time: utc(meeting.date).getTime(), midpoint: meeting.midpoint })),
  ] : [];
  const tickInterval = Math.ceil(curve.length / 4);
  const timeTicks = curve.filter((_, index) => index % tickInterval === 0).map(({ time }) => time);

  function pickMode(next: typeof selectedMode) {
    setMode(next);
    setSession("");
    setMeetingDate("");
    setFileError("");
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > 600_000) throw new Error("Choose a CSV under 600 KB.");
      const imported = parseMarketCsv(await file.text());
      setInput({ name: file.name, rows: imported });
      pickMode("import");
    } catch (failure) {
      setFileError(failure instanceof Error ? failure.message : "The file could not be read.");
    }
  }

  const probabilityRows = activeMeeting?.outcomes.filter((outcome) => outcome.probability >= 0.0005) ?? [];
  const observedDate = snapshot && dateLabel.format(utc(snapshot.date));
  return (
    <div className="page-shell page-stack fed-path">
      <PageHeader
        title="Fed Rate Path"
        description="What Fed funds futures imply for each policy decision, how that pricing changed, and how gold moved alongside it."
        meta={currentFix && (
          <span>Official target range {range(currentFix.low, currentFix.high)} · EFFR {rate(currentFix.effr)} · {dateLabel.format(utc(currentFix.date))}</span>
        )}
      />

      <div className="fed-path-controls">
        <label className="fed-path-control">
          Data source
          <select value={selectedMode} onChange={(event) => pickMode(event.target.value as typeof selectedMode)}>
            <option value="example">Illustrative data</option>
            <option value="feed" disabled={!data?.configured}>Published snapshots</option>
            {input && <option value="import">Imported CSV</option>}
          </select>
        </label>
        {snapshot && (
          <label className="fed-path-control">
            Snapshot date
            <select value={snapshot.date} onChange={(event) => { setSession(event.target.value); setMeetingDate(""); }}>
              {[...sessions].reverse().map((entry) => (
                <option key={entry.date} value={entry.date}>{dateLabel.format(utc(entry.date))}</option>
              ))}
            </select>
          </label>
        )}
        <label className="fed-path-upload field-button field-button-secondary">
          Import price CSV
          <input type="file" accept=".csv,text/csv" onChange={importFile} />
        </label>
        <a href="#fed-path-format">CSV format</a>
      </div>
      {fileError && <PageState variant="error" title="CSV could not be imported" message={fileError} />}
      {demo && (
        <div className="fed-path-notice" role="status">
          <strong>Illustrative data</strong>
          <span>These prices and model results are synthetic. {data?.configured ? "Select Published snapshots to use the configured feed." : "Import a price CSV to calculate the market path."}</span>
        </div>
      )}
      {selectedMode === "import" && input && (
        <div className="fed-path-notice"><strong>{input.name}</strong><span>Price data stays in this browser session.</span></div>
      )}
      {(!demo && !snapshot) && (
        <PageState
          variant={loading ? "loading" : error ? "error" : "empty"}
          title={loading ? "Loading reference rates" : "Market path unavailable"}
          message={selectedMode === "import"
            ? "A snapshot needs a matching published EFFR and a contiguous run of monthly futures closes from the session month through a scheduled decision."
            : "No usable settlement snapshots have arrived from the configured feed."}
          actions={error && <button type="button" className="field-button field-button-secondary" onClick={refetch}>Retry reference feed</button>}
        />
      )}
      {snapshot && research && activeMeeting && (
        <>
          {!demo && newest !== history.at(-1)?.date && (
            <div className="fed-path-notice" role="status"><strong>Latest usable snapshot {dateLabel.format(utc(newest))}</strong><span>A newer session has incomplete inputs.</span></div>
          )}
          {!snapshot.complete && (
            <div className="fed-path-notice"><strong>Partial horizon</strong><span>The available curve reaches {dateLabel.format(utc(lastMeeting!.date))}. Twelve-month easing requires all 13 monthly contracts and calendar coverage.</span></div>
          )}
          <dl className="fed-path-stats">
            <Stat label="12-month easing"
              value={snapshot.complete ? signed(easing) + " bp" : "—"}
              detail={snapshot.complete && lastMeeting ? `Through ${dateLabel.format(utc(lastMeeting.date))}` : "Full curve unavailable"} />
            <Stat label="1-session repricing" value={research.day ? signed(research.day.bp) + " bp" : "—"} detail={repricingDetail(research.day)} />
            <Stat label="5-session repricing" value={research.week ? signed(research.week.bp) + " bp" : "—"} detail={repricingDetail(research.week)} />
            <Stat label="Gold sensitivity" value={research.beta === null ? "—" : signed(research.beta, 2) + "%"}
              detail={research.beta === null ? `${research.pairs} matched moves · 30 required` : `Per +10 bp of easing · ${research.pairs} matched moves`} />
          </dl>

          <div className="fed-path-grid">
            <AccessibleChartFrame
              title="Implied policy path"
              description={`Target midpoint after each policy decision · ${observedDate} close`}
              summary={`Starting target ${range(snapshot.fix.low, snapshot.fix.high)} · EFFR fix ${rate(snapshot.fix.effr)} on ${dateLabel.format(utc(snapshot.fix.date))}`}
              dataTable={(
                <table className="fed-path-table">
                  <caption className="sr-only">Implied policy path</caption>
                  <thead><tr><th scope="col">Decision date</th><th scope="col">Midpoint</th><th scope="col">EFFR</th><th scope="col">Change</th></tr></thead>
                  <tbody>{snapshot.meetings.map((meeting) => (
                    <tr key={meeting.date}>
                      <th scope="row">{dateLabel.format(utc(meeting.date))}</th>
                      <td>{rate(meeting.midpoint)}</td><td>{rate(meeting.impliedEffr)}</td><td>{signed(meeting.changeBp)} bp</td>
                    </tr>
                  ))}</tbody>
                </table>
              )}
            >
              <div className="fed-path-plot">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <LineChart data={curve} margin={{ top: 8, left: 0, right: 10, bottom: 4 }}>
                    <CartesianGrid {...commonGridProps} vertical={false} />
                    <XAxis {...commonXAxisProps} dataKey="time" type="number" scale="time" domain={["dataMin", "dataMax"]}
                      ticks={timeTicks} padding={{ left: 12, right: 12 }}
                      tickFormatter={(value: number) => monthLabel.format(new Date(value))} minTickGap={20} />
                    <YAxis {...commonYAxisProps} width={51} domain={[(value: number) => value - 0.08, (value: number) => value + 0.08]}
                      tickFormatter={(value: number) => rate(value)} />
                    <ReferenceLine y={baseline} stroke="var(--field-text-muted)" strokeDasharray="4 4" />
                    <Tooltip labelFormatter={(value) => dateShort.format(new Date(Number(value)))} formatter={(value) => rate(Number(value))}
                      contentStyle={{ background: "var(--field-surface)", borderColor: "var(--field-border)" }} />
                    <Line type="stepAfter" dataKey="midpoint" name="Implied midpoint" stroke="var(--fed-accent)"
                      strokeWidth={2.5} dot={{ r: 3 }} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </AccessibleChartFrame>

            <section className="fed-path-outcomes" aria-labelledby="fed-outcomes-title">
              <h2 id="fed-outcomes-title">Meeting outcomes</h2>
              <label className="fed-path-control">
                Policy decision
                <select value={activeMeeting.date} onChange={(event) => setMeetingDate(event.target.value)}>
                  {snapshot.meetings.map((meeting) => <option key={meeting.date} value={meeting.date}>{dateLabel.format(utc(meeting.date))}</option>)}
                </select>
              </label>
              <p>Model probabilities for target ranges after this decision.</p>
              <ul className="fed-path-probabilities">
                {probabilityRows.map((outcome) => (
                  <li key={outcome.low}>
                    <span>{range(outcome.low, outcome.high)}</span>
                    <meter aria-label={range(outcome.low, outcome.high)} min={0} max={1} value={outcome.probability} />
                    <strong>{(outcome.probability * 100).toFixed(1)}%</strong>
                  </li>
                ))}
              </ul>
              {activeMeeting.postDays <= 4 && <p>Only {activeMeeting.postDays} calendar days follow this decision in its contract month. Small price changes can move the estimate.</p>}
              {activeMeeting.date === snapshot.date && <p>This decision falls on the snapshot date. Closing prices can already reflect the announcement.</p>}
            </section>
          </div>

          <DetailsDisclosure label="Contract inputs">
            <DataScroller label="Monthly futures prices">
              <table className="fed-path-table">
                <caption className="sr-only">Monthly futures prices used in this snapshot</caption>
                <thead><tr><th scope="col">Delivery month</th><th scope="col">ZQ close</th><th scope="col">Implied monthly EFFR</th></tr></thead>
                <tbody>{snapshot.contracts.map(({ month, close }) => (
                  <tr key={month}><th scope="row">{month}</th><td>{close.toFixed(4)}</td><td>{(100 - close).toFixed(4)}%</td></tr>
                ))}</tbody>
              </table>
            </DataScroller>
          </DetailsDisclosure>
        </>
      )}
      <DetailsDisclosure label="Methodology and sources">
        <div className="fed-path-method">
          <p>Each ZQ price implies a calendar-day average of 100 − price. The current meeting month uses published EFFR through the preceding session, with the last fixing carried over weekends and holidays. Later full months without a meeting anchor the path. Adjacent meeting months solve backward from the next anchor when available and forward from the preceding level otherwise.</p>
          <p>The model translates implied EFFR into target midpoints using the observed EFFR-to-midpoint gap. It distributes each expected change between adjacent 25 bp moves, then combines their weights across meetings. Displayed probabilities are rounded and outcomes below 0.05% are omitted.</p>
          <p>Positive repricing means more easing for the most distant meeting shared by both snapshots. A move of 10 bp or more is flagged. Gold sensitivity is the regression slope of daily GC log returns on matched changes in priced easing over up to 60 sessions, using at least 30 pairs. It measures historical association.</p>
          <p>The schedule covers policy decisions through {dateLabel.format(utc(calendarThrough))}. Historical reconstructions use the currently published calendar and reference fixings.</p>
          <ul>
            <li><a href={sources.cme}>CME methodology and worked example</a></li>
            <li><a href={sources.nyfed}>New York Fed effective rate and target range</a></li>
            <li><a href={sources.calendar}>Federal Reserve FOMC calendars</a></li>
            <li><a href={sources.revision}>Revised 2027 decision schedule</a></li>
          </ul>
        </div>
      </DetailsDisclosure>
      <section id="fed-path-format" className="fed-path-outcomes">
        <h2>CSV format</h2>
        <p>Use one row per session and monthly ZQ contract. Enter delivery months as YYYY-MM. Include optional GC rows from a roll-adjusted gold futures series. Use completed daily prices for every contract on the same session.</p>
        <pre>{'date,instrument,close\n2026-12-08,2026-12,95.9375\n2026-12-08,2027-01,95.8250\n2026-12-08,GC,4100.00'}</pre>
        <p>These rows illustrate the format. A full 12-month read needs all 13 delivery months starting with the snapshot month. Include prior sessions for repricing and gold sensitivity.</p>
      </section>
    </div>
  );
}
