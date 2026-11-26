import { useEffect, useState } from "react";

import { ShapeMetrics, useShapeReading } from "./DayShapeReading";
import DataScroller from "../ui/DataScroller";
import DetailsDisclosure from "../ui/DetailsDisclosure";

type Prototype = {
  label: number;
  name: string;
  display_name?: string;
  frequency: number;
  sessions: number;
  raw_mean: number[];
  detrended_mean: number[];
  parent_at_two?: number;
  examples: {
    symbol: string;
    date: string;
    raw_path: number[];
    detrended_path: number[];
  }[];
};
type Model = {
  representation: string;
  model: string;
  algorithm: string;
  clusters: number;
  test_assigned: number;
  validation_stability: number | null;
  validation_joint_coverage: number;
  reproduced: boolean;
  stable: boolean;
  tree_accuracy: number;
  silhouette: number | null;
  test_agreement: {
    ari_all: number;
    ari_assigned: number | null;
    joint_coverage: number;
  };
  prototypes: Prototype[];
};
type Comparison = {
  model: string;
  target: string;
  baseline: string;
  improvement: number;
  lower95: number;
  upper95: number;
  simultaneous_lower95: number | null;
  simultaneous_upper95: number | null;
  operational_coverage: number;
};
type Latest = {
  model: string;
  symbol: string;
  date: string;
  label: number;
  name: string;
  efficiency: number;
  crossings: number;
  big_move_time: number;
  relative_range: number;
  gap_pct: number;
  raw_path: number[];
  detrended_path: number[];
};
type Cohort = {
  id: string;
  coverage: {
    tickers: number;
    sessions: number;
    dates: number;
    test_sessions: number;
  } | null;
  results: Model[];
  comparisons: Comparison[];
};
type Payload = {
  schema_version: number;
  published_at?: string;
  status: string;
  snapshot: string;
  plan_sha256: string;
  cohorts: Cohort[];
  latest: Record<string, Latest[]>;
  measurements?: Omit<Latest, "model" | "label" | "name">[];
  expected_session_date?: string;
  descriptor_check?: {
    trees: Record<string, { accuracy: number; accuracy_interval: number[] }>;
    direction: {
      cross_tab: {
        label: number;
        direction: string;
        count: number;
        type_total: number;
        within_type: number;
      }[];
    };
  } | null;
  verification?: {
    cohorts: Record<
      string,
      {
        density_context_diagnostic: {
          crossing_only_assigned_accuracy: number | null;
          assigned_test_rows: number;
        };
      }
    >;
  };
  detrended_control: {
    selection: { k: number };
    description: { matched_agreement: number };
  } | null;
};
const representations = [
  ["raw_shape", "Raw shape"],
  ["detrended_shape", "Detrended shape"],
  ["detrended_context", "Detrended + context"],
];
const cell = "border-b border-stealth-700 px-3 py-3 text-left align-top";
const pct = (value: number) => `${(100 * value).toFixed(1)}%`;
const score = (value: number | null) =>
  value === null ? "Undefined" : value.toFixed(3);
