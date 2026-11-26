import { useEffect, useMemo, useState } from "react";
import {
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { familyPalette } from "../../theme/metricColors";
import AccessibleChartFrame from "../ui/AccessibleChartFrame";
import DataScroller from "../ui/DataScroller";
import DetailsDisclosure from "../ui/DetailsDisclosure";
import PageState from "../ui/PageState";
import styles from "./DayShapeLayout.module.css";
import DayShapeMeasurements from "./DayShapeMeasurements";

type Session = {
  date: string;
  type: number;
  path: number[];
  gap_pct: number | null;
  range_pct: number;
  realized_volatility_pct: number;
};

type Comparison = {
  target: "range" | "rv";
  baseline: "recency" | "age" | "regression";
  improvement: number;
  lower95: number;
  upper95: number;
  inconclusive: boolean;
  funds_improved: number;
  funds: number;
};

type Payload = {
  schema_version: number;
  version: string;
  published_at: string;
  publication_id: string;
  model_snapshot: string;
  input_snapshot: string;
  expected_session_date: string;
  plan_sha256: string;
  model_sha256: string;
  tickers: {
    symbol: string;
    latest: Session;
    sessions: Session[];
    stale: boolean;
  }[];
  types: {
    id: number;
    name: string;
    frequency: number;
    test_sessions: number;
    mean_path: number[];
  }[];
  evaluation: {
    start: string;
    end: string;
    description: {
      matched_agreement: number;
      adjusted_rand: number;
      tree_accuracy: number;
      tree_balanced_accuracy: number;
      reproduced: boolean;
      test_dates: number;
      test_sessions: number;
    };
    comparisons: Comparison[];
    persistence: {
      repeat_rate: number;
      chance_rate: number;
      excess: number;
      interval: number[];
    };
  };
  transitions: {
    symbol: string;
    type: number;
    next_type: number;
    count: number;
    probability: number | null;
  }[];
  lineage: {
    stages: { id: string; name: string; change: string; evidence: string }[];
    interpretation: string;
  };
};

const DATA_URL = "/day-shapes-data/current.json";
const cell = "border-b border-stealth-700 px-3 py-3 text-left align-top";
const typeColors = [
  familyPalette.market.base, familyPalette.energy.base, familyPalette.volatility.base,
  familyPalette.financials.base, familyPalette.sentiment.base, familyPalette.inflation.base,
  familyPalette.utilities.base, familyPalette.industrials.base,
];
const percent = (value: number) => `${(100 * value).toFixed(1)}%`;
const signed = (value: number) =>
  `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
const dateLabel = (value: string) =>
  new Date(`${value}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "America/New_York",
  });

