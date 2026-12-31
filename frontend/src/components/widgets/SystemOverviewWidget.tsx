import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import ScoreComposition from "./ScoreComposition";
import DetailsDisclosure from "../ui/DetailsDisclosure";
import {
  ComposedChart,
  ReferenceArea,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  ReferenceLine,
} from "recharts";
import { apiFetch, getErrorMessage } from "../../utils/apiUtils";
import { weeklyChange, inputLabel, type Overview, type ModelDay } from "../../utils/systemHistory";
import { formatTime } from "../../utils/styleUtils";
import { CHART_MARGIN } from "../../utils/chartUtils";
import { STABILITY_THRESHOLDS } from "../../utils/stabilityConstants";
import type { SystemStatus } from "../../types";
import {
  analyzeSeries,
  getTrendTone,
  getConfidenceFromSignal,
  getTrendWindows,
  type InsightSignal,
} from "../../utils/insightUtils";

interface SystemHistoryPoint extends ModelDay {
  [key: string]: unknown;
  timestamp: string;
  composite_score: number | null;
  state: string;
  red_count?: number;
  yellow_count?: number;
  green_count?: number;
  total_count?: number;
  coverage_ratio?: number;
  core_coverage_ratio?: number;
  confidence?: "HIGH" | "MEDIUM" | "LOW";
}

interface Props {
  trendPeriod?: 90 | 180 | 365;
  onOverview?: (report: Overview) => void;
  onInsight?: (insight: InsightSignal) => void;
}