const change = (value: number) =>
  `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
const label = (model: Model) =>
  model.algorithm === "hdbscan"
    ? "HDBSCAN"
    : `${model.algorithm === "ward" ? "Hierarchical" : "KMeans"} · ${model.clusters}`;

function PathChart({
  mean,
  examples,
  title,
  extent,
}: {
  mean: number[];
  examples: number[][];
  title: string;
  extent: number;
}) {
  const points = (values: number[]) =>
    values
      .map(
        (value, index) =>
          `${24 + (index * 312) / 7},${100 - (value * 76) / extent}`,
      )
      .join(" ");
  return (
    <svg viewBox="0 0 360 208" role="img" aria-label={title} className="w-full">
      <line
        x1="24"
        x2="336"
        y1="100"
        y2="100"
        stroke="var(--field-border-strong)"
        strokeDasharray="4 4"
      />
      {examples.map((path, index) => (
        <polyline
          key={index}
          points={points(path)}
          fill="none"
          stroke="var(--field-text-subtle)"
          strokeOpacity="0.4"
          strokeWidth="1"
        />
      ))}
      <polyline
        points={points(mean)}
        fill="none"
        stroke="var(--field-accent)"
        strokeWidth="3"
      />
      <text x="24" y="198" fill="var(--field-text-muted)" fontSize="12">
        Open
      </text>
      <text x="305" y="198" fill="var(--field-text-muted)" fontSize="12">
        Close
      </text>
      <text x="24" y="17" fill="var(--field-text-muted)" fontSize="11">
        ±{extent.toFixed(2)} session ranges
      </text>
    </svg>
  );
}

export default function DayShapeMeasurements({ symbol }: { symbol: string }) {
  const { reading } = useShapeReading(symbol);
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [cohortId, setCohortId] = useState("expanded60");
  const [representation, setRepresentation] = useState("detrended_shape");
  const [method, setMethod] = useState("kmeans-4");
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timeout = window.setTimeout(() => controller.abort(), 20000);
    setFailed(false);
    void fetch("/day-shapes-data/variants-v0.2.json", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Unavailable comparison");
        const result = (await response.json()) as Payload;
        if (
          result.schema_version !== 1 ||
          !Array.isArray(result.cohorts) ||
          !result.cohorts.length
        )
          throw new Error("Unsupported comparison");
        if (!controller.signal.aborted) setData(result);
      })
      .catch(() => {
        if (active) setFailed(true);
      })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [retry]);
  useEffect(() => {
    const timer = window.setInterval(
      () => {
        if (document.visibilityState === "visible")
          setRetry((value) => value + 1);
      },
      15 * 60 * 1000,
    );
    return () => window.clearInterval(timer);
  }, []);
  if (!data)
    return (
      <section className="surface-card p-6" aria-live="polite">
        <h2 className="text-lg font-semibold text-stealth-50">
          Day-shape variants v0.2
        </h2>
        <p className="mt-2 text-sm text-stealth-300">
          {failed ? "The comparison publication is unavailable." : "Loading completed-session measurements…"}
        </p>
        {failed && (
          <button
            type="button"
            className="mt-3 underline"
            onClick={() => setRetry((value) => value + 1)}
          >
            Retry comparison
          </button>
        )}
      </section>
    );
  const cohort =
    data.cohorts.find((item) => item.id === cohortId) ?? data.cohorts[0];
  const models = cohort.results.filter(
    (item) => item.representation === representation,
  );
  const selected = models.find((item) => item.model === method) ?? models[0];
  const selectedKey = selected ? `${representation}/${selected.model}` : "";
  const latestRows = (data.latest[cohort.id] ?? []).filter(
    (item) => item.model === selectedKey,
  );
  const latest =
    latestRows.find((item) => item.symbol === symbol);
  const measurements =
    data.measurements ??
    (data.latest.expanded60 ?? []).filter(
      (item) => item.model === "detrended_shape/kmeans-4",
    );
  const measurement = reading?.measurement ?? measurements.find((item) => item.symbol === symbol);
  const expected = reading?.expected ?? data.expected_session_date;
  const diagnostic =
    data.verification?.cohorts[cohort.id]?.density_context_diagnostic;
  const residual = representation !== "raw_shape";
  const allPaths =
    selected?.prototypes.flatMap((item) => [
      residual ? item.detrended_mean : item.raw_mean,
      ...item.examples.map((example) =>
        residual ? example.detrended_path : example.raw_path,
      ),
    ]) ?? [];
  if (latest) allPaths.push(residual ? latest.detrended_path : latest.raw_path);
  const extent = Math.max(0.25, ...allPaths.flat().map(Math.abs)) * 1.05;
  return (
    <section
      className="surface-card min-w-0 p-4 sm:p-6"
      aria-labelledby="measurements-title"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2
            id="measurements-title"
            className="text-xl font-semibold text-stealth-50"
          >
            Completed-session measurements
          </h2>
          <p className="mt-1 text-sm text-stealth-300">
            Continuous shape and context · {measurements.length} tickers
          </p>
          {data.published_at && (
            <p className="mt-1 text-xs text-stealth-300">
              Published{" "}
              {new Date(data.published_at).toLocaleString("en-US", {
                timeZone: "America/New_York",
                dateStyle: "medium",
                timeStyle: "short",
              })}{" "}
              Eastern
            </p>
          )}
        </div>

      </div>
      <button
        className="mt-3 text-sm underline"
        type="button"
        onClick={() => setRetry((value) => value + 1)}
      >
        Refresh measurements
      </button>
      {failed && (
        <p className="mt-2 text-sm text-amber-200">
          Showing the last loaded publication. The refresh failed; check the
          displayed dates.
        </p>
      )}
      {measurement ? (
        <>
          <p className="mt-4 text-sm text-stealth-200">
            {measurement.symbol} · {measurement.date} · latest usable completed
            session · {reading?.source === "hourly" ? "Measured from hourly bars" : "Published study measurement"}
          </p>
          {expected && measurement.date < expected && (
              <p className="mt-2 text-sm text-amber-200">
                Coverage is behind the expected {expected}{" "}
                session. The displayed observations are dated {measurement.date}
                .
              </p>
            )}
          <ShapeMetrics measurement={measurement} />
          <p className="mt-3 text-xs leading-relaxed text-stealth-300">
            Efficiency is signed open-to-close log return divided by log range.
            Crossings count changes of side around the straight open-to-close
            path. Timing marks the largest move between resampled hourly points.
            Range compares with the median of the prior 20 complete sessions.
          </p>
          <div className="mt-4 max-w-2xl">
            <h3 className="text-sm font-semibold text-stealth-200">
              Detrended session path
            </h3>
            <PathChart
              title={`${measurement.symbol} detrended session path`}
              mean={measurement.detrended_path}
              examples={[]}
              extent={
                Math.max(0.25, ...measurement.detrended_path.map(Math.abs)) *
                1.05
              }
            />
          </div>
        </>
      ) : (
        <p className="mt-3 text-sm text-stealth-300">{symbol} has no completed-session measurements available. The comparisons below describe the study cohort.</p>
      )}
      {data.descriptor_check && (
        <DetailsDisclosure
          label="Expanded-statistics check and up/down cross-tab"
          className="mt-5"
        >
          <p>
            The original statistics reproduced{" "}
            {pct(data.descriptor_check.trees.original.accuracy)} of frozen
            KMeans-4 labels. Adding crossings and largest-move timing reproduced{" "}
            {pct(data.descriptor_check.trees.expanded.accuracy)} (95% interval{" "}
            {pct(data.descriptor_check.trees.expanded.accuracy_interval[0])}–
            {pct(data.descriptor_check.trees.expanded.accuracy_interval[1])}).
            Failure of this shallow tree does not establish natural types.
          </p>
          <DataScroller label="Group and session direction">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  {["Group", "Down", "Flat", "Up", "Up share"].map((name) => (
                    <th key={name} className={cell} scope="col">
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[0, 1, 2, 3].map((group) => {
                  const rows =
                    data.descriptor_check!.direction.cross_tab.filter(
                      (item) => item.label === group,
                    );
                  const upShare = rows.find((row) => row.direction === "up")?.within_type;
                  return (
                    <tr key={group}>
                      <th scope="row" className={cell}>
                        {group + 1}
                      </th>
                      {["down", "flat", "up"].map((direction) => (
                        <td key={direction} className={cell}>
                          {rows.find((item) => item.direction === direction)
                            ?.count ?? "Unavailable"}
                        </td>
                      ))}
                      <td className={cell}>
                        {upShare == null ? "Unavailable" : pct(upShare)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataScroller>
          <a
            className="underline"
            href="/day-shapes-data/descriptors/REPORT.md"
            download
          >
            Explanation-check report and limitations
          </a>
        </DetailsDisclosure>
      )}
      <DetailsDisclosure label="Optional day-shape explorer" className="mt-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2
              id="variants-title"
              className="text-xl font-semibold text-stealth-50"
            >
              Day-shape variants v0.2
            </h2>
            <p className="mt-1 text-sm text-stealth-300">
              {data.status === "complete"
                ? "Completed server experiment"
                : "Server experiment in progress"}{" "}
              · {cohort.coverage?.tickers ?? 0} tickers
            </p>
          </div>
          <div className="flex flex-wrap gap-3 text-sm">
            <label className="grid gap-1">
              Panel
              <select
                aria-label="Comparison panel"
                className="rounded border border-stealth-600 bg-stealth-900 p-2"
                value={cohort.id}
                onChange={(event) => setCohortId(event.target.value)}
              >
                {data.cohorts.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.id === "control8" ? "Original 8" : "Expanded 60"}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1">
              Inputs
              <select
                aria-label="Shape inputs"
                className="rounded border border-stealth-600 bg-stealth-900 p-2"
                value={representation}
                onChange={(event) => setRepresentation(event.target.value)}
              >
                {representations.map(([value, name]) => (
                  <option value={value} key={value}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
        <p className="mt-4 text-sm leading-relaxed text-stealth-200">
          Detrending removes the straight line from open to close. Context adds
          gap, relative range, crossings and volume timing. Every prespecified
          cut is shown. Asking for four or eight groups does not establish four
          or eight natural day types.
        </p>
        {data.detrended_control && (
          <p className="mt-2 text-sm text-stealth-300">
            The original selection rule still chose{" "}
            {data.detrended_control.selection.k} types after detrending, with{" "}
            {pct(data.detrended_control.description.matched_agreement)} test
            refit agreement.
          </p>
        )}
        {cohort.coverage && (
          <p className="mt-2 text-sm text-stealth-300">
            {cohort.coverage.sessions.toLocaleString()} usable sessions ·{" "}
            {cohort.coverage.test_sessions.toLocaleString()} test observations ·
            shared market dates across tickers
          </p>
        )}
        <DataScroller label="Clustering variant comparison">
          <table className="mt-4 w-full text-sm">
            <thead>
              <tr>
                {[
                  "Inspect method",
                  "Types",
                  "Unclassified",
                  "Validation ARI",
                  "Test ARI",
                  "Joint test coverage",
                  "Tree accuracy",
                  "Test reproduction",
                ].map((title) => (
                  <th key={title} scope="col" className={cell}>
                    {title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {models.map((item) => (
                <tr
                  key={item.model}
                  className={
                    item.model === selected?.model ? "bg-stealth-800" : ""
                  }
                >
                  <th scope="row" className={cell}>
                    <button
                      type="button"
                      aria-pressed={item.model === selected?.model}
                      onClick={() => setMethod(item.model)}
                      className="whitespace-nowrap underline underline-offset-4"
                    >
                      {label(item)}
                    </button>
                  </th>
                  <td className={cell}>{item.clusters}</td>
                  <td className={cell}>{pct(1 - item.test_assigned)}</td>
                  <td className={cell}>{score(item.validation_stability)}</td>
                  <td className={cell}>
                    {score(
                      item.algorithm === "hdbscan"
                        ? item.test_agreement.ari_assigned
                        : item.test_agreement.ari_all,
                    )}
                  </td>
                  <td className={cell}>
                    {pct(item.test_agreement.joint_coverage)}
                  </td>
                  <td className={cell}>{pct(item.tree_accuracy)}</td>
                  <td className={cell}>
                    {item.reproduced ? "Meets threshold" : "Below threshold"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </DataScroller>
        <p className="mt-3 text-xs leading-relaxed text-stealth-300">
          ARI measures agreement after chance adjustment. Density agreement uses
          only sessions assigned by both fits. Joint coverage shows how much
          data supports that score. Reproduction requires ARI ≥ 0.70, matched
          agreement ≥ 85%, support ≥ 1% and, for density clusters, joint
          coverage ≥ 50%. Stability does not prove discrete categories. Tree
          accuracy includes unclassified sessions.
        </p>
        {selected && (
          <>
            <h3 className="mt-7 text-lg font-semibold text-stealth-50">
              {label(selected)} ·{" "}
              {representations.find(([value]) => value === representation)?.[1]}
            </h3>
            {!selected.reproduced && (
              <p className="mt-2 text-sm text-amber-200">
                This cut did not meet the original test reproduction rule.
              </p>
            )}
            {selected.algorithm === "hdbscan" &&
              representation === "detrended_context" &&
              diagnostic?.crossing_only_assigned_accuracy !== null &&
              diagnostic?.crossing_only_assigned_accuracy !== undefined && (
                <p className="mt-3 text-sm text-stealth-200">
                  A mapping learned from crossing counts alone reproduces{" "}
                  {pct(diagnostic.crossing_only_assigned_accuracy)} of{" "}
                  {diagnostic.assigned_test_rows.toLocaleString()} assigned test
                  labels. This diagnostic excludes unclassified days and does
                  not explain that boundary.
                </p>
              )}
            {selected.algorithm === "hdbscan" && selected.clusters === 0 && (
              <p className="mt-3 text-sm text-stealth-200">
                HDBSCAN found no supported groups with the frozen settings.
                Unclassified days remain unclassified.
              </p>
            )}
            {!latest && <p className="mt-3 text-sm text-stealth-300">{symbol} has no classified session in this cohort.</p>}
            {latest && (
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div>
                  <p className="font-semibold">{symbol}</p>
                  <p className="mt-3 text-sm font-semibold">
                    {latest.date} ·{" "}
                    {latest.label < 0
                      ? "Unclassified"
                      : (selected.prototypes.find(
                          (item) => item.label === latest.label,
                        )?.display_name ?? `Group ${latest.label + 1}`)}
                  </p>
                  <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                    {[
                      ["Efficiency", latest.efficiency.toFixed(2)],
                      ["Crossings", String(latest.crossings)],
                      [
                        "Range vs recent",
                        `${latest.relative_range.toFixed(2)}×`,
                      ],
                      [
                        "Largest move timing",
                        `${Math.round(100 * latest.big_move_time)}% of session`,
                      ],
                    ].map(([name, value]) => (
                      <div key={name}>
                        <dt className="text-stealth-300">{name}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
                <PathChart
                  title={`${latest.symbol} completed ${residual ? "detrended" : "raw"} path`}
                  mean={residual ? latest.detrended_path : latest.raw_path}
                  examples={[]}
                  extent={extent}
                />
              </div>
            )}
            <div className="mt-5 grid gap-4 md:grid-cols-2">
              {selected.prototypes.map((item) => (
                <figure
                  className="rounded-lg border border-stealth-700 p-3"
                  key={item.label}
                >
                  <figcaption className="text-sm">
                    <strong>
                      {item.display_name ??
                        (item.label < 0
                          ? "Unclassified"
                          : `Group ${item.label + 1} · ${item.name}`)}
                    </strong>
                    <p className="mt-1 text-stealth-300">
                      {pct(item.frequency)} of test sessions ·{" "}
                      {item.sessions.toLocaleString()} observations
                      {item.parent_at_two !== undefined
                        ? ` · parent ${item.parent_at_two + 1} at the two-type cut`
                        : ""}
                    </p>
                    {item.label >= 0 && item.frequency < 0.01 && (
                      <p className="mt-1 text-amber-200">
                        Below 1% test support · rare group
                      </p>
                    )}
                  </figcaption>
                  <PathChart
                    title={`${item.label < 0 ? "Unclassified" : `Type ${item.label + 1}`} mean and ${item.examples.length} example paths`}
                    mean={residual ? item.detrended_mean : item.raw_mean}
                    examples={item.examples.map((example) =>
                      residual ? example.detrended_path : example.raw_path,
                    )}
                    extent={extent}
                  />
                  <p className="text-xs text-stealth-300">
                    Blue mean · gray seeded examples · shared scale across this
                    view
                  </p>
                </figure>
              ))}
            </div>
            <DetailsDisclosure
              label="Next-day range comparison and research record"
              className="mt-5"
            >
              <p className="text-sm text-stealth-200">
                Positive improvement means lower absolute error. Intervals below
                are simultaneous 95% intervals across all 63 range comparisons
                within this panel, resampling market dates jointly across
                tickers. An interval containing zero is inconclusive.
                Unclassified days and insufficient matches fall back to recent
                history.
              </p>
              <DataScroller label="Variant forecast comparison">
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      {[
                        "Baseline",
                        "Error improvement",
                        "Simultaneous interval",
                        "Type-policy coverage",
                      ].map((title) => (
                        <th scope="col" className={cell} key={title}>
                          {title}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {cohort.comparisons
                      .filter(
                        (item) =>
                          item.model === selectedKey && item.target === "range",
                      )
                      .map((item) => (
                        <tr key={item.baseline}>
                          <th scope="row" className={cell}>
                            {item.baseline === "age"
                              ? "Age-matched random"
                              : item.baseline === "recency"
                                ? "Recent 20"
                                : "Simple regression"}
                          </th>
                          <td className={cell}>{change(item.improvement)}</td>
                          <td className={cell}>
                            {item.simultaneous_lower95 === null ||
                            item.simultaneous_upper95 === null
                              ? "Pending"
                              : `${change(item.simultaneous_lower95)} to ${change(item.simultaneous_upper95)}`}
                          </td>
                          <td className={cell}>
                            {pct(item.operational_coverage)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </DataScroller>
              <p className="mt-3 text-sm text-stealth-300">
                The test dates were already examined in earlier research. Treat
                new results as exploratory pending a fresh forward period. The
                wider panel adds correlated examples; hourly bars still hide
                intrabar reversals. Five-minute bars are cached separately for a
                later run.
              </p>
              <div className="mt-4 flex flex-wrap gap-4 text-sm underline">
                <a href="/day-shapes-data/variants/REPORT.md" download>
                  Variant report
                </a>
                <a href="/day-shapes-data/variants/PLAN.md" download>
                  Frozen variant plan
                </a>
                <a href="/day-shapes-data/variants-v0.2.json" download>
                  Comparison data
                </a>
              </div>
            </DetailsDisclosure>
          </>
        )}
        {!models.length && (
          <p className="mt-4 text-sm text-stealth-300">
            These model results are still running on the server.
          </p>
        )}
      </DetailsDisclosure>
    </section>
  );
}