export function DayShapeArchive({ initialSymbol = "" }: { initialSymbol?: string }) {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [symbol, setSymbol] = useState(initialSymbol);
  const [selectedDate, setSelectedDate] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    setLoading(true);
    setError(false);
    void fetch(DATA_URL, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Research snapshot unavailable");
        const result = (await response.json()) as Payload;
        if (
          result.schema_version !== 1 ||
          !result.tickers?.length ||
          !result.types?.length
        )
          throw new Error("Unsupported snapshot");
        if (!controller.signal.aborted) setData(result);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        window.clearTimeout(timeout);
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [reload]);

  useEffect(() => {
    const timer = window.setInterval(
      () => {
        if (document.visibilityState === "visible")
          setReload((value) => value + 1);
      },
      15 * 60 * 1000,
    );
    return () => window.clearInterval(timer);
  }, []);

  const ticker =
    data?.tickers.find((item) => item.symbol === symbol) ?? data?.tickers[0];
  const session =
    ticker?.sessions.find((item) => item.date === selectedDate) ??
    ticker?.latest;
  const shape = data?.types.find((item) => item.id === session?.type);
  const path = useMemo(
    () =>
      session?.path.map((value, index) => ({
        progress: Math.round((index / (session.path.length - 1)) * 100),
        session: value,
        typical: shape?.mean_path[index],
      })) ?? [],
    [session, shape],
  );

  if (!data || !ticker || !session || !shape) {
    return (
      <div className="min-w-0 space-y-4">
        <PageState
          variant={error ? "error" : "loading"}
          headingLevel={3}
          title={
            error ? "Day-shape results unavailable" : "Opening Day-shape Forms"
          }
          message={
            error
              ? "The server research snapshot could not be loaded. Try again shortly."
              : "Loading the published experiment and completed-session classifications."
          }
          actions={
            error ? (
              <button
                className="field-button field-button-secondary"
                onClick={() => setReload((value) => value + 1)}
              >
                Try again
              </button>
            ) : undefined
          }
        />
      </div>
    );
  }

  const description = data.evaluation.description;
  const rangeComparison = data.evaluation.comparisons.find(
    (item) => item.target === "range" && item.baseline === "recency",
  );
  const transitions = data.transitions.filter(
    (item) => item.symbol === ticker.symbol,
  );
  const recentSessions = ticker.sessions.slice(-84);
  const months = new Map<string, Session[]>();
  for (const item of recentSessions) {
    const month = item.date.slice(0, 7);
    const existing = months.get(month);
    if (existing) existing.push(item);
    else months.set(month, [item]);
  }
  const publishedTime = new Date(data.published_at).toLocaleString("en-US", {
    timeZone: "America/New_York",
    dateStyle: "medium",
    timeStyle: "short",
  });
  const baselineNames = {
    recency: "Recent 20 sessions",
    age: "Same-age observations",
    regression: "Volatility regression",
  };

  return (
    <div className="min-w-0 space-y-4">
      <header className={`surface-card p-4 sm:p-5 ${styles.header}`}>
        <div>
          <h2 className="text-xl font-semibold text-stealth-50">
            Original hourly study · v0.1
          </h2>
          <p className="mt-2 text-sm text-stealth-300">
            Published {publishedTime} Eastern. Preserved evidence from the
            original eight-ticker experiment.
          </p>
        </div>
        <button
          className="field-button field-button-secondary"
          onClick={() => setReload((value) => value + 1)}
        >
          {loading ? "Checking…" : "Check archive for update"}
        </button>
      </header>

      {error && (
        <PageState
          variant="stale"
          title="Showing the last loaded publication"
          message="The latest server check failed. The dates below identify the displayed observations."
        />
      )}
      {ticker.stale && (
        <PageState
          variant="partial"
          title={`${ticker.symbol} hourly coverage is behind`}
          message={`The latest usable session is ${dateLabel(ticker.latest.date)}. The expected completed session is ${dateLabel(data.expected_session_date)}.`}
        />
      )}

      <div className={styles.archiveGrid}>
        <section className="surface-card p-4 sm:p-6">
          <div className="grid gap-4">
            <div>
              <p className="text-sm text-stealth-300">
                Completed session · {dateLabel(session.date)}
              </p>
              <h2 className="mt-1 text-2xl font-semibold text-stealth-50">
                {ticker.symbol} · {shape.name}
              </h2>
              <p className="mt-1 text-sm text-stealth-300">
                Type {shape.id} · observed at the session close
              </p>
            </div>
            <div className={styles.filters}>
              <label className="grid gap-1 text-sm text-stealth-200">
                Ticker
                <select
                  aria-label="Ticker"
                  className="field-select min-h-11 min-w-28 rounded border border-stealth-600 bg-stealth-900 px-3"
                  value={ticker.symbol}
                  onChange={(event) => {
                    setSymbol(event.target.value);
                    setSelectedDate("");
                  }}
                >
                  {data.tickers.map((item) => (
                    <option key={item.symbol}>{item.symbol}</option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm text-stealth-200">
                Session
                <select
                  aria-label="Session"
                  className="field-select min-h-11 rounded border border-stealth-600 bg-stealth-900 px-3"
                  value={session.date}
                  onChange={(event) => setSelectedDate(event.target.value)}
                >
                  {[...ticker.sessions].reverse().map((item) => (
                    <option key={item.date} value={item.date}>
                      {item.date}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
          <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-stealth-700 pt-4">
            <div>
              <dt className="text-xs text-stealth-300">Gap from prior close</dt>
              <dd className="mt-1 text-lg font-semibold text-stealth-50">
                {session.gap_pct === null
                  ? "Unavailable"
                  : signed(session.gap_pct)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-stealth-300">Session range</dt>
              <dd className="mt-1 text-lg font-semibold text-stealth-50">
                {session.range_pct.toFixed(2)}%
              </dd>
            </div>
            <div>
              <dt className="text-xs text-stealth-300">
                Hourly realized volatility
              </dt>
              <dd className="mt-1 text-lg font-semibold text-stealth-50">
                {session.realized_volatility_pct.toFixed(2)}%
              </dd>
            </div>
          </dl>
        </section>

        <AccessibleChartFrame
          title="How the session unfolded"
          description="Open-relative log price divided by that session’s log range. Gap and size are shown separately."
          dataTable={
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th className={cell}>Session progress</th>
                  <th className={cell}>Selected path</th>
                  <th className={cell}>Type mean in test</th>
                </tr>
              </thead>
              <tbody>
                {path.map((point) => (
                  <tr key={point.progress}>
                    <td className={cell}>{point.progress}%</td>
                    <td className={cell}>{point.session.toFixed(3)}</td>
                    <td className={cell}>{point.typical?.toFixed(3)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        >
          <div className="h-56 min-w-0 sm:h-64">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={path}
                margin={{ top: 12, right: 20, bottom: 8, left: 0 }}
                aria-label={`${ticker.symbol} session path and type ${shape.id} mean`}
                accessibilityLayer
              >
                <CartesianGrid
                  stroke="var(--chart-grid)"
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="progress"
                  tickFormatter={(value: number) => `${value}%`}
                  tick={{ fill: "var(--chart-axis-tick)", fontSize: 12 }}
                />
                <YAxis
                  domain={[-1, 1]}
                  tick={{ fill: "var(--chart-axis-tick)", fontSize: 12 }}
                  width={45}
                />
                <ReferenceLine y={0} stroke="var(--chart-axis-line)" />
                <Tooltip
                  formatter={(value) => Number(value).toFixed(3)}
                  labelFormatter={(value) => `${value}% through session`}
                  contentStyle={{
                    background: "var(--chart-tooltip-bg)",
                    border: "1px solid var(--chart-tooltip-border)",
                    borderRadius: 8,
                    color: "var(--chart-tooltip-label)",
                  }}
                />
                <Legend />
                <Line
                  type="linear"
                  dataKey="session"
                  name={`${ticker.symbol} ${session.date}`}
                  stroke={typeColors[(shape.id - 1) % typeColors.length]}
                  strokeWidth={3}
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="linear"
                  dataKey="typical"
                  name={`Type ${shape.id} mean`}
                  stroke="var(--field-text-subtle)"
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  dot={false}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </AccessibleChartFrame>
      </div>

      <section className="surface-card min-w-0 p-4 sm:p-6">
        <h2 className="text-lg font-semibold text-stealth-50">
          {ticker.symbol} session history
        </h2>
        <p className="mb-3 mt-1 text-sm text-stealth-300">
          Select a completed session. The latest 84 usable sessions are shown.
        </p>
        <div role="group" aria-label="Completed-session type timeline">
          {Array.from(months).reverse().map(([month, sessions]) => (
            <details key={month} className={styles.month} open={session.date.startsWith(month)}>
              <summary>{new Date(`${month}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}</summary>
              <div className={styles.dates}>
                {sessions.map((item) => (
                  <button
                    key={item.date}
                    type="button"
                    onClick={() => setSelectedDate(item.date)}
                    aria-pressed={item.date === session.date}
                    aria-label={`${ticker.symbol}, ${item.date}, type ${item.type}`}
                    className={styles.date}
                  >
                    {Number(item.date.slice(-2))}
                    <small>
                      <span className={styles.dot} style={{ backgroundColor: typeColors[(item.type - 1) % typeColors.length] }} />
                      Type {item.type}
                    </small>
                  </button>
                ))}
              </div>
            </details>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-5 text-sm text-stealth-200">
          {data.types.map((item) => (
            <span key={item.id}>
              <span
                className="mr-2 inline-block h-2.5 w-2.5 rounded-sm"
                style={{
                  backgroundColor:
                    typeColors[(item.id - 1) % typeColors.length],
                }}
              />
              {item.id} · {item.name}
            </span>
          ))}
        </div>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        {data.types.map((item) => (
          <figure key={item.id} className="surface-card overflow-hidden p-4">
            <figcaption className="mb-3">
              <h2 className="font-semibold text-stealth-50">
                Type {item.id} · {item.name}
              </h2>
              <p className="mt-1 text-sm text-stealth-300">
                {item.test_sessions} test sessions · {percent(item.frequency)}{" "}
                of the panel
              </p>
            </figcaption>
            <a
              href={`/day-shapes-data/runs/${data.model_snapshot}/charts/type-${item.id}.png`}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open full-size chart for type ${item.id}`}
            >
              <img
                className="h-auto w-full rounded"
                src={`/day-shapes-data/runs/${data.model_snapshot}/charts/type-${item.id}.png`}
                alt={`Training and test means for ${item.name}, with ten randomly selected test-session paths`}
                loading="lazy"
              />
            </a>
          </figure>
        ))}
      </section>

      <section className="surface-card min-w-0 p-4 sm:p-6">
        <h2 className="text-lg font-semibold text-stealth-50">
          What the frozen test established
        </h2>
        <p className="mt-1 text-sm text-stealth-300">
          {dateLabel(data.evaluation.start)}–{dateLabel(data.evaluation.end)} ·{" "}
          {description.test_sessions} sessions across {description.test_dates}{" "}
          dates · eight tickers
        </p>
        <dl className="my-5 grid gap-4 sm:grid-cols-3">
          <div>
            <dt className="text-sm text-stealth-300">
              Agreement with test refit
            </dt>
            <dd className="mt-1 text-2xl font-semibold text-stealth-50">
              {percent(description.matched_agreement)}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-stealth-300">
              Labels reproduced by simple statistics
            </dt>
            <dd className="mt-1 text-2xl font-semibold text-stealth-50">
              {percent(description.tree_accuracy)}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-stealth-300">
              Range error versus recent history
            </dt>
            <dd className="mt-1 text-2xl font-semibold text-stealth-50">
              {rangeComparison
                ? signed(-rangeComparison.improvement)
                : "Unavailable"}
            </dd>
          </div>
        </dl>
        <p className="mb-4 text-sm leading-6 text-stealth-200">
          The frozen rule selected two broad path types. The shallow tree fell
          below the 95% replication threshold. Same-type references failed the
          next-day improvement criteria.
        </p>
        <DataScroller label="Held-out forecast comparisons">
          <table className="w-full text-sm">
            <thead>
              <tr>
                {[
                  "Next-day target",
                  "Compared with",
                  "Change in error",
                  "95% interval",
                  "Evidence",
                ].map((label) => (
                  <th key={label} className={cell}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.evaluation.comparisons.map((item) => (
                <tr key={`${item.target}-${item.baseline}`}>
                  <th className={cell}>
                    {item.target === "range"
                      ? "Session range"
                      : "Hourly volatility"}
                  </th>
                  <td className={cell}>{baselineNames[item.baseline]}</td>
                  <td className={cell}>{signed(-item.improvement)}</td>
                  <td className={cell}>
                    {signed(-item.upper95)} to {signed(-item.lower95)}
                  </td>
                  <td className={cell}>
                    {item.inconclusive
                      ? "Inconclusive"
                      : item.improvement > 0
                        ? "Lower error"
                        : "Higher error"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </DataScroller>
        <p className="mt-3 text-xs leading-5 text-stealth-300">
          Positive changes mean higher error for the same-type reference. Date
          blocks were resampled jointly across tickers. The minimum worthwhile
          improvement was 3% against every baseline.
        </p>
      </section>

      <section className="surface-card min-w-0 p-4 sm:p-6">
        <h2 className="text-lg font-semibold text-stealth-50">
          What followed each type
        </h2>
        <p className="mt-1 text-sm text-stealth-300">
          {ticker.symbol} · consecutive sessions in the frozen test
        </p>
        <DataScroller label="Next-session type transition probabilities">
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr>
                <th className={cell}>Current type</th>
                {data.types.map((item) => (
                  <th key={item.id} className={cell}>
                    Next {item.id}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.types.map((item) => (
                <tr key={item.id}>
                  <th className={cell}>
                    {item.id} · {item.name}
                  </th>
                  {data.types.map((next) => {
                    const value = transitions.find(
                      (row) =>
                        row.type === item.id && row.next_type === next.id,
                    );
                    return (
                      <td className={cell} key={next.id}>
                        {value?.probability == null
                          ? "Unavailable"
                          : `${percent(value.probability)} · ${value.count} sessions`}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </DataScroller>
        <p className="mt-3 text-sm text-stealth-300">
          Across the panel, repeats occurred on{" "}
          {percent(data.evaluation.persistence.repeat_rate)} of pairs. Base
          frequencies implied {percent(data.evaluation.persistence.chance_rate)}
          . The excess interval included zero.
        </p>
      </section>

      <section className="surface-card px-4 sm:px-6">
        <DetailsDisclosure
          className="border-t-0"
          label="Research lineage and exact record"
          preview="Daily market states → recency audit → intraday day-shape Forms"
        >
          <ol className="space-y-5">
            {data.lineage.stages.map((stage) => (
              <li key={stage.id}>
                <h3 className="font-semibold text-stealth-100">{stage.name}</h3>
                <p className="mt-1">{stage.change}</p>
                <p className="mt-1">{stage.evidence}</p>
              </li>
            ))}
          </ol>
          <p>{data.lineage.interpretation}</p>
          <dl className="space-y-2 break-all">
            <div>
              <dt>Model snapshot</dt>
              <dd>
                <code>{data.model_snapshot}</code>
              </dd>
            </div>
            <div>
              <dt>Current input snapshot</dt>
              <dd>
                <code>{data.input_snapshot}</code>
              </dd>
            </div>
            <div>
              <dt>Publication</dt>
              <dd>
                <code>{data.publication_id}</code>
              </dd>
            </div>
            <div>
              <dt>Locked plan SHA-256</dt>
              <dd>
                <code>{data.plan_sha256}</code>
              </dd>
            </div>
          </dl>
          <div className="flex flex-wrap gap-5">
            <a
              className="underline"
              href="/day-shapes-data/LINEAGE.md"
              download
            >
              Research lineage
            </a>
            <a className="underline" href="/day-shapes-data/PLAN.md" download>
              Original plan
            </a>
            <a
              className="underline"
              href="/day-shapes-data/lineage.json"
              download
            >
              Exact experiment record
            </a>
            <a
              className="underline"
              href="/day-shapes-data/publication-log.json"
              download
            >
              Publication log
            </a>
          </div>
          <p>
            Hourly bars miss intrabar reversals. Types are assigned after the
            close. This eight-ticker study covers limited market regimes. The
            nightly publisher applies the frozen dictionary to completed
            sessions.
          </p>
        </DetailsDisclosure>
      </section>
    </div>
  );
}

export default function DayShapeDictionary({ symbol }: { symbol: string }) {
  const [archiveOpen, setArchiveOpen] = useState(false);
  useEffect(() => {
    if (window.location.hash === "#day-shapes") document.getElementById("day-shapes")?.scrollIntoView?.();
  }, []);
  return (
    <section id="day-shapes" aria-labelledby="day-shapes-title" className={`scroll-mt-24 space-y-4 ${styles.surface}`}>
      <header>
        <h3 id="day-shapes-title" className="text-xl font-semibold text-stealth-50">Day shapes</h3>
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-stealth-300">
          Day shapes describe how a completed session unfolded. In the eight-ticker test, shapes repeated about as often as expected by chance.
          Across 60 tickers, some groups were reproducible, but none met the study’s target for improving next-day range forecasts.
        </p>
      </header>
      <DayShapeMeasurements symbol={symbol} />
      <details className={`surface-card ${styles.archive}`} onToggle={(event) => setArchiveOpen(event.currentTarget.open)}>
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-stealth-100">Earlier experiments and research lineage</summary>
        {archiveOpen && <DayShapeArchive key={symbol} initialSymbol={symbol} />}
      </details>
    </section>
  );
}