const SystemOverviewWidget = ({ trendPeriod = 90, onOverview, onInsight }: Props) => {
  const [data, setData] = useState<SystemStatus | null>(null);
  const [history, setHistory] = useState<SystemHistoryPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const fetchData = async () => {
      try {
        const [statusData, historyData] = await Promise.all([
          apiFetch<SystemStatus>("/system"),
          apiFetch<SystemHistoryPoint[]>(`/system/history?days=${trendPeriod}`),
        ]);

        if (!active) return;
        setData(statusData);
        onOverview?.({ current: statusData, history: historyData ?? [] });
        
        // Use real historical data from backend
        if (Array.isArray(historyData) && historyData.length > 0) {
          setHistory(historyData);
        } else {
          // Fallback: if no history available, use current data point only
          setHistory([{
            timestamp: statusData.timestamp || new Date().toISOString(),
            composite_score: statusData.composite_score,
            state: statusData.state
          }]);
        }
        
        setError(null);
      } catch (err) {
        if (active) setError(getErrorMessage(err));
      } finally {
        if (active) setLoading(false);
      }
    };

    fetchData();
    const interval = setInterval(fetchData, 60000); // Refresh every minute

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [trendPeriod, onOverview]);

  const scoreSeries = history
    .map((point) => point.composite_score)
    .filter((score): score is number => typeof score === "number" && Number.isFinite(score));
  const scoreAverage = scoreSeries.length
    ? scoreSeries.reduce((sum, score) => sum + score, 0) / scoreSeries.length
    : 0;
  const scoreHigh = scoreSeries.length ? Math.max(...scoreSeries) : 0;
  const scoreLow = scoreSeries.length ? Math.min(...scoreSeries) : 0;
  const trendWindows = getTrendWindows(trendPeriod);
  const primarySignal = analyzeSeries(scoreSeries, trendWindows.primary);
  const secondarySignal = analyzeSeries(scoreSeries, trendWindows.secondary);
  const systemInsight = (() => {
    if (!data) return null;
    const insightSummary = `${trendWindows.shortLabel} ${primarySignal.direction}${
      secondarySignal.direction === primarySignal.direction
        ? ""
        : ` / recent ${secondarySignal.direction}`
    }`;
    return {
      id: "system",
      label: "System",
      primaryDirection: primarySignal.direction,
      secondaryDirection: secondarySignal.direction,
      stance: data.state === "GREEN" ? "risk-on" : data.state === "RED" ? "risk-off" : "mixed",
      confidence: getConfidenceFromSignal(primarySignal),
      summary: insightSummary,
    } satisfies InsightSignal;
  })();

  useEffect(() => {
    if (!onInsight || !systemInsight) return;
    onInsight(systemInsight);
  }, [
    onInsight,
    systemInsight?.primaryDirection,
    systemInsight?.secondaryDirection,
    systemInsight?.stance,
    systemInsight?.confidence,
    systemInsight?.summary,
  ]);

  if (loading) {
    return (
      <div className="primary-card p-6">
        <div className="animate-pulse">
          <div className="h-6 bg-stealth-700 rounded w-1/3 mb-4"></div>
          <div className="h-4 bg-stealth-700 rounded w-2/3"></div>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="primary-card p-6">
        <h3 className="text-lg font-semibold text-red-400 mb-2">
          System Overview
        </h3>
        <p className="text-stealth-400 text-sm">
          {error || "No data available"}
        </p>
      </div>
    );
  }

  // Color mappings
  const stateColorMap: Record<string, string> = {
    GREEN: "text-green-400",
    YELLOW: "text-yellow-400",
    RED: "text-red-400",
    UNKNOWN: "text-stealth-500",
  };
  const stateColor = stateColorMap[data.state] || "text-stealth-500";

  const compositeScore = data.composite_score ?? 0;
  const compositePercentage = Math.min(100, compositeScore);

  const change = weeklyChange(history, data);
  const trend = change?.points ?? 0;
  const trendColor = trend > 0 ? "text-green-400" : trend < 0 ? "text-red-400" : "text-stealth-300";
  const stale = data.stale_codes?.map(inputLabel).join(", ");
  const partial = data.partial_codes?.map(inputLabel).join(", ");
  const missing = data.missing_codes?.map(inputLabel).join(", ");

  const periodLabel = trendPeriod === 365 ? "1 year" : trendPeriod === 180 ? "6 months" : "90 days";
  const trendTone = getTrendTone(primarySignal);
  const condition =
    data.state === "GREEN" ? "steady" : data.state === "YELLOW" ? "mixed" : "stressed";
  const primaryWord =
    primarySignal.direction === "up"
      ? "rising"
      : primarySignal.direction === "down"
      ? "softening"
      : "flat";
  const secondaryWord =
    secondarySignal.direction === "up"
      ? "rising"
      : secondarySignal.direction === "down"
      ? "softening"
      : "flat";
  const primaryClause = `${trendWindows.label} is ${primaryWord}`;
  const secondaryClause =
    secondarySignal.direction === primarySignal.direction
      ? "and the recent move agrees."
      : `but the recent move is ${secondaryWord}.`;
  const toneClause = trendTone === "mixed" ? "" : ` It feels ${trendTone}.`;
  const nuanceSentence = `It looks ${condition}. ${primaryClause} ${secondaryClause}${toneClause}`;
  let actionSentence = "";
  if (data.state === "GREEN") {
    actionSentence =
      primarySignal.direction === "down"
        ? "Stability is easing from recent highs; conditions warrant monitoring."
        : "Households and businesses often feel stability first while conditions hold.";
  } else if (data.state === "YELLOW") {
    actionSentence =
      primarySignal.direction === "up"
        ? "Unevenness may be easing, but conditions remain mixed."
        : "Uneven costs or demand can show up for households and employers during mixed conditions.";
  } else {
    actionSentence =
      primarySignal.direction === "up"
        ? "Stress may be easing, but conditions remain tight."
        : "Stress remains elevated and typically shows up first in borrowing conditions.";
  }
  const systemSummary = `System health blends many signals. ${nuanceSentence} ${actionSentence}`;
  const confidenceTone =
    data.confidence === "HIGH"
      ? "text-green-300"
      : data.confidence === "LOW"
      ? "text-red-300"
      : "text-yellow-300";
  const coverageText =
    typeof data.coverage_ratio === "number" ? `${Math.round(data.coverage_ratio * 100)}% covered` : null;
  const coreCoverageText =
    typeof data.core_coverage_ratio === "number"
      ? `${Math.round(data.core_coverage_ratio * 100)}% core coverage`
      : null;

  return (
    <article className="primary-card space-y-4 p-4 sm:p-6">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-base font-semibold text-stealth-100 sm:text-lg">
          <Link to="/system-breakdown" className="hover:underline focus-visible:underline">
            System Overview <span aria-hidden="true" className="text-sky-300">→</span>
          </Link>
        </h3>
        <span className="shrink-0 text-xs text-stealth-400">
          {data.timestamp ? formatTime(data.timestamp) : 'N/A'}
        </span>
      </div>

      {/* Main Metrics Grid */}
      <div className="grid grid-cols-2 gap-2 sm:gap-4">
        {/* System State */}
        <div className="space-y-2 min-w-0">
          <div className="flex items-baseline justify-between gap-1">
            <span className="text-xs sm:text-sm text-stealth-400 truncate">System State</span>
            <span className={`text-lg sm:text-xl font-bold flex-shrink-0 ${stateColor}`}>
              {data.state}
            </span>
          </div>
          <div className="relative h-2 bg-stealth-900 rounded-full overflow-hidden">
              <div
                className={`absolute left-0 top-0 h-full transition-all duration-500 ${
                compositeScore >= STABILITY_THRESHOLDS.YELLOW_MAX
                  ? "bg-green-500"
                  : compositeScore >= STABILITY_THRESHOLDS.RED_MAX
                  ? "bg-yellow-500"
                  : "bg-red-500"
              }`}
                style={{ width: `${compositePercentage}%` }}
              />
          </div>
            <div className="flex justify-between text-xs gap-1">
              <span className="text-stealth-400 truncate">Composite:</span>
              <span className="text-stealth-200 flex-shrink-0">
                {typeof data.composite_score === "number" ? data.composite_score.toFixed(1) : "N/A"}
              </span>
            </div>
          </div>

        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-1">
            <span className="text-xs text-stealth-400 sm:text-sm">7-day change</span>
            <span className={`text-lg font-bold tabular-nums sm:text-xl ${trendColor}`}>
              {change ? `${trend > 0 ? "+" : ""}${trend.toFixed(1)}` : "—"}
            </span>
          </div>
          <p className="text-xs leading-5 text-stealth-300">
            {change ? change.dates : "No reading seven days earlier"}
          </p>
        </div>
      </div>

      {/* Status Badges */}
        <div className="flex flex-wrap gap-1.5 sm:gap-2">
          <div className="flex items-center gap-1 px-2 sm:px-3 py-1 bg-stealth-900 rounded-full border border-stealth-700 text-xs whitespace-nowrap">
            <span className="text-stealth-400 flex-shrink-0">Red:</span>
            <span className="font-semibold text-red-400 flex-shrink-0">
            {data.red_count}
          </span>
        </div>
        <div className="flex items-center gap-1 px-2 sm:px-3 py-1 bg-stealth-900 rounded-full border border-stealth-700 text-xs whitespace-nowrap">
          <span className="text-stealth-400 flex-shrink-0">Yellow:</span>
          <span className="font-semibold text-yellow-400 flex-shrink-0">
            {data.yellow_count}
          </span>
        </div>
        </div>
        {(data.confidence || coverageText || coreCoverageText) && (
          <div className="flex flex-wrap gap-1.5 sm:gap-2">
            {data.confidence && (
              <div className="flex items-center gap-1 px-2 sm:px-3 py-1 bg-stealth-900 rounded-full border border-stealth-700 text-xs whitespace-nowrap">
                <span className="text-stealth-400 flex-shrink-0">Data confidence</span>
                <span className={`font-semibold flex-shrink-0 ${confidenceTone}`}>{data.confidence}</span>
              </div>
            )}
            {coverageText && (
              <div className="flex items-center gap-1 px-2 sm:px-3 py-1 bg-stealth-900 rounded-full border border-stealth-700 text-xs whitespace-nowrap text-stealth-200">
                {coverageText}
              </div>
            )}
            {coreCoverageText && (
              <div className="flex items-center gap-1 px-2 sm:px-3 py-1 bg-stealth-900 rounded-full border border-stealth-700 text-xs whitespace-nowrap text-stealth-200">
                {coreCoverageText}
              </div>
            )}
          </div>
        )}

      {data.confidence && (
        <div className="text-xs leading-5 text-stealth-300">
          {stale || missing || partial ? (
            <p className="text-amber-300">
              {stale && `Overdue or unverified inputs — ${stale}. `}
              {partial && `Partial source coverage — ${partial}. `}
              {missing && `Missing inputs — ${missing}. `}
              {data.confidence === "LOW" && "Core data is incomplete or overdue."}
            </p>
          ) : data.confidence === "HIGH" && "All model inputs are present and within their freshness limits."}
          {data.freshness && (
            <details>
              <summary className="cursor-pointer text-stealth-300">Observation dates and release schedule</summary>
              {Object.entries(data.freshness).map(([code, check]) => (
                <div key={code} className={check.stale ? "text-amber-300" : ""}>
                  <strong>{inputLabel(code)}</strong> · {check.detail}
                </div>
              ))}
              <p>Monthly releases allow until 1 pm Eastern for the midday refresh. Confidence measures input coverage and age. It does not predict returns.</p>
            </details>
          )}
        </div>
      )}

      {history.length > 0 && (() => {
        const chartData = history.map(item => ({
          ...item,
          timestampNum: Date.parse(item.timestamp.slice(0, 10) + "T00:00:00Z"),
        }));
        const timestamps = chartData.map(d => d.timestampNum);
        const low = Math.min(30, Math.floor(scoreLow));
        const high = Math.max(80, Math.ceil(scoreHigh));
        const minTime = Math.min(...timestamps);
        const maxTime = Math.max(...timestamps);
        
        // Generate evenly spaced tick positions (5 ticks total, including start and end)
        const tickPositions: number[] = [];
        for (let i = 0; i < 5; i++) {
          tickPositions.push(minTime + (maxTime - minTime) * (i / 4));
        }
        
        return (
          <ScoreComposition history={history}>
            <p className="mb-2 text-xs text-stealth-400">Red below 40 · Yellow from 40 · Green from 70</p>
            <div className="h-56 w-full sm:h-64">
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <ComposedChart
                  accessibilityLayer
                  aria-label="Daily stability score with state thresholds at 40 and 70"
                  data={chartData}
                  margin={{ ...CHART_MARGIN, right: 6, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
                  <XAxis
                    dataKey="timestampNum"
                    type="number"
                    domain={[minTime, maxTime]}
                    scale="linear"
                    ticks={minTime === maxTime ? [minTime] : tickPositions}
                    tickFormatter={(v: number) => new Date(v).toLocaleDateString("en-US", {
                      month: "short", timeZone: "UTC",
                      ...(trendPeriod === 365 ? { year: "numeric" } : { day: "numeric" }),
                    })}
                    tick={{ fill: "var(--chart-axis-tick)", fontSize: 12 }}
                    stroke="#555560"
                  />
                  <YAxis
                    yAxisId="score"
                    tick={{ fill: "var(--chart-axis-tick)", fontSize: 12 }}
                    stroke="#555560"
                    width={30}
                    domain={[low, high]}
                    ticks={[low, 40, 55, 70, high]}
                    scale="linear"
                  />
                  <ReferenceArea yAxisId="score" y1={low} y2={40} fill="#ef4444" fillOpacity={0.12} />
                  <ReferenceArea yAxisId="score" y1={40} y2={70} fill="#eab308" fillOpacity={0.10} />
                  <ReferenceArea yAxisId="score" y1={70} y2={high} fill="#10b981" fillOpacity={0.12} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "var(--chart-tooltip-bg)",
                      borderColor: "#555560",
                      borderRadius: "6px",
                      padding: "8px",
                    }}
                    labelStyle={{ color: "#a4a4b0", fontSize: 12 }}
                    itemStyle={{ color: "#ffffff", fontSize: 12 }}
                    formatter={(value: number) => [value.toFixed(1), "Daily score"]}
                    labelFormatter={(label: string | number, entries) => {
                      const day = entries[0]?.payload as SystemHistoryPoint | undefined;
                      const notice = Object.entries(day?.close_review ?? {}).map(([code, check]) =>
                        inputLabel(code) + " " + (check === "differs" ? "differs from replay" : check));
                      return [new Date(label).toLocaleDateString(undefined, { timeZone: "UTC" }), ...notice].join(" · ");
                    }}
                  />
                  <ReferenceLine
                    yAxisId="score"
                    y={70}
                    stroke="#10b981"
                    strokeDasharray="3 3"
                    opacity={0.3}
                  />
                  <ReferenceLine
                    yAxisId="score"
                    y={40}
                    stroke="#ef4444"
                    strokeDasharray="3 3"
                    opacity={0.3}
                  />
                  <Line
                    type="linear"
                    yAxisId="score"
                    dataKey="composite_score"
                    stroke="#7ec6ff"
                    strokeWidth={2.5}
                    dot={chartData.length === 1}
                    animationDuration={300}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </ScoreComposition>
        );
      })()}

      <DetailsDisclosure
        label="System score details"
        preview={scoreSeries.length > 0 && (
          <span className="grid grid-cols-2 gap-3 tabular-nums">
            <span>
              <span className="block text-stealth-400">Average · {periodLabel}</span>
              <span className="block font-semibold text-stealth-100">{scoreAverage.toFixed(1)}</span>
            </span>
            <span>
              <span className="block text-stealth-400">Range · {periodLabel}</span>
              <span className="block font-semibold text-stealth-100">{scoreLow.toFixed(1)}–{scoreHigh.toFixed(1)}</span>
            </span>
          </span>
        )}
      >
        <p>{systemSummary}</p>
      </DetailsDisclosure>
    </article>
  );
};

export default SystemOverviewWidget;
