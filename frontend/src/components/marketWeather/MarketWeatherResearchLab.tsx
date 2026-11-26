import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";

import { Activity, ArrowRight, BookOpen, ChevronDown, FlaskConical, Info, Layers, RotateCcw } from "lucide-react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import DayShapeReading from "./DayShapeReading";
import { useSiteTheme } from "../../theme/SiteThemeProvider";
import type {
  MarketWeatherAnalogStatus,
  MarketWeatherContextRelationship,
  MarketWeatherDerivativePoint,
  MarketWeatherLanguageView,
  MarketWeatherLexiconArchetype,
  MarketWeatherLexiconMotif,
  MarketWeatherPricePoint,
  MarketWeatherResearch,
  MarketWeatherStrataLatest,
  MarketWeatherTimeframe,
  MarketWeatherTimelineLens,
} from "../../types/marketWeather";
import {
  buildGroundedStateProfile,
  MARKET_FIELD_METRICS,
  marketStateColor,
  robustFieldDeviations,
} from "../../utils/marketWeatherLexicon";
import {
  buildDirectionalPhaseRuns,
  buildLearnedFormRuns,
  buildMarketStateTimeline,
  focusedRatioDomain,
  sliceMarketStateTimeline,
} from "../../utils/marketWeatherTimeline";
import type {
  MarketDirectionalPhase,
  MarketStateTimelinePoint,
  MarketTimelineWindow,
} from "../../utils/marketWeatherTimeline";

type DerivativeKey = "pressure" | "velocity" | "acceleration" | "jerk" | "snap";

const DayShapeDictionary = lazy(() => import("./DayShapeDictionary"));

function readThemeColor(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  return window.getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

interface MarketWeatherResearchLabProps {
  research: MarketWeatherResearch;
  price: MarketWeatherPricePoint[];
  symbol: string;
  timeframe: MarketWeatherTimeframe;
  barSize: string;
  view?: MarketWeatherLanguageView;
  onViewChange?: (view: MarketWeatherLanguageView) => void;
  timelineLens?: MarketWeatherTimelineLens;
  onTimelineLensChange?: (lens: MarketWeatherTimelineLens) => void;
  timelineWindow?: MarketTimelineWindow;
  onTimelineWindowChange?: (window: MarketTimelineWindow) => void;
}

const DERIVATIVES: Array<{ key: DerivativeKey; label: string }> = [
  { key: "pressure", label: "Pressure" },
  { key: "velocity", label: "Change" },
  { key: "acceleration", label: "Acceleration" },
  { key: "jerk", label: "Jerk" },
  { key: "snap", label: "Snap" },
];

const STRATA: Array<{
  key: keyof Pick<MarketWeatherStrataLatest, "structure" | "kinematics" | "geometry" | "information" | "propagation">;
  label: string;
}> = [
  { key: "structure", label: "Trend + horizon agreement" },
  { key: "kinematics", label: "Reorganization" },
  { key: "geometry", label: "Boundary activity" },
  { key: "information", label: "Information / ordinal disorder" },
  { key: "propagation", label: "Propagation" },
];

const FOUNDATIONS = [
  ["Permutation entropy", "Bandt & Pompe (2002)", "https://link.aps.org/doi/10.1103/PhysRevLett.88.174102"],
  ["Optical-flow constraint", "Horn & Schunck (1981)", "https://doi.org/10.1016/0004-3702(81)90024-2"],
  ["Multiscaling", "Mandelbrot, Fisher & Calvet (1997)", "https://cowles.yale.edu/node/145456"],
  ["Time-causal scale-space", "Lindeberg (2017)", "https://link.springer.com/article/10.1007/s10851-016-0691-3"],
  ["State-space reconstruction", "Takens (1981)", "https://doi.org/10.1007/BFb0091924"],
  ["Surrogate-data nulls", "Theiler et al. (1992)", "https://doi.org/10.1016/0167-2789(92)90102-S"],
  ["Multiple-test discipline", "Harvey, Liu & Zhu (2016)", "https://academic.oup.com/rfs/article/29/1/5/1843824"],
  ["Option-implied return information", "Cremers & Weinbaum (2010)", "https://doi.org/10.1017/S002210901000013X"],
  ["Algorithmic technical patterns", "Lo, Mamaysky & Wang (2000)", "https://doi.org/10.1111/0022-1082.00265"],
  ["Forecast-origin evaluation", "Tashman (2000)", "https://doi.org/10.1016/S0169-2070(00)00065-0"],
  ["False-discovery control", "Benjamini & Hochberg (1995)", "https://doi.org/10.1111/j.2517-6161.1995.tb02031.x"],
  ["Option/equity timestamp alignment", "Wallmeier (2024)", "https://doi.org/10.1002/fut.22495"],
] as const;

function formatRate(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? "Not available" : `${Math.round(value * 100)}%`;
}

function formatReturn(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "Not available";
  const percent = value * 100;
  return `${percent > 0 ? "+" : ""}${percent.toFixed(2)}%`;
}

function parseTimestamp(value: string): Date {
  return new Date(value.includes("T") ? value : `${value}T00:00:00`);
}

function formatDate(value: string, timeframe: MarketWeatherTimeframe): string {
  const date = parseTimestamp(value);
  if (Number.isNaN(date.getTime())) return value;
  if (timeframe === "1D") return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (timeframe === "1W") return date.toLocaleDateString(undefined, { month: "short", year: "2-digit" });
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric" });
}

function formatObservationDate(value: string, timeframe: MarketWeatherTimeframe): string {
  const date = parseTimestamp(value);
  if (Number.isNaN(date.getTime())) return value;
  return ["1D", "1W"].includes(timeframe)
    ? date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
    : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric" });
}

function sampleLabel(sampleSize: number): string {
  if (sampleSize < 5) return "Too few holdout observations";
  if (sampleSize < 20) return "Limited holdout evidence";
  return "Descriptive holdout evidence";
}

export interface MarketWeatherAnalogPresentation {
  status: MarketWeatherAnalogStatus;
  withhold: boolean;
  headline: string | null;
  calibrationLabel: string;
  summary: string | null;
  holdoutTitle: string;
  holdoutMessage: string | null;
}

export function resolveAnalogPresentation({
  status,
  legacyTailFlag,
  support,
  minimumSupport,
}: {
  status?: MarketWeatherAnalogStatus;
  legacyTailFlag?: boolean | null;
  support: number;
  minimumSupport: number;
}): MarketWeatherAnalogPresentation {
  const resolvedStatus = status ?? (
    typeof legacyTailFlag !== "boolean"
      ? "insufficient_calibration_support"
      : legacyTailFlag
        ? "withheld_extreme_calibration_tail"
        : "descriptive_reference_available"
  );

  if (resolvedStatus === "insufficient_calibration_support") {
    return {
      status: resolvedStatus,
      withhold: true,
      headline: "Historical analog unavailable",
      calibrationLabel: "Insufficient same-Form support",
      summary: `Only ${support} same-Form calibration observations are available; ${minimumSupport} are required before similarity can be assessed.`,
      holdoutTitle: "Similar-holdout outcomes unavailable",
      holdoutMessage: "The state has descriptive holdout outcomes, but this bar does not have enough independent same-Form calibration support to establish that they are a relevant analog. The outcome values are therefore not shown.",
    };
  }

  if (resolvedStatus === "withheld_extreme_calibration_tail") {
    return {
      status: resolvedStatus,
      withhold: true,
      headline: "Historical analog withheld",
      calibrationLabel: "Extreme calibration-distance tail",
      summary: "The current centroid distance is more extreme than the supported same-Form calibration reference.",
      holdoutTitle: "Similar-holdout outcomes withheld",
      holdoutMessage: "This bar falls in the extreme calibration-distance tail for its assigned Form. The state-level outcomes exist, but presenting them here would imply a similarity the calibration evidence does not support.",
    };
  }

  return {
    status: resolvedStatus,
    withhold: false,
    headline: null,
    calibrationLabel: "Within calibration reference",
    summary: null,
    holdoutTitle: "What followed similar holdout bars",
    holdoutMessage: null,
  };
}

function StateDeviationBars({
  archetype,
  research,
  compact = false,
}: {
  archetype: MarketWeatherLexiconArchetype;
  research: MarketWeatherResearch;
  compact?: boolean;
}) {
  const features = research.lexicon?.features ?? [];
  const deviations = robustFieldDeviations(archetype.centroid, features);
  const ranked = deviations.slice().sort((left, right) => Math.abs(right.robustDeviation) - Math.abs(left.robustDeviation));
  const visible = ranked.slice(0, compact ? 3 : 8);

  return (
    <div className="space-y-2" aria-label="Difference from the model-fit baseline">
      {visible.map((deviation) => {
        const magnitude = Math.min(50, Math.abs(deviation.robustDeviation) / 3 * 50);
        const positive = deviation.robustDeviation >= 0;
        return (
          <div key={deviation.id} className="grid grid-cols-[minmax(86px,1fr)_minmax(90px,1.4fr)_52px] items-center gap-2 text-xs">
            <span className="truncate text-stealth-300">{deviation.label}</span>
            <div className="relative h-2.5 overflow-hidden rounded-full bg-stealth-800" aria-hidden="true">
              <span className="absolute inset-y-0 left-1/2 w-px bg-stealth-500" />
              <span
                className={`absolute inset-y-0 rounded-full ${positive ? "bg-sky-300" : "bg-violet-300"}`}
                style={positive ? { left: "50%", width: `${magnitude}%` } : { right: "50%", width: `${magnitude}%` }}
              />
            </div>
            <span className="text-right font-mono text-stealth-300">
              {deviation.robustDeviation > 0 ? "+" : ""}{deviation.robustDeviation.toFixed(1)}
            </span>
          </div>
        );
      })}
      {!compact ? <p className="text-xs leading-5 text-stealth-400">The eight largest differences are shown. The center line is the model-fit median; numbers are fit-spread units (normally interquartile ranges), while bar lengths cap at three for display.</p> : null}
    </div>
  );
}

const TIMELINE_WINDOWS: MarketTimelineWindow[] = [60, 120, 250, "all"];
const TIMELINE_LENSES: Array<{ id: MarketWeatherTimelineLens; label: string }> = [
  { id: "direction", label: "Direction" },
  { id: "structure", label: "Structure" },
  { id: "carriers", label: "Carriers" },
  { id: "range", label: "Range" },
  { id: "context", label: "Context" },
];

const PHASE_STYLES: Record<MarketDirectionalPhase, { label: string; color: string }> = {
  "positive-strengthening": { label: "Positive · strengthening", color: "#38bdf8" },
  "positive-fading": { label: "Positive · fading", color: "#7dd3fc" },
  "negative-strengthening": { label: "Negative · strengthening", color: "#8b5cf6" },
  "negative-fading": { label: "Negative · fading", color: "#c4b5fd" },
  balanced: { label: "Balanced", color: "#94a3b8" },
};

function formatSignedScore(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}`;
}

function formatRatio(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${value.toFixed(2)}×`;
}

function activeTimelineDate(state: unknown): string | null {
  if (!state || typeof state !== "object" || !("activeLabel" in state)) return null;
  const activeLabel = (state as { activeLabel?: unknown }).activeLabel;
  return typeof activeLabel === "string" ? activeLabel : null;
}

function EmptyTimelineTooltip() {
  return null;
}

function TimelineCursor({ selectedDate }: { selectedDate: string }) {
  return <ReferenceLine x={selectedDate} stroke="#e2e8f0" strokeDasharray="3 4" strokeOpacity={0.72} />;
}

function TimelineTrackHeader({
  title,
  scale,
  children,
}: {
  title: string;
  scale: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
      <div>
        <h4 className="text-sm font-semibold text-white">{title}</h4>
        <p className="mt-0.5 text-xs text-stealth-400">{scale}</p>
      </div>
      {children ? <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-stealth-300">{children}</div> : null}
    </div>
  );
}

const RELATIONSHIP_STATUS: Record<MarketWeatherContextRelationship["status"], { label: string; tone: string }> = {
  persistent: { label: "Persistent", tone: "text-sky-200" },
  directionally_consistent: { label: "Sign held", tone: "text-stealth-200" },
  unstable: { label: "Sign changed", tone: "text-violet-200" },
  insufficient: { label: "Building history", tone: "text-stealth-500" },
};

function associationColor(value: number): string {
  const opacity = Math.min(0.9, 0.12 + Math.abs(value) * 0.78);
  return value >= 0 ? `rgba(56, 189, 248, ${opacity})` : `rgba(167, 139, 250, ${opacity})`;
}

function formatContextValue(value: number | null | undefined, suffix = ""): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}${suffix}`;
}

function ContextEvidenceLens({
  research,
  selected,
}: {
  research: MarketWeatherResearch;
  selected: MarketStateTimelinePoint;
}) {
  const context = research.context;
  if (!context || context.error) {
    return (
      <div className="rounded-xl border border-stealth-700 bg-stealth-950/35 p-4 text-sm text-stealth-400">
        Cross-market context is unavailable. The price-derived field is unchanged.
      </div>
    );
  }

  const optionality = context.optionality;
  const relationships = context.cross_market?.relationships ?? [];
  const persistentRelationships = relationships.filter((relationship) => relationship.status === "persistent");
  const relationshipTakeaway = persistentRelationships.length === 1
    ? `${persistentRelationships[0].label} is the only relationship that persisted in validation; rising pressure has accompanied ${Number(persistentRelationships[0].holdout_rho) >= 0 ? "stronger" : "weaker"} ticker returns. The others remain exploratory.`
    : persistentRelationships.length > 1
      ? `${persistentRelationships.map((relationship) => relationship.label).join(", ")} persisted in validation. The remaining inputs are still exploratory.`
      : "No cross-market input has repeated strongly enough in validation yet; treat every row as exploratory.";
  const optionsState = optionality?.relative_richness_state === "implied_below_realized"
    ? "IV below realized"
    : optionality?.relative_richness_state === "implied_above_realized"
      ? "IV above realized"
      : optionality?.relative_richness_state === "near_realized"
        ? "IV near realized"
        : "No current snapshot";

  return (
    <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(250px,.82fr)_minmax(0,1.55fr)]">
      <div className="order-2 space-y-3 lg:order-1">
        <div className="rounded-xl border border-stealth-700 bg-stealth-950/35 p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-white">Price structure</h4>
              <p className="mt-0.5 text-xs text-stealth-400">Prior 20 bars · causal boundaries</p>
            </div>
            <span className="rounded-full border border-stealth-700 px-2 py-1 text-xs capitalize text-stealth-300">{selected.priceActionState?.replace(/_/g, " ") ?? "Unavailable"}</span>
          </div>
          <div className="mt-3 grid grid-cols-3 divide-x divide-stealth-700 rounded-lg border border-stealth-700">
            <div className="min-w-0 p-2"><span className="block text-xs text-stealth-500">Support</span><strong className="mt-1 block truncate font-mono text-sm text-white">{selected.support20 === null ? "—" : `$${selected.support20.toFixed(2)}`}</strong></div>
            <div className="min-w-0 p-2"><span className="block text-xs text-stealth-500">Range</span><strong className="mt-1 block truncate font-mono text-sm text-white">{selected.rangePosition20 === null ? "—" : `${selected.rangePosition20.toFixed(0)}%`}</strong></div>
            <div className="min-w-0 p-2"><span className="block text-xs text-stealth-500">Resistance</span><strong className="mt-1 block truncate font-mono text-sm text-white">{selected.resistance20 === null ? "—" : `$${selected.resistance20.toFixed(2)}`}</strong></div>
          </div>
          <p className="mt-2 text-xs text-stealth-400">{formatContextValue(selected.return5BarPct, "%")} over 5 bars · {formatContextValue(selected.trendGap20Pct, "%")} vs 20-bar mean</p>
        </div>

        <div className="rounded-xl border border-stealth-700 bg-stealth-950/35 p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-white">Option-implied context</h4>
              <p className="mt-0.5 text-xs text-stealth-400">Current snapshot only · not stretched backward</p>
            </div>
            <span className={`rounded-full border px-2 py-1 text-xs ${optionality?.freshness === "fresh" ? "border-sky-400/25 text-sky-200" : "border-amber-300/25 text-amber-200"}`}>{optionality?.freshness ?? "unavailable"}</span>
          </div>
          <strong className="mt-3 block text-base text-white">{optionsState}</strong>
          {optionality?.available ? (
            <>
              <div className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                <div><span className="block text-stealth-500">IV / HV</span><span className="mt-0.5 block font-mono text-stealth-200">{optionality.iv30_pct?.toFixed(1) ?? "—"} / {optionality.hv30_pct?.toFixed(1) ?? "—"}</span></div>
                <div><span className="block text-stealth-500">Spread</span><span className="mt-0.5 block font-mono text-stealth-200">{formatContextValue(optionality.iv_hv_spread_points, " pts")}</span></div>
                <div><span className="block text-stealth-500">Chain IV pct</span><span className="mt-0.5 block font-mono text-stealth-200">{optionality.iv_cross_section_percentile_pct?.toFixed(0) ?? "—"}%</span></div>
                <div><span className="block text-stealth-500">Extrinsic share</span><span className="mt-0.5 block font-mono text-stealth-200">{optionality.avg_extrinsic_share_pct?.toFixed(1) ?? "—"}%</span></div>
              </div>
              <p className="mt-2 text-xs leading-5 text-stealth-500">IV/HV shows relative richness, not proven arbitrage. Chain IV percentile compares the current scan, not historical IV. {optionality.scanner_evidence ? `${optionality.scanner_evidence.events} dated Secret Options event${optionality.scanner_evidence.events === 1 ? "" : "s"} retained.` : "No Secret Options event history for this ticker."}</p>
            </>
          ) : (
            <p className="mt-1 text-xs leading-5 text-stealth-400">No current Stock Analysis options snapshot{optionality?.scanner_evidence ? `; ${optionality.scanner_evidence.events} dated Secret Options event${optionality.scanner_evidence.events === 1 ? " is" : "s are"} retained separately.` : " or dated Secret Options event is available for this ticker."}</p>
          )}
        </div>
      </div>

      <div className="order-1 min-w-0 rounded-xl border border-stealth-700 bg-stealth-950/35 p-3 lg:order-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-white">Cross-market relationship surface</h4>
            <p className="mt-0.5 text-xs text-stealth-400">How daily pressure changes have moved with later ticker returns</p>
          </div>
          <span className="rounded-full border border-violet-300/20 bg-violet-300/5 px-2 py-1 text-xs text-violet-200">Research only</span>
        </div>
        <p className="mt-3 rounded-lg border border-sky-400/15 bg-sky-400/5 px-3 py-2 text-xs leading-5 text-stealth-300">{relationshipTakeaway}</p>
        <div className="mt-3 space-y-2">
          {relationships.map((relationship) => {
            const status = RELATIONSHIP_STATUS[relationship.status];
            const firstAssociation = relationship.rolling_association[0];
            const lastAssociation = relationship.rolling_association[relationship.rolling_association.length - 1];
            const associationLabel = `${relationship.label} rolling association${firstAssociation && lastAssociation ? ` from ${formatObservationDate(firstAssociation.date, "1D")} to ${formatObservationDate(lastAssociation.date, "1D")}` : ""}; validated relationship ${relationship.holdout_rho === null ? "unavailable" : relationship.holdout_rho.toFixed(2)}; ${status.label.toLowerCase()}`;
            return (
              <div key={relationship.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_78px] items-center gap-2 rounded-lg border border-stealth-800 bg-stealth-950/30 px-2 py-2 sm:grid-cols-[minmax(132px,.9fr)_minmax(120px,1.5fr)_92px]">
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-2"><span className="truncate text-xs font-medium text-stealth-200">{relationship.label}</span><span className={`shrink-0 text-xs ${relationship.freshness === "fresh" ? "text-sky-300" : "text-amber-300"}`}>●</span></div>
                  <span className="mt-0.5 block truncate text-xs text-stealth-400">Pressure {formatContextValue(relationship.current_pressure_change)} · {relationship.selected_lag_days ?? "—"}-day lag</span>
                </div>
                <div className="col-span-2 row-start-2 flex h-5 min-w-0 gap-px overflow-hidden rounded bg-stealth-900 sm:col-span-1 sm:row-start-auto" role="img" aria-label={associationLabel}>
                  {relationship.rolling_association.length ? relationship.rolling_association.map((point) => (
                    <span key={point.date} className="min-w-[2px] flex-1" style={{ backgroundColor: associationColor(point.rho) }} title={`${formatObservationDate(point.date, "1D")} · rho ${point.rho > 0 ? "+" : ""}${point.rho.toFixed(2)}`} />
                  )) : <span className="m-auto text-xs text-stealth-600">insufficient history</span>}
                </div>
                <div className="col-start-2 row-start-1 text-right sm:col-start-auto sm:row-start-auto">
                  <strong className="block font-mono text-xs text-white">ρ {relationship.holdout_rho === null ? "—" : `${relationship.holdout_rho > 0 ? "+" : ""}${relationship.holdout_rho.toFixed(2)}`}</strong>
                  <span className={`mt-0.5 block text-xs ${status.tone}`}>{status.label}</span>
                </div>
              </div>
            );
          })}
          {!relationships.length ? <p className="rounded-lg border border-stealth-800 p-3 text-xs text-stealth-500">No timestamp-aligned cached histories are available.</p> : null}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-stealth-400">
          <span>Violet = inverse · blue = same direction · faint = weak</span>
          <span>Lag chosen on earlier data and checked on the final 30%; multiple tests adjusted.</span>
        </div>
      </div>
    </div>
  );
}

function MarketStateTimeline({
  price,
  research,
  timeframe,
  timelineWindow: controlledTimelineWindow,
  onTimelineWindowChange,
  timelineLens: controlledTimelineLens,
  onTimelineLensChange,
}: {
  price: MarketWeatherPricePoint[];
  research: MarketWeatherResearch;
  timeframe: MarketWeatherTimeframe;
  timelineWindow?: MarketTimelineWindow;
  onTimelineWindowChange?: (window: MarketTimelineWindow) => void;
  timelineLens?: MarketWeatherTimelineLens;
  onTimelineLensChange?: (lens: MarketWeatherTimelineLens) => void;
}) {
  const lexicon = research.lexicon!;
  const timeline = useMemo(() => buildMarketStateTimeline(price, research), [price, research]);
  const [internalTimelineWindow, setInternalTimelineWindow] = useState<MarketTimelineWindow>(120);
  const [internalTimelineLens, setInternalTimelineLens] = useState<MarketWeatherTimelineLens>("direction");
  const timelineWindow = controlledTimelineWindow ?? internalTimelineWindow;
  const activeLens = controlledTimelineLens ?? internalTimelineLens;
  const chooseTimelineWindow = (nextWindow: MarketTimelineWindow) => {
    if (onTimelineWindowChange) onTimelineWindowChange(nextWindow);
    else setInternalTimelineWindow(nextWindow);
  };
  const chooseTimelineLens = (nextLens: MarketWeatherTimelineLens) => {
    if (onTimelineLensChange) onTimelineLensChange(nextLens);
    else setInternalTimelineLens(nextLens);
  };
  const visible = useMemo(() => sliceMarketStateTimeline(timeline, timelineWindow), [timeline, timelineWindow]);
  const latestDate = visible[visible.length - 1]?.date ?? "";
  const [selectedDate, setSelectedDate] = useState(latestDate);
  const selectedDateRef = useRef(selectedDate);
  const pendingDateRef = useRef<string | null>(null);
  const inspectFrameRef = useRef<number | null>(null);
  const indexByDate = useMemo(() => new Map(visible.map((point, index) => [point.date, index])), [visible]);

  useEffect(() => {
    pendingDateRef.current = null;
    if (inspectFrameRef.current !== null) {
      cancelAnimationFrame(inspectFrameRef.current);
      inspectFrameRef.current = null;
    }
    if (latestDate && !indexByDate.has(selectedDateRef.current)) {
      selectedDateRef.current = latestDate;
      setSelectedDate(latestDate);
    }
  }, [indexByDate, latestDate]);

  useEffect(() => () => {
    if (inspectFrameRef.current !== null) cancelAnimationFrame(inspectFrameRef.current);
  }, []);

  const selectedIndex = indexByDate.get(selectedDate) ?? Math.max(0, visible.length - 1);
  const selected = visible[selectedIndex];
  const directionalRuns = useMemo(() => buildDirectionalPhaseRuns(visible), [visible]);
  const learnedFormRuns = useMemo(() => buildLearnedFormRuns(visible), [visible]);
  const carrierDomain = useMemo(
    () => focusedRatioDomain(visible, ["volatilityRatio", "participationRatio", "liquidityRatio"]),
    [visible],
  );
  const stateNumberById = useMemo(
    () => new Map(lexicon.archetypes.map((archetype, index) => [archetype.id, index + 1])),
    [lexicon.archetypes],
  );
  const learnedTransitions = useMemo(
    () => learnedFormRuns
      .filter((run) => run.stateId !== null)
      .reduce((count, run, index, runs) => count + (index > 0 && runs[index - 1].stateId !== run.stateId ? 1 : 0), 0),
    [learnedFormRuns],
  );
  const cutoff = lexicon.distance_metric.outside_range_cutoff ?? 0.05;
  const rangeLabel = selected?.calibrationDistanceTailRank === null || selected?.calibrationDistanceTailRank === undefined
    ? "Same-Form calibration reference unavailable"
    : selected.inExtremeCalibrationTail
      ? "Extreme calibration-distance tail"
      : "Within calibration-distance reference";
  const selectedStateNumber = selected?.stateId ? stateNumberById.get(selected.stateId) : undefined;

  if (!selected) return null;

  const lensReadout = activeLens === "direction"
    ? { label: "Direction", value: `${formatSignedScore(selected.pressure)} · Δ ${formatSignedScore(selected.pressureChange)}`, detail: null, warning: false }
    : activeLens === "structure"
      ? { label: "Trend and agreement", value: `${Math.round(selected.organization ?? 0)} composite · ${Math.round(selected.disorder ?? 0)} information · ${Math.round(selected.propagation ?? 0)} propagation`, detail: "Composite includes a 42-point flat-field agreement reference", warning: false }
      : activeLens === "carriers"
        ? { label: "Market carriers", value: `${formatRatio(selected.volatilityRatio)} vol · ${formatRatio(selected.participationRatio)} participation · ${formatRatio(selected.liquidityRatio)} liquidity`, detail: "Each relative to its own causal baseline", warning: false }
        : activeLens === "range"
          ? { label: "Calibration-distance evidence", value: rangeLabel, detail: `upper-tail rank ${selected.calibrationDistanceTailRank?.toFixed(3) ?? "—"} · cutoff ${cutoff.toFixed(2)}`, warning: Boolean(selected.inExtremeCalibrationTail) }
          : { label: "Price context", value: `${selected.priceActionState?.replace(/_/g, " ") ?? "Unavailable"} · ${selected.rangePosition20?.toFixed(0) ?? "—"}% of prior range`, detail: "Support and resistance use the prior 20 bars", warning: selected.priceActionState === "breakdown" };

  const commitSelectedDate = (date: string) => {
    if (!date || date === selectedDateRef.current) return;
    selectedDateRef.current = date;
    setSelectedDate(date);
  };

  const inspect = (state: unknown) => {
    const date = activeTimelineDate(state);
    if (!date || date === selectedDateRef.current) return;
    pendingDateRef.current = date;
    if (inspectFrameRef.current !== null) return;
    inspectFrameRef.current = requestAnimationFrame(() => {
      inspectFrameRef.current = null;
      const nextDate = pendingDateRef.current;
      pendingDateRef.current = null;
      if (nextDate) commitSelectedDate(nextDate);
    });
  };

  const resetToLatest = () => {
    pendingDateRef.current = null;
    if (inspectFrameRef.current !== null) {
      cancelAnimationFrame(inspectFrameRef.current);
      inspectFrameRef.current = null;
    }
    commitSelectedDate(latestDate);
  };

  return (
    <article className="min-w-0 overflow-hidden rounded-2xl border border-stealth-700 bg-stealth-950/30">
      <header className="border-b border-stealth-700 p-3 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-3xl">
            <h3 className="text-lg font-semibold text-white">Market state through time</h3>
            <p className="mt-1 text-xs leading-5 text-stealth-400">One shared cursor connects price to the measurements that produced each description. Historical diagnostics, not forecasts.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-stealth-700 bg-stealth-950/45 p-1" role="group" aria-label="Timeline window">
              {TIMELINE_WINDOWS.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={timelineWindow === option}
                  onClick={() => chooseTimelineWindow(option)}
                  className={`min-h-11 rounded-lg px-3 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 sm:min-h-11 ${timelineWindow === option ? "bg-sky-400/15 text-sky-100 ring-1 ring-sky-400/25" : "text-stealth-400 hover:text-white"}`}
                >
                  {option === "all" ? "All" : option}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={resetToLatest}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-stealth-700 px-3 text-xs text-stealth-300 transition hover:border-stealth-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
            >
              <RotateCcw className="h-3.5 w-3.5" />Latest
            </button>
          </div>
        </div>

        <div className="mt-3 overflow-hidden rounded-xl border border-stealth-700 bg-stealth-950/35">
          <div className="grid md:grid-cols-[1.15fr_.45fr_1.6fr] md:divide-x md:divide-stealth-700">
            <div className="p-3">
              <span className="text-xs uppercase tracking-[0.12em] text-stealth-500">Inspected bar</span>
              <strong className="mt-1 block text-base text-white">{PHASE_STYLES[selected.directionalPhase].label}</strong>
              <span className="mt-1 block text-xs text-stealth-400">{formatObservationDate(selected.date, timeframe)} · {selectedStateNumber ? `Form ${selectedStateNumber}` : "before learned evaluation"}</span>
            </div>
            <div className="border-t border-stealth-700 p-3 md:border-t-0">
              <span className="text-xs text-stealth-400">Close</span>
              <strong className="mt-1 block font-mono text-base text-white">${selected.close.toFixed(2)}</strong>
            </div>
            <div className="border-t border-stealth-700 p-3 md:border-t-0">
              <span className="text-xs text-stealth-400">{lensReadout.label}</span>
              <strong className={`mt-1 block font-mono text-sm ${lensReadout.warning ? "text-amber-200" : "text-white"}`}>{lensReadout.value}</strong>
              {lensReadout.detail ? <span className="mt-1 block text-xs text-stealth-400">{lensReadout.detail}</span> : null}
            </div>
          </div>
        </div>
      </header>

      <div className="divide-y divide-stealth-700">
        <section className="p-3 sm:p-4">
          <TimelineTrackHeader title="Price" scale={`Actual close · ${visible.length} bars`}>
            {activeLens === "context" ? (
              <>
                <span><span className="mr-1.5 inline-block w-5 border-t-2 border-dashed border-violet-300 align-middle" />Prior support</span>
                <span><span className="mr-1.5 inline-block w-5 border-t-2 border-dotted border-amber-300 align-middle" />Prior resistance</span>
              </>
            ) : null}
          </TimelineTrackHeader>
          <div className="h-[165px] min-w-0 sm:h-[180px]">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                accessibilityLayer
                aria-label="Closing price over the selected window with measured directional phases"
                data={visible}
                margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                onMouseMove={inspect}
                onClick={inspect}
              >
                <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 5" vertical={false} />
                <XAxis dataKey="date" hide />
                <YAxis domain={["auto", "auto"]} width={58} tick={{ fill: "var(--chart-axis-tick)", fontSize: 12 }} tickFormatter={(value: number) => `$${Number(value).toFixed(0)}`} axisLine={false} tickLine={false} />
                <TimelineCursor selectedDate={selected.date} />
                <Tooltip content={<EmptyTimelineTooltip />} cursor={false} />
                {activeLens === "context" ? <Line type="stepAfter" dataKey="support20" stroke="#c4b5fd" strokeWidth={1.5} strokeDasharray="6 4" dot={false} connectNulls={false} isAnimationActive={false} /> : null}
                {activeLens === "context" ? <Line type="stepAfter" dataKey="resistance20" stroke="#fcd34d" strokeWidth={1.5} strokeDasharray="2 4" dot={false} connectNulls={false} isAnimationActive={false} /> : null}
                <Line type="monotone" dataKey="close" stroke="#7dd3fc" strokeWidth={2.5} dot={false} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-2 space-y-2 pl-[58px] pr-2">
            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-stealth-400"><span>Measured directional phase</span><span>{Math.max(0, directionalRuns.length - 1)} phase changes</span></div>
              <div className="flex h-6 min-w-0 overflow-hidden rounded-md border border-stealth-700 bg-stealth-900" role="img" aria-label={`${directionalRuns.length} measured directional phase runs; amber underline marks an extreme calibration-distance tail`}>
                {directionalRuns.map((run) => (
                  <span
                    key={run.key}
                    className="min-w-[3px] border-r border-stealth-950/80 last:border-r-0"
                    style={{ flexGrow: run.duration, backgroundColor: PHASE_STYLES[run.phase].color, borderBottom: run.inExtremeCalibrationTail ? "3px solid #fbbf24" : undefined }}
                    title={`${PHASE_STYLES[run.phase].label}; ${run.duration} bars; ${formatObservationDate(run.start, timeframe)} to ${formatObservationDate(run.end, timeframe)}${run.inExtremeCalibrationTail ? "; extreme calibration-distance tail" : ""}`}
                  />
                ))}
              </div>
            </div>
            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-stealth-400"><span>Learned Form identity</span><span>{lexicon.archetypes.length} supported · {learnedTransitions} transitions{learnedFormRuns.some((run) => run.stateId === null) ? " · gray before evaluation" : ""}</span></div>
              <div className="flex h-3 min-w-0 overflow-hidden rounded-sm bg-stealth-900" role="img" aria-label={`Learned Form identity over the evaluation window; ${lexicon.archetypes.length} supported Forms and ${learnedTransitions} transitions`}>
                {learnedFormRuns.map((run) => (
                  <span
                    key={run.key}
                    className="min-w-[3px] border-r border-stealth-950/80 last:border-r-0"
                    style={{ flexGrow: run.duration, backgroundColor: run.stateId ? marketStateColor(run.stateId) : "#334155" }}
                    title={`${run.stateId ? `Form ${stateNumberById.get(run.stateId) ?? 1}` : "Before learned evaluation"}; ${run.duration} bars; ${formatObservationDate(run.start, timeframe)} to ${formatObservationDate(run.end, timeframe)}`}
                  />
                ))}
              </div>
            </div>
            <label className="flex items-center gap-3 text-xs text-stealth-400">
              <span className="shrink-0">Inspect bar</span>
              <input
                type="range"
                min={0}
                max={Math.max(0, visible.length - 1)}
                value={selectedIndex}
                onChange={(event) => commitSelectedDate(visible[Number(event.target.value)]?.date ?? latestDate)}
                aria-valuetext={`${formatObservationDate(selected.date, timeframe)}, ${PHASE_STYLES[selected.directionalPhase].label}`}
                className="min-w-0 flex-1 accent-sky-300"
              />
              <span className="shrink-0 font-mono text-stealth-500">{selectedIndex + 1}/{visible.length}</span>
            </label>
          </div>
        </section>

        <section className="p-3 sm:p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-stealth-400">Choose one diagnostic lens; price and the inspected bar stay synchronized.</p>
            <div className="grid w-full grid-cols-3 rounded-xl border border-stealth-700 bg-stealth-950/45 p-1 sm:w-auto sm:grid-cols-5" role="group" aria-label="Timeline diagnostic lens">
              {TIMELINE_LENSES.map((lens) => (
                <button
                  key={lens.id}
                  type="button"
                  aria-pressed={activeLens === lens.id}
                  onClick={() => chooseTimelineLens(lens.id)}
                  className={`min-h-11 rounded-lg px-3 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 sm:min-h-11 ${activeLens === lens.id ? "bg-sky-400/15 text-sky-100 ring-1 ring-sky-400/25" : "text-stealth-400 hover:text-white"}`}
                >
                  {lens.label}
                </button>
              ))}
            </div>
          </div>

          <div className="min-w-0" aria-label={`${TIMELINE_LENSES.find((lens) => lens.id === activeLens)?.label ?? "Diagnostic"} timeline lens`}>
            {activeLens === "direction" ? (
              <>
                <TimelineTrackHeader title="Direction" scale="Pressure and pressure change · −100 to +100 bounded signed scales">
                  <span><span className="mr-1.5 inline-block h-0.5 w-5 bg-sky-300 align-middle" />Pressure</span>
                  <span><span className="mr-1.5 inline-block w-5 border-t-2 border-dashed border-violet-300 align-middle" />Pressure change</span>
                </TimelineTrackHeader>
                <div className="h-[142px] min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart
                      accessibilityLayer
                      aria-label="Directional pressure and pressure-change history"
                      data={visible}
                      margin={{ top: 5, right: 8, left: 0, bottom: 4 }}
                      onMouseMove={inspect}
                      onClick={inspect}
                    >
                      <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 5" vertical={false} />
                      <XAxis dataKey="date" minTickGap={42} tick={{ fill: "var(--chart-axis-tick)", fontSize: 12 }} tickFormatter={(value: string) => formatDate(value, timeframe)} axisLine={{ stroke: "var(--chart-axis-line)" }} tickLine={false} />
                      <YAxis domain={[-100, 100]} ticks={[-100, 0, 100]} width={58} tick={{ fill: "var(--chart-axis-tick)", fontSize: 12 }} axisLine={false} tickLine={false} />
                      <ReferenceLine y={0} stroke="#64748b" />
                      <TimelineCursor selectedDate={selected.date} />
                      <Tooltip content={<EmptyTimelineTooltip />} cursor={false} />
                      <Line type="monotone" dataKey="pressure" stroke="#7dd3fc" strokeWidth={2.2} dot={false} connectNulls={false} isAnimationActive={false} />
                      <Line type="monotone" dataKey="pressureChange" stroke="#c4b5fd" strokeWidth={2} strokeDasharray="6 4" dot={false} connectNulls={false} isAnimationActive={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </>
            ) : null}

            {activeLens === "structure" ? (
              <>
                <TimelineTrackHeader title="Trend agreement, disorder, and propagation" scale="Bounded 0 to 100 model scores; composite flat-field reference is 42">
                  <span><span className="mr-1.5 inline-block h-0.5 w-5 bg-sky-300 align-middle" />Trend + agreement</span>
                  <span><span className="mr-1.5 inline-block w-5 border-t-2 border-dashed border-violet-300 align-middle" />Information</span>
                  <span><span className="mr-1.5 inline-block w-5 border-t-2 border-dotted border-amber-300 align-middle" />Propagation</span>
                </TimelineTrackHeader>
                <div className="h-[142px] min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart
                      accessibilityLayer
                      aria-label="Trend agreement, disorder, and cross-horizon propagation history"
                      data={visible}
                      margin={{ top: 5, right: 8, left: 0, bottom: 4 }}
                      onMouseMove={inspect}
                      onClick={inspect}
                    >
                      <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 5" vertical={false} />
                      <XAxis dataKey="date" minTickGap={42} tick={{ fill: "var(--chart-axis-tick)", fontSize: 12 }} tickFormatter={(value: string) => formatDate(value, timeframe)} axisLine={{ stroke: "var(--chart-axis-line)" }} tickLine={false} />
                      <YAxis domain={[0, 100]} ticks={[0, 50, 100]} width={58} tick={{ fill: "var(--chart-axis-tick)", fontSize: 12 }} axisLine={false} tickLine={false} />
                      <ReferenceLine y={50} stroke="#475569" strokeDasharray="3 4" />
                      <ReferenceLine y={42} stroke="#7dd3fc" strokeOpacity={0.38} strokeDasharray="2 5" />
                      <TimelineCursor selectedDate={selected.date} />
                      <Tooltip content={<EmptyTimelineTooltip />} cursor={false} />
                      <Line type="monotone" dataKey="organization" stroke="#7dd3fc" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
                      <Line type="monotone" dataKey="disorder" stroke="#c4b5fd" strokeWidth={2} strokeDasharray="6 4" dot={false} connectNulls={false} isAnimationActive={false} />
                      <Line type="monotone" dataKey="propagation" stroke="#fcd34d" strokeWidth={2} strokeDasharray="2 4" dot={false} connectNulls={false} isAnimationActive={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </>
            ) : null}

            {activeLens === "carriers" ? (
              <>
                <TimelineTrackHeader title="Market carriers" scale="Shared focused ×-baseline scale; missing volume evidence remains blank">
                  <span><span className="mr-1.5 inline-block h-0.5 w-5 bg-sky-300 align-middle" />Volatility</span>
                  <span><span className="mr-1.5 inline-block w-5 border-t-2 border-dashed border-violet-300 align-middle" />Participation</span>
                  <span><span className="mr-1.5 inline-block w-5 border-t-2 border-dotted border-amber-300 align-middle" />Liquidity</span>
                </TimelineTrackHeader>
                <div className="h-[142px] min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart
                      accessibilityLayer
                      aria-label="Market carrier ratios relative to their trailing baselines"
                      data={visible}
                      margin={{ top: 5, right: 8, left: 0, bottom: 4 }}
                      onMouseMove={inspect}
                      onClick={inspect}
                    >
                      <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 5" vertical={false} />
                      <XAxis dataKey="date" minTickGap={42} tick={{ fill: "var(--chart-axis-tick)", fontSize: 12 }} tickFormatter={(value: string) => formatDate(value, timeframe)} axisLine={{ stroke: "var(--chart-axis-line)" }} tickLine={false} />
                      <YAxis domain={carrierDomain} width={58} tickCount={3} tick={{ fill: "var(--chart-axis-tick)", fontSize: 12 }} tickFormatter={(value: number) => Number(value).toFixed(carrierDomain[1] - carrierDomain[0] < 0.5 ? 2 : 1)} axisLine={false} tickLine={false} />
                      <ReferenceLine y={1} stroke="#64748b" strokeDasharray="3 4" />
                      <TimelineCursor selectedDate={selected.date} />
                      <Tooltip content={<EmptyTimelineTooltip />} cursor={false} />
                      <Line type="monotone" dataKey="volatilityRatio" stroke="#7dd3fc" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
                      <Line type="monotone" dataKey="participationRatio" stroke="#c4b5fd" strokeWidth={2} strokeDasharray="6 4" dot={false} connectNulls={false} isAnimationActive={false} />
                      <Line type="monotone" dataKey="liquidityRatio" stroke="#fcd34d" strokeWidth={2} strokeDasharray="2 4" dot={false} connectNulls={false} isAnimationActive={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </>
            ) : null}

            {activeLens === "range" ? (
              <>
                <TimelineTrackHeader title="Calibration-distance evidence" scale={`Same-Form upper-tail rank · lower means farther · extreme below ${cutoff.toFixed(2)}`}>
                  <span><span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-sm bg-amber-300/30 ring-1 ring-amber-300/60" />Extreme-distance zone</span>
                </TimelineTrackHeader>
                <div className="h-[142px] min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart
                      accessibilityLayer
                      aria-label="Same-Form calibration-distance tail-rank history"
                      data={visible}
                      margin={{ top: 5, right: 8, left: 0, bottom: 4 }}
                      onMouseMove={inspect}
                      onClick={inspect}
                    >
                      <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 5" vertical={false} />
                      <XAxis dataKey="date" minTickGap={42} tick={{ fill: "var(--chart-axis-tick)", fontSize: 12 }} tickFormatter={(value: string) => formatDate(value, timeframe)} axisLine={{ stroke: "var(--chart-axis-line)" }} tickLine={false} />
                      <YAxis domain={[0, 1]} ticks={[0, 0.5, 1]} width={58} tick={{ fill: "var(--chart-axis-tick)", fontSize: 12 }} tickFormatter={(value: number) => Number(value).toFixed(1)} axisLine={false} tickLine={false} />
                      <ReferenceArea y1={0} y2={cutoff} fill="#fbbf24" fillOpacity={0.13} strokeOpacity={0} />
                      <ReferenceLine y={cutoff} stroke="#fbbf24" strokeDasharray="4 4" />
                      <TimelineCursor selectedDate={selected.date} />
                      <Tooltip content={<EmptyTimelineTooltip />} cursor={false} />
                      <Area type="monotone" dataKey="calibrationDistanceTailRank" stroke="#fcd34d" strokeWidth={2} fill="#fbbf24" fillOpacity={0.08} dot={false} connectNulls={false} isAnimationActive={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </>
            ) : null}

            {activeLens === "context" ? <ContextEvidenceLens research={research} selected={selected} /> : null}
          </div>
        </section>
      </div>
      <p className="sr-only">At {formatObservationDate(selected.date, timeframe)}, the close was ${selected.close.toFixed(2)}. {PHASE_STYLES[selected.directionalPhase].label}. The trend-and-agreement composite was {Math.round(selected.organization ?? 0)}, information and ordinal disorder {Math.round(selected.disorder ?? 0)}, and propagation {Math.round(selected.propagation ?? 0)} on zero-to-one-hundred scales. {rangeLabel}.</p>
    </article>
  );
}

function CurrentStateView({
  research,
  price,
  symbol,
  timeframe,
  barSize,
  timelineWindow,
  onTimelineWindowChange,
  timelineLens,
  onTimelineLensChange,
}: MarketWeatherResearchLabProps) {
  const lexicon = research.lexicon!;
  const current = lexicon.current;
  const archetype = lexicon.archetypes.find((item) => item.id === current.state_id) ?? lexicon.archetypes[0];
  const latestDerivative = research.derivative_series[research.derivative_series.length - 1];
  const latestStrata = research.strata.latest;
  const latestCarriers = research.carriers?.latest;
  const scalingReference = research.scaling_reference;
  const scalingExponent = scalingReference?.latest_exponent;
  const scalingTolerance = Math.abs(
    scalingReference?.exact_arithmetic_contract?.floating_point_tolerance ?? 1e-10,
  );
  const scalingContractViolation = typeof scalingExponent === "number"
    && scalingExponent < -scalingTolerance;
  const scalingQualityViolation = scalingContractViolation
    || scalingReference?.reason === "negative_exponent_violates_exact_arithmetic_contract";
  const currentValues: Record<string, number> = {
    ...archetype.centroid,
    pressure: latestDerivative?.pressure ?? archetype.centroid.pressure ?? 0,
    velocity: latestDerivative?.velocity ?? archetype.centroid.velocity ?? 0,
    acceleration: latestDerivative?.acceleration ?? archetype.centroid.acceleration ?? 0,
    jerk: latestDerivative?.jerk ?? archetype.centroid.jerk ?? 0,
    snap: latestDerivative?.snap ?? archetype.centroid.snap ?? 0,
    structure: latestStrata.structure,
    kinematics: latestStrata.kinematics,
    geometry: latestStrata.geometry,
    information: latestStrata.information,
    propagation: latestStrata.propagation,
    cascade_bias: latestStrata.cascade_bias,
    scaling_exponent: latestStrata.scaling_exponent,
    volatility_carrier: latestCarriers?.realized_volatility ?? archetype.centroid.volatility_carrier ?? 0,
    participation_carrier: latestCarriers?.participation ?? archetype.centroid.participation_carrier ?? 0,
    liquidity_stress_carrier: latestCarriers?.liquidity_stress ?? archetype.centroid.liquidity_stress_carrier ?? 0,
  };
  const profile = buildGroundedStateProfile(
    currentValues,
    lexicon.features,
    scalingQualityViolation ? ["scaling_exponent"] : [],
  );
  const canonicalTailFlag = current.in_extreme_calibration_distance_tail ?? current.outside_learned_range;
  const canonicalTailRank = current.calibration_distance_tail_rank ?? current.distance_tail_score;
  const canonicalTailSupport = current.calibration_distance_support ?? current.distance_tail_support;
  const currentDate = price[price.length - 1]?.date ?? lexicon.evaluation_sequence[lexicon.evaluation_sequence.length - 1]?.date;
  const outcome = archetype.evaluation_outcome;
  const distanceTailCutoff = lexicon.distance_metric.outside_range_cutoff;
  const minimumTailSupport = lexicon.distance_metric.minimum_distance_tail_support ?? 20;
  const analog = resolveAnalogPresentation({
    status: current.analog_status,
    legacyTailFlag: canonicalTailFlag,
    support: canonicalTailSupport,
    minimumSupport: minimumTailSupport,
  });
  const structureComponents = research.structure_components?.latest;
  const scalingDisplayValid = scalingReference?.valid === true
    && typeof scalingExponent === "number"
    && !scalingContractViolation;
  const displayedScalingExponent = scalingDisplayValid && typeof scalingExponent === "number"
    ? Math.max(0, scalingExponent)
    : null;

  return (
    <div className="space-y-3">
      <section className="rounded-2xl border border-stealth-700 bg-stealth-950/30 p-3 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-3xl">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-sky-300">{symbol} · {barSize} · {currentDate ? formatObservationDate(currentDate, timeframe) : "Latest bar"}</p>
            <h3 className={`mt-1.5 text-xl font-semibold tracking-tight sm:text-2xl ${analog.withhold ? "text-amber-200" : "text-white"}`}>
              {analog.headline ?? profile.headline}
            </h3>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-stealth-300">
              {analog.withhold
                ? `The current measurements read ${profile.headline.toLowerCase()}. ${analog.summary}`
                : profile.summary}
            </p>
          </div>
          <div className="min-w-[250px] rounded-xl border border-stealth-600 bg-stealth-950/45 px-4 py-3 text-sm text-stealth-300">
            <span className="text-xs uppercase tracking-wider text-stealth-400">Calibration-distance check</span>
            <span className={`mt-1 block text-base font-semibold ${analog.withhold ? "text-amber-200" : "text-white"}`}>{analog.calibrationLabel}</span>
            <span className="mt-1 block font-mono text-xs text-stealth-400">distance-tail rank {canonicalTailRank?.toFixed(3) ?? "—"}{distanceTailCutoff !== undefined ? ` · cutoff ${distanceTailCutoff.toFixed(2)}` : ""} · n={canonicalTailSupport}</span>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 border-t border-white/10 pt-2.5 text-xs text-stealth-400">
          <span>Current Form run <strong className="font-medium text-stealth-200">{current.age_bars} bars{current.age_truncated ? "+" : ""}</strong></span>
          <span>Typical learned run <strong className="font-medium text-stealth-200">{archetype.typical_duration_bars} bars</strong></span>
          <span>Window frequency <strong className="font-medium text-stealth-200">{formatRate(archetype.window_frequency)}</strong></span>
          <span>Evidence <strong className="font-medium text-stealth-200">{archetype.fit_count} fit · {archetype.calibration_count} range-check · {archetype.evaluation_count} holdout</strong></span>
          <span>Same-Form support minimum <strong className="font-medium text-stealth-200">{minimumTailSupport}</strong></span>
        </div>
        {structureComponents || scalingReference ? (
          <div className="mt-3 grid overflow-hidden rounded-xl border border-white/10 bg-stealth-950/35 sm:grid-cols-2 lg:grid-cols-4">
            <div className="p-3">
              <span className="block text-xs uppercase tracking-wider text-stealth-500">Directional activity</span>
              <strong className="mt-1 block font-mono text-base text-sky-200">{structureComponents ? Math.round(structureComponents.activity * 100) : "—"}</strong>
              <span className="text-xs text-stealth-400">Pressure magnitude, 0–100</span>
            </div>
            <div className="border-t border-white/10 p-3 sm:border-l sm:border-t-0">
              <span className="block text-xs uppercase tracking-wider text-stealth-500">Horizon agreement</span>
              <strong className="mt-1 block font-mono text-base text-violet-200">{structureComponents ? Math.round(structureComponents.horizon_agreement * 100) : "—"}</strong>
              <span className="text-xs text-stealth-400">Effective range (7/27, 1]; contributes &gt;49/450 to Structure</span>
            </div>
            <div className="border-t border-white/10 p-3 lg:border-l lg:border-t-0">
              <span className="block text-xs uppercase tracking-wider text-stealth-500">Trend + agreement</span>
              <strong className="mt-1 block font-mono text-base text-white">{structureComponents ? Math.round(structureComponents.trend_agreement_composite * 100) : Math.round(latestStrata.structure * 100)}</strong>
              <span className="text-xs text-stealth-400">Flat coherent formula reference: 42</span>
            </div>
            <div className="border-t border-white/10 p-3 sm:border-l lg:border-t-0">
              <span className="block text-xs uppercase tracking-wider text-stealth-500">Volatility scaling</span>
              <strong className={`mt-1 block font-mono text-base ${scalingQualityViolation ? "text-rose-200" : "text-amber-200"}`}>{displayedScalingExponent !== null ? displayedScalingExponent.toFixed(2) : scalingQualityViolation ? "Quality flag · withheld" : "Unavailable"}</strong>
              <span className="text-xs text-stealth-400">{displayedScalingExponent !== null && typeof scalingReference?.latest_excess === "number" ? `${scalingReference.latest_excess >= 0 ? "+" : ""}${scalingReference.latest_excess.toFixed(2)} vs 0.50 reference` : scalingQualityViolation ? "Negative violates the nonnegative exact-arithmetic contract; not a market signal" : "Degenerate or unsupported path"}</span>
            </div>
          </div>
        ) : null}
        {!lexicon.training_split.warmup_complete ? <p className="mt-4 rounded-xl border border-amber-400/20 bg-amber-400/10 px-3 py-2 text-xs leading-5 text-amber-100">This history does not cover the requested initialization target. The learned state remains available, but its retained-history sensitivity is higher; target coverage is not a convergence guarantee.</p> : null}
      </section>

      <MarketStateTimeline
        price={price}
        research={research}
        timeframe={timeframe}
        timelineWindow={timelineWindow}
        onTimelineWindowChange={onTimelineWindowChange}
        timelineLens={timelineLens}
        onTimelineLensChange={onTimelineLensChange}
      />

      <section className="rounded-2xl border border-stealth-700 bg-stealth-950/30 p-3 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-white">{analog.holdoutTitle}</h3>
            <p className="mt-1 text-xs leading-5 text-stealth-400">{analog.withhold ? "Similarity is gated by independent same-Form calibration evidence." : "Every evaluation bar assigned to the nearest state; forward windows overlap and are serially dependent."}</p>
          </div>
          <span className={`rounded-full border px-3 py-1 text-xs ${analog.withhold || outcome.sample_size < 20 ? "border-amber-400/30 bg-amber-400/10 text-amber-200" : "border-sky-400/30 bg-sky-400/10 text-sky-200"}`}>
            {analog.status === "insufficient_calibration_support" ? `${canonicalTailSupport}/${minimumTailSupport} calibration support` : analog.status === "withheld_extreme_calibration_tail" ? "Extreme distance tail" : sampleLabel(outcome.sample_size)}
          </span>
        </div>
        <div className="mt-3 overflow-hidden rounded-xl border border-white/10" aria-disabled={analog.withhold || undefined}>
          {analog.withhold ? (
            <div className="flex items-start gap-2 border border-amber-400/15 bg-amber-400/[0.06] p-3 text-xs leading-5 text-amber-100">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{analog.holdoutMessage}</span>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 xl:grid-cols-4 xl:divide-x xl:divide-white/10">
              <div className="p-3"><span className="text-xs text-stealth-400">Forward window</span><strong className="ml-2 font-mono text-sm text-white sm:ml-0 sm:mt-1 sm:block">{outcome.forward_bars} bars</strong></div>
              <div className="border-t border-white/10 p-3 sm:border-t-0"><span className="text-xs text-stealth-400">Median return</span><strong className="ml-2 font-mono text-sm text-white sm:ml-0 sm:mt-1 sm:block">{formatReturn(outcome.median_return)}</strong></div>
              <div className="border-t border-white/10 p-3 xl:border-t-0"><span className="text-xs text-stealth-400">Positive observations</span><strong className="ml-2 font-mono text-sm text-white sm:ml-0 sm:mt-1 sm:block">{formatRate(outcome.positive_rate)}</strong></div>
              <div className="border-t border-white/10 p-3 xl:border-t-0"><span className="text-xs text-stealth-400">Holdout sample</span><strong className="ml-2 font-mono text-sm text-white sm:ml-0 sm:mt-1 sm:block">n={outcome.sample_size}</strong></div>
            </div>
          )}
        </div>
        <p className="mt-3 flex items-start gap-2 text-xs leading-5 text-stealth-400"><Info className="mt-0.5 h-4 w-4 shrink-0" />{analog.withhold ? "No forward-outcome values are being transmitted for this current bar." : "Descriptive historical context only, not a forecast or trading signal."}</p>
      </section>
    </div>
  );
}

function TransitionEvidence({
  archetype,
  research,
}: {
  archetype: MarketWeatherLexiconArchetype;
  research: MarketWeatherResearch;
}) {
  const lexicon = research.lexicon!;
  const fromIndex = lexicon.grammar.state_ids.indexOf(archetype.id);
  const counts = lexicon.grammar.counts[fromIndex] ?? [];
  const support = counts.reduce((total, count) => total + count, 0);
  const destinations = counts
    .map((count, index) => ({ count, stateId: lexicon.grammar.state_ids[index] }))
    .filter((item) => item.count > 0)
    .sort((left, right) => right.count - left.count);

  return (
    <details className="rounded-xl border border-stealth-700 bg-stealth-950/30 p-4">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium text-stealth-200">
        <span>Observed state exits ({support})</span>
        <ChevronDown className="h-4 w-4 text-stealth-400" />
      </summary>
      <div className="mt-4 space-y-3">
        {support < lexicon.grammar.minimum_transition_support ? (
          <p className="rounded-lg border border-amber-400/20 bg-amber-400/10 p-3 text-xs leading-5 text-amber-100">
            Insufficient observed exits for a stable transition estimate. At least {lexicon.grammar.minimum_transition_support} are required.
          </p>
        ) : null}
        {destinations.length ? destinations.map((destination) => {
          const destinationArchetype = lexicon.archetypes.find((item) => item.id === destination.stateId);
          const destinationProfile = destinationArchetype
            ? buildGroundedStateProfile(destinationArchetype.centroid, lexicon.features)
            : null;
          return (
            <div key={destination.stateId} className="flex items-start justify-between gap-3 rounded-lg border border-white/10 px-3 py-2.5 text-xs">
              <span className="text-stealth-300">{destinationProfile?.headline ?? "Another learned state"}</span>
              <span className="shrink-0 font-mono text-stealth-300">
                {destination.count} of {support}{support >= lexicon.grammar.minimum_transition_support ? ` · ${Math.round(destination.count / support * 100)}%` : ""}
              </span>
            </div>
          );
        }) : <p className="text-xs text-stealth-400">No run-collapsed exits were observed in calibration.</p>}
        <p className="text-xs leading-5 text-stealth-400">Raw calibration counts only. Self-persistence is excluded, and these are not forecast probabilities.</p>
      </div>
    </details>
  );
}

function LearnedStateCard({
  archetype,
  index,
  selected,
  research,
  onSelect,
}: {
  archetype: MarketWeatherLexiconArchetype;
  index: number;
  selected: boolean;
  research: MarketWeatherResearch;
  onSelect: () => void;
}) {
  const profile = buildGroundedStateProfile(archetype.centroid, research.lexicon?.features ?? []);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`w-full rounded-xl border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 ${selected ? "border-sky-300/55 bg-sky-950/25" : "border-stealth-700 bg-stealth-950/25 hover:border-stealth-500"}`}
    >
      <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-stealth-400">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-white/15 font-mono text-xs text-white" style={{ backgroundColor: `${marketStateColor(archetype.id)}24` }}>F{index + 1}</span>
        Learned state {index + 1}
      </span>
      <strong className="mt-2 block text-sm leading-5 text-white">{profile.headline}</strong>
      <span className="mt-1 block text-xs leading-5 text-stealth-400">{profile.characteristic}</span>
      <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 border-t border-white/10 pt-2 text-xs text-stealth-300">
        <span>{formatRate(archetype.window_frequency)} of window</span>
        <span>Typical run {archetype.typical_duration_bars} bars</span>
        <span>Holdout n={archetype.evaluation_outcome.sample_size}</span>
      </span>
    </button>
  );
}

type RelationshipScopeId = "direction" | "organization" | "propagation";

interface RelationshipScopePoint {
  date: string;
  x: number;
  y: number;
  z: number;
}

interface RelationshipScopeSpec {
  id: RelationshipScopeId;
  title: string;
  description: string;
  xLabel: string;
  yLabel: string;
  zLabel: string;
  xKey: string;
  yKey: string;
  zKey: string;
  xDomain: "signed-auto" | [number, number];
  yDomain: "signed-auto" | [number, number];
  guideX: number;
  guideY: number;
  cornerLabels: [string, string, string, string];
  point: (derivative: MarketWeatherDerivativePoint, strata: MarketWeatherResearch["strata"]["series"][number]) => RelationshipScopePoint;
}

const RELATIONSHIP_SCOPES: RelationshipScopeSpec[] = [
  {
    id: "direction",
    title: "Directional phase",
    description: "Pressure × its first change",
    xLabel: "Directional pressure",
    yLabel: "Pressure change",
    zLabel: "Trend + agreement",
    xKey: "pressure",
    yKey: "velocity",
    zKey: "structure",
    xDomain: "signed-auto",
    yDomain: "signed-auto",
    guideX: 0,
    guideY: 0,
    cornerLabels: ["negative · fading", "positive · strengthening", "negative · strengthening", "positive · fading"],
    point: (derivative, strata) => ({ date: derivative.date, x: derivative.pressure, y: derivative.velocity, z: strata.structure }),
  },
  {
    id: "organization",
    title: "Trend agreement / disorder",
    description: "Trend-agreement composite × ordinal disorder",
    xLabel: "Trend + agreement",
    yLabel: "Information disorder",
    zLabel: "Reorganization",
    xKey: "structure",
    yKey: "information",
    zKey: "kinematics",
    xDomain: [0, 1],
    yDomain: [0, 1],
    guideX: 0.5,
    guideY: 0.5,
    cornerLabels: ["low composite · disordered", "high composite · disordered", "low composite · ordered", "high composite · ordered"],
    point: (derivative, strata) => ({ date: derivative.date, x: strata.structure, y: strata.information, z: strata.kinematics }),
  },
  {
    id: "propagation",
    title: "Scale propagation",
    description: "Propagation × cascade direction",
    xLabel: "Cross-horizon propagation",
    yLabel: "Cascade bias",
    zLabel: "Boundary activity",
    xKey: "propagation",
    yKey: "cascade_bias",
    zKey: "geometry",
    xDomain: [0, 1],
    yDomain: [-1, 1],
    guideX: 0.5,
    guideY: 0,
    cornerLabels: ["local · slower", "broad · slower", "local · faster", "broad · faster"],
    point: (derivative, strata) => ({ date: derivative.date, x: strata.propagation, y: strata.cascade_bias, z: strata.geometry }),
  },
];

function fitRelativeTraceStyle(
  value: number,
  feature?: { calibration_median: number; calibration_robust_scale: number },
) {
  if (!feature || !Number.isFinite(value)) return { color: "148, 163, 184", width: 1.4, label: "typical" };
  const deviation = (value - feature.calibration_median) / Math.max(Math.abs(feature.calibration_robust_scale), 1e-6);
  if (deviation < -1) return { color: "148, 163, 184", width: 1.25, label: "low" };
  if (deviation > 1) return { color: "251, 191, 36", width: 2.7, label: "elevated" };
  return { color: "56, 189, 248", width: 2, label: "typical" };
}

function RelationshipScopeCanvas({
  research,
  spec,
  selectedId,
  onSelect,
}: {
  research: MarketWeatherResearch;
  spec: RelationshipScopeSpec;
  selectedId: string;
  onSelect: (stateId: string) => void;
}) {
  const { theme } = useSiteTheme();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 205 });
  const lexicon = research.lexicon!;
  const series = useMemo(() => {
    const strataByDate = new Map(research.strata.series.map((point) => [point.date, point]));
    return research.derivative_series
      .map((derivative) => {
        const strata = strataByDate.get(derivative.date);
        return strata ? spec.point(derivative, strata) : null;
      })
      .filter((point): point is RelationshipScopePoint => Boolean(point && [point.x, point.y, point.z].every(Number.isFinite)))
      .slice(-420);
  }, [research.derivative_series, research.strata.series, spec]);
  const smoothed = useMemo(() => {
    const alpha = 0.5;
    return series.reduce<RelationshipScopePoint[]>((points, point) => {
      const previous = points[points.length - 1];
      points.push(previous ? {
        date: point.date,
        x: alpha * point.x + (1 - alpha) * previous.x,
        y: alpha * point.y + (1 - alpha) * previous.y,
        z: alpha * point.z + (1 - alpha) * previous.z,
      } : point);
      return points;
    }, []);
  }, [series]);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const update = () => setSize({ width: wrapper.clientWidth, height: wrapper.clientWidth < 350 ? 190 : 205 });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, []);

  const domains = useMemo(() => {
    const centroidX = lexicon.archetypes.map((archetype) => Number(archetype.centroid[spec.xKey])).filter(Number.isFinite);
    const centroidY = lexicon.archetypes.map((archetype) => Number(archetype.centroid[spec.yKey])).filter(Number.isFinite);
    const signedDomain = (values: number[]) => {
      const extent = Math.max(0.05, ...values.map((value) => Math.abs(value))) * 1.08;
      return [-extent, extent] as [number, number];
    };
    return {
      x: spec.xDomain === "signed-auto" ? signedDomain([...series.map((point) => point.x), ...centroidX]) : spec.xDomain,
      y: spec.yDomain === "signed-auto" ? signedDomain([...series.map((point) => point.y), ...centroidY]) : spec.yDomain,
    };
  }, [lexicon.archetypes, series, spec]);

  const layout = useMemo(() => {
    const padding = { left: 29, right: 12, top: 20, bottom: 29 };
    const plotWidth = Math.max(1, size.width - padding.left - padding.right);
    const plotHeight = Math.max(1, size.height - padding.top - padding.bottom);
    const scale = (value: number, domain: [number, number], start: number, length: number, reverse = false) => {
      const fraction = Math.min(1, Math.max(0, (value - domain[0]) / Math.max(1e-9, domain[1] - domain[0])));
      return start + (reverse ? 1 - fraction : fraction) * length;
    };
    return {
      padding,
      plotWidth,
      plotHeight,
      x: (value: number) => scale(value, domains.x, padding.left, plotWidth),
      y: (value: number) => scale(value, domains.y, padding.top, plotHeight, true),
    };
  }, [domains, size]);

  const markers = useMemo(() => lexicon.archetypes.map((archetype, index) => {
    const anchorX = layout.x(Number(archetype.centroid[spec.xKey]) || 0);
    const anchorY = layout.y(Number(archetype.centroid[spec.yKey]) || 0);
    const angle = -Math.PI / 2 + index * Math.PI * 2 / Math.max(1, lexicon.archetypes.length);
    return {
      archetype,
      index,
      anchorX,
      anchorY,
      labelX: Math.min(size.width - 22, Math.max(22, anchorX + Math.cos(angle) * 19)),
      labelY: Math.min(size.height - 22, Math.max(22, anchorY + Math.sin(angle) * 19)),
    };
  }), [layout, lexicon.archetypes, size, spec.xKey, spec.yKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || size.width <= 0) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(size.width * ratio);
    canvas.height = Math.round(size.height * ratio);
    canvas.style.width = `${size.width}px`;
    canvas.style.height = `${size.height}px`;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = readThemeColor("--field-canvas", "rgb(10, 17, 29)");
    context.fillRect(0, 0, size.width, size.height);
    context.lineCap = "round";
    context.lineJoin = "round";

    context.strokeStyle = readThemeColor("--chart-grid", "rgba(148, 163, 184, .23)");
    context.lineWidth = 1;
    context.setLineDash([4, 5]);
    context.beginPath();
    context.moveTo(layout.x(spec.guideX), layout.padding.top);
    context.lineTo(layout.x(spec.guideX), size.height - layout.padding.bottom);
    context.moveTo(layout.padding.left, layout.y(spec.guideY));
    context.lineTo(size.width - layout.padding.right, layout.y(spec.guideY));
    context.stroke();
    context.setLineDash([]);

    context.font = "12px IBM Plex Sans, Segoe UI, sans-serif";
    context.fillStyle = readThemeColor("--chart-axis-tick", "rgba(148, 163, 184, .56)");
    context.textAlign = "left";
    context.fillText(spec.cornerLabels[0].toUpperCase(), layout.padding.left + 5, layout.padding.top + 11);
    context.fillText(spec.cornerLabels[2].toUpperCase(), layout.padding.left + 5, size.height - layout.padding.bottom - 6);
    context.textAlign = "right";
    context.fillText(spec.cornerLabels[1].toUpperCase(), size.width - layout.padding.right - 5, layout.padding.top + 11);
    context.fillText(spec.cornerLabels[3].toUpperCase(), size.width - layout.padding.right - 5, size.height - layout.padding.bottom - 6);

    context.save();
    context.beginPath();
    context.rect(layout.padding.left, layout.padding.top, layout.plotWidth, layout.plotHeight);
    context.clip();

    if (series.length > 1) {
      context.strokeStyle = readThemeColor("--chart-grid", "rgba(148, 163, 184, .13)");
      context.lineWidth = 0.8;
      context.setLineDash([2, 3]);
      context.beginPath();
      series.forEach((point, index) => {
        const x = layout.x(point.x);
        const y = layout.y(point.y);
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.stroke();
      context.setLineDash([]);
    }

    const zFeature = lexicon.features.find((feature) => feature.id === spec.zKey);
    smoothed.forEach((point, index) => {
      if (index === 0) return;
      const previous = smoothed[index - 1];
      const startX = layout.x(previous.x);
      const startY = layout.y(previous.y);
      const endX = layout.x(point.x);
      const endY = layout.y(point.y);
      const style = fitRelativeTraceStyle(point.z, zFeature);
      const age = index / Math.max(1, smoothed.length - 1);
      context.strokeStyle = `rgba(${style.color}, ${0.22 + age * 0.76})`;
      context.lineWidth = style.width * (0.78 + age * 0.28);
      context.beginPath();
      context.moveTo(startX, startY);
      context.lineTo(endX, endY);
      context.stroke();
    });

    const rawCurrent = series[series.length - 1];
    const smoothCurrent = smoothed[smoothed.length - 1];
    if (rawCurrent && smoothCurrent) {
      context.strokeStyle = "rgba(226,232,240,.32)";
      context.lineWidth = 1;
      context.setLineDash([2, 3]);
      context.beginPath();
      context.moveTo(layout.x(smoothCurrent.x), layout.y(smoothCurrent.y));
      context.lineTo(layout.x(rawCurrent.x), layout.y(rawCurrent.y));
      context.stroke();
      context.setLineDash([]);
    }

    context.restore();

    markers.forEach((marker) => {
      const selected = marker.archetype.id === selectedId;
      context.strokeStyle = selected ? "rgba(248,250,252,.9)" : "rgba(203,213,225,.32)";
      context.lineWidth = selected ? 1.7 : 1;
      context.beginPath();
      context.moveTo(marker.anchorX, marker.anchorY);
      context.lineTo(marker.labelX, marker.labelY);
      context.stroke();
      context.fillStyle = marketStateColor(marker.archetype.id);
      context.beginPath();
      context.arc(marker.anchorX, marker.anchorY, selected ? 4.5 : 3, 0, Math.PI * 2);
      context.fill();
      if (selected) {
        context.strokeStyle = "rgba(248,250,252,.9)";
        context.beginPath();
        context.arc(marker.anchorX, marker.anchorY, 7, 0, Math.PI * 2);
        context.stroke();
      }
    });

    if (rawCurrent) {
      const currentX = layout.x(rawCurrent.x);
      const currentY = layout.y(rawCurrent.y);
      context.fillStyle = "#f8fafc";
      context.shadowColor = "#7dd3fc";
      context.shadowBlur = 8;
      context.beginPath();
      context.moveTo(currentX, currentY - 4.5);
      context.lineTo(currentX + 4.5, currentY);
      context.lineTo(currentX, currentY + 4.5);
      context.lineTo(currentX - 4.5, currentY);
      context.closePath();
      context.fill();
      context.shadowBlur = 0;
    }

    context.fillStyle = readThemeColor("--chart-axis-tick", "rgba(148, 163, 184, .82)");
    context.font = "12px IBM Plex Sans, Segoe UI, sans-serif";
    context.textAlign = "center";
    context.fillText(`${spec.xLabel} →`, layout.padding.left + layout.plotWidth / 2, size.height - 8);
    context.save();
    context.translate(10, layout.padding.top + layout.plotHeight / 2);
    context.rotate(-Math.PI / 2);
    context.fillText(`${spec.yLabel} →`, 0, 0);
    context.restore();
  }, [layout, lexicon.features, markers, series, selectedId, size, smoothed, spec, theme]);

  const current = series[series.length - 1];
  const currentStyle = fitRelativeTraceStyle(current?.z ?? 0, lexicon.features.find((feature) => feature.id === spec.zKey));
  return (
    <article className="min-w-[min(84vw,340px)] snap-start overflow-hidden rounded-xl border border-stealth-700 bg-stealth-950/45 md:min-w-0">
      <header className="flex min-h-[74px] items-start justify-between gap-3 border-b border-stealth-700 px-3 py-2.5">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-white">{spec.title}</h4>
          <p className="mt-0.5 text-xs text-stealth-400">{spec.description}</p>
        </div>
        <span className="shrink-0 rounded-full border border-white/10 px-2 py-1 text-xs text-stealth-300" title={`Trace color and width encode ${spec.zLabel.toLowerCase()} relative to the model-fit baseline.`}>{spec.zLabel}</span>
      </header>
      <div ref={wrapperRef} className="relative min-w-0 overflow-hidden bg-stealth-950/70">
        <canvas ref={canvasRef} className="block w-full" aria-label={`${spec.title}: ${spec.xLabel} by ${spec.yLabel}. Trace color and width encode ${spec.zLabel} relative to fit. Numbered markers are learned Form centroids and the diamond is the exact current measurement.`} />
        {size.width > 0 ? markers.map((marker) => {
          const profile = buildGroundedStateProfile(marker.archetype.centroid, lexicon.features);
          const selected = marker.archetype.id === selectedId;
          return (
            <button
              key={marker.archetype.id}
              type="button"
              onClick={() => onSelect(marker.archetype.id)}
              aria-pressed={selected}
              aria-label={`Select learned Form ${marker.index + 1}: ${profile.headline}`}
              title={`F${marker.index + 1} · ${profile.headline}`}
              className="absolute grid h-11 w-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-200"
              style={{ left: marker.labelX, top: marker.labelY }}
            >
              <span className={`grid h-7 w-7 place-items-center rounded-full border font-mono text-xs font-semibold text-white shadow-lg ${selected ? "border-white bg-stealth-700" : "border-white/35 bg-stealth-900/90"}`}>F{marker.index + 1}</span>
            </button>
          );
        }) : null}
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-stealth-700 px-3 py-2 text-xs text-stealth-400">
        <span>Latest {spec.zLabel.toLowerCase()}</span>
        <span className={currentStyle.label === "elevated" ? "text-amber-200" : currentStyle.label === "typical" ? "text-sky-200" : "text-stealth-300"}>{currentStyle.label}</span>
      </div>
      <p className="sr-only">Current exact coordinates are {current ? `${current.x.toFixed(3)} on ${spec.xLabel} and ${current.y.toFixed(3)} on ${spec.yLabel}` : "not available"}.</p>
    </article>
  );
}

function DefinitionScopeDeck({
  research,
  selectedId,
  onSelect,
}: {
  research: MarketWeatherResearch;
  selectedId: string;
  onSelect: (stateId: string) => void;
}) {
  return (
    <div>
      <div className="grid auto-cols-[84vw] grid-flow-col gap-3 overflow-x-auto pb-2 [scrollbar-width:thin] snap-x snap-mandatory focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 sm:auto-cols-[360px] lg:auto-cols-auto lg:grid-flow-row lg:grid-cols-3 lg:overflow-visible lg:pb-0" role="region" aria-label="Three measured relationship scopes" tabIndex={0}>
        {RELATIONSHIP_SCOPES.map((spec) => (
          <RelationshipScopeCanvas key={spec.id} research={research} spec={spec} selectedId={selectedId} onSelect={onSelect} />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stealth-400">
        <span><span className="mr-1.5 inline-block w-5 border-t border-dashed border-stealth-400 align-middle" />Exact raw trace</span>
        <span><span className="mr-1.5 inline-block h-0.5 w-5 bg-sky-300 align-middle" />Causal display EWM · α 0.5 (span 3)</span>
        <span><span className="mr-1.5 inline-block h-0.5 w-5 bg-amber-300 align-middle" />Third measure elevated vs fit</span>
        <span><span className="mr-1.5 text-sky-100">◆</span>Exact current measurement</span>
      </div>
      <p className="mt-1 text-xs leading-5 text-stealth-400">Color and width encode each panel’s named third measure in low, typical, or elevated fit-relative bands. Direction auto-fits while the two bounded scopes use fixed axes. These are 2D projections—not correlations, detected cycles, causal flows, or forecasts.</p>
    </div>
  );
}

function MeasurementGlossary() {
  const fieldMetrics = MARKET_FIELD_METRICS.filter((metric) => metric.family === "field");
  const carrierMetrics = MARKET_FIELD_METRICS.filter((metric) => metric.family === "carrier");

  return (
    <details className="rounded-2xl border border-stealth-700 bg-stealth-950/30 p-4 sm:p-5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold text-white">
        <span className="inline-flex items-center gap-2"><BookOpen className="h-4 w-4 text-sky-300" />Measurement glossary</span>
        <span className="inline-flex items-center gap-2 text-xs font-normal text-stealth-400">{MARKET_FIELD_METRICS.length} definitions <ChevronDown className="h-4 w-4" /></span>
      </summary>
      <p className="mt-3 max-w-3xl text-xs leading-5 text-stealth-400">Every learned state is a cluster over these measurements. The labels below state the actual scale and construction; none is a probability or a trading recommendation.</p>
      {[
        { title: "Price-field measurements", metrics: fieldMetrics },
        { title: "OHLCV context", metrics: carrierMetrics },
      ].map((group) => (
        <section key={group.title} className="mt-5">
          <h4 className="text-xs font-semibold uppercase tracking-[0.14em] text-stealth-300">{group.title}</h4>
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            {group.metrics.map((metric) => (
              <article key={metric.id} className="rounded-xl border border-white/10 bg-white/[0.025] p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h5 className="text-sm font-medium text-white">{metric.label}</h5>
                  <span className="text-xs text-sky-200">{metric.scale}</span>
                </div>
                <p className="mt-2 text-xs leading-5 text-stealth-400">{metric.definition}</p>
              </article>
            ))}
          </div>
        </section>
      ))}
    </details>
  );
}

function DictionaryView({ research }: { research: MarketWeatherResearch }) {
  const lexicon = research.lexicon!;
  const [selectedId, setSelectedId] = useState(lexicon.current.state_id);

  useEffect(() => setSelectedId(lexicon.current.state_id), [lexicon.current.state_id]);

  const selected = lexicon.archetypes.find((archetype) => archetype.id === selectedId) ?? lexicon.archetypes[0];
  const selectedIndex = Math.max(0, lexicon.archetypes.findIndex((archetype) => archetype.id === selected.id));
  const profile = buildGroundedStateProfile(selected.centroid, lexicon.features);
  const outcome = selected.evaluation_outcome;

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-stealth-700 bg-stealth-950/30 p-3 sm:p-4">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <span className="page-kicker">State scope</span>
            <h3 className="mt-1 text-base font-semibold text-white">Where the learned definitions live</h3>
            <p className="mt-1 max-w-3xl text-xs leading-5 text-stealth-400">Three linked scopes project the same learned Forms through direction, trend agreement versus disorder, and cross-horizon propagation. Scroll the deck on smaller screens.</p>
          </div>
          <span className="rounded-full border border-stealth-600 px-3 py-1 text-xs text-stealth-300">F{selectedIndex + 1} selected</span>
        </div>
        <DefinitionScopeDeck research={research} selectedId={selected.id} onSelect={setSelectedId} />
      </section>

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(300px,.72fr)_minmax(0,1.28fr)]">
      <section className="min-w-0">
        <div className="mb-4">
          <h3 className="text-base font-semibold text-white">Learned states in this window</h3>
          <p className="mt-1 text-xs leading-5 text-stealth-400">Names come from the sign of directional pressure and whether its first change reinforces or opposes that sign. Profiles show measured differences from the earlier model-fit baseline.</p>
          {lexicon.archetypes.length === 1 ? <p className="mt-3 rounded-xl border border-sky-400/20 bg-sky-400/10 px-3 py-2 text-xs leading-5 text-sky-100">This window supports one state. Additional divisions did not meet the model’s minimum fit support and separation requirements.</p> : null}
        </div>
        <div className="space-y-2">
          {lexicon.archetypes.map((archetype, index) => (
            <LearnedStateCard
              key={archetype.id}
              archetype={archetype}
              index={index}
              selected={archetype.id === selected.id}
              research={research}
              onSelect={() => setSelectedId(archetype.id)}
            />
          ))}
        </div>
      </section>

      <section className="min-w-0 rounded-2xl border border-stealth-700 bg-stealth-950/30 p-4 sm:p-5 lg:sticky lg:top-4 lg:self-start">
        <span className="text-xs font-semibold uppercase tracking-[0.16em] text-sky-300">Learned state {selectedIndex + 1}</span>
        <h3 className="mt-2 text-2xl font-semibold tracking-tight text-white">{profile.headline}</h3>
        <p className="mt-3 text-sm leading-6 text-stealth-300">{profile.summary}</p>

        <div className="mt-5 rounded-xl border border-white/10 bg-white/[0.025] p-4">
          <h4 className="text-sm font-semibold text-white">Measured definition</h4>
          <p className="mt-1 text-xs leading-5 text-stealth-400">Deviation from the model-fit median in fit-spread units; these are measured comparisons, not hand-set category scores.</p>
          <div className="mt-4"><StateDeviationBars archetype={selected} research={research} /></div>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-white/10 p-3"><span className="text-xs text-stealth-400">Window frequency</span><strong className="mt-1 block text-lg text-white">{formatRate(selected.window_frequency)}</strong></div>
          <div className="rounded-xl border border-white/10 p-3"><span className="text-xs text-stealth-400">Typical run</span><strong className="mt-1 block text-lg text-white">{selected.typical_duration_bars} bars</strong></div>
          <div className="rounded-xl border border-white/10 p-3"><span className="text-xs text-stealth-400">Holdout sample</span><strong className="mt-1 block text-lg text-white">{outcome.sample_size}</strong></div>
        </div>

        <div className="mt-4 rounded-xl border border-white/10 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h4 className="text-sm font-semibold text-white">Holdout behavior</h4>
              <p className="mt-1 text-xs leading-5 text-stealth-400">What followed assigned evaluation bars over the next {outcome.forward_bars} bars.</p>
            </div>
            <span className={`rounded-full border px-3 py-1 text-xs ${outcome.sample_size < 20 ? "border-amber-400/30 bg-amber-400/10 text-amber-200" : "border-sky-400/30 bg-sky-400/10 text-sky-200"}`}>{sampleLabel(outcome.sample_size)}</span>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <div><span className="text-xs text-stealth-400">Median return</span><strong className="mt-1 block text-base text-white">{formatReturn(outcome.median_return)}</strong></div>
            <div><span className="text-xs text-stealth-400">Positive observations</span><strong className="mt-1 block text-base text-white">{formatRate(outcome.positive_rate)}</strong></div>
            <div><span className="text-xs text-stealth-400">Mean absolute move</span><strong className="mt-1 block text-base text-white">{formatReturn(outcome.mean_absolute_return)}</strong></div>
          </div>
          <p className="mt-3 text-xs leading-5 text-stealth-400">Overlapping, serially dependent observations; descriptive only and not corrected for state search.</p>
        </div>

        <div className="mt-4"><TransitionEvidence archetype={selected} research={research} /></div>
      </section>
      </div>
      <MeasurementGlossary />
    </div>
  );
}

function DerivativeHeatmap({ series, timeframe }: { series: MarketWeatherDerivativePoint[]; timeframe: MarketWeatherTimeframe }) {
  const { theme } = useSiteTheme();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const height = 232;

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const update = () => setWidth(wrapper.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0 || !series.length) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = readThemeColor("--field-canvas", "rgb(10,17,29)");
    context.fillRect(0, 0, width, height);
    const left = 98;
    const bottom = 28;
    const cellWidth = (width - left - 8) / series.length;
    const cellHeight = (height - bottom - 8) / DERIVATIVES.length;
    DERIVATIVES.forEach((derivative, row) => {
      series.forEach((point, column) => {
        const value = Math.max(-1, Math.min(1, point[derivative.key]));
        const alpha = 0.12 + Math.abs(value) * 0.88;
        context.fillStyle = value >= 0 ? `rgba(56,189,248,${alpha})` : `rgba(245,158,11,${alpha})`;
        context.fillRect(left + column * cellWidth, 7 + row * cellHeight, Math.max(1, cellWidth + 0.2), cellHeight + 0.2);
      });
      context.fillStyle = readThemeColor("--chart-axis-tick", "rgba(203,213,225,.88)");
      context.font = "12px IBM Plex Sans, sans-serif";
      context.textAlign = "right";
      context.fillText(derivative.label, left - 8, 7 + (row + 0.58) * cellHeight);
    });
    context.textAlign = "left";
    context.fillStyle = readThemeColor("--chart-axis-tick", "rgba(148,163,184,.9)");
    context.fillText(formatDate(series[0].date, timeframe), left, height - 8);
    context.textAlign = "right";
    context.fillText(formatDate(series[series.length - 1].date, timeframe), width - 8, height - 8);
  }, [series, theme, timeframe, width]);

  return (
    <div ref={wrapperRef} className="overflow-hidden rounded-xl border border-stealth-700">
      <canvas ref={canvasRef} className="block w-full" aria-label="Pressure and its first four causal changes over time; blue is positive and amber is negative." />
    </div>
  );
}

function translatedMotif(motif: MarketWeatherLexiconMotif, research: MarketWeatherResearch): string[] {
  const lexicon = research.lexicon!;
  return motif.states.map((stateId) => {
    const archetype = lexicon.archetypes.find((item) => item.id === stateId);
    return archetype ? buildGroundedStateProfile(archetype.centroid, lexicon.features).headline : "Unresolved state";
  });
}

function MethodsView({ research, symbol, timeframe, barSize }: Omit<MarketWeatherResearchLabProps, "price">) {
  const latest = research.strata.latest;
  const motifs = research.lexicon?.motifs.slice().sort((left, right) => right.count - left.count).slice(0, 6) ?? [];

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-stealth-700 bg-stealth-950/30 p-4 sm:p-5">
        <div className="mb-4 flex items-center gap-2"><Layers className="h-4 w-4 text-violet-300" /><h3 className="text-base font-semibold text-white">Causal derivative layers</h3></div>
        <p className="mb-4 max-w-3xl text-xs leading-5 text-stealth-400">Successive changes in the pressure field. This visualization is diagnostic; higher orders are more noise-sensitive.</p>
        <DerivativeHeatmap series={research.derivative_series} timeframe={timeframe} />
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-stealth-400"><span><span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-sm bg-sky-400" />Positive</span><span><span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-sm bg-amber-400" />Negative</span></div>
      </section>

      <section className="rounded-2xl border border-stealth-700 bg-stealth-950/30 p-4 sm:p-5">
        <h3 className="text-base font-semibold text-white">Latest field layers</h3>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {STRATA.map((stratum) => (
            <article key={stratum.key} className="rounded-xl border border-white/10 bg-white/[0.025] p-3">
              <div className="flex items-center justify-between gap-2 text-xs"><span className="text-stealth-300">{stratum.label}</span><strong className="font-mono text-white">{Math.round(latest[stratum.key] * 100)}</strong></div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-stealth-800"><div className="h-full rounded-full bg-violet-300" style={{ width: `${Math.max(0, Math.min(100, latest[stratum.key] * 100))}%` }} /></div>
              <p className="mt-2 text-xs text-stealth-400">0 to 100 model scale</p>
            </article>
          ))}
        </div>
      </section>

      <section className="rounded-2xl border border-stealth-700 bg-stealth-950/30 p-4 sm:p-5">
        <h3 className="text-base font-semibold text-white">Experimental repeated sequences</h3>
        <p className="mt-1 text-xs leading-5 text-stealth-400">Run-collapsed sequences translated into measured state definitions. They remain descriptive and uncorrected for search.</p>
        {motifs.length ? (
          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            {motifs.map((motif) => {
              const states = translatedMotif(motif, research);
              return (
                <article key={motif.id} className="rounded-xl border border-white/10 bg-white/[0.025] p-4">
                  <div className="flex flex-wrap items-center gap-2 text-xs leading-5 text-stealth-300">
                    {states.map((state, index) => <span key={`${state}-${index}`} className="inline-flex items-center gap-2"><span>{state}</span>{index < states.length - 1 ? <ArrowRight className="h-3.5 w-3.5 text-stealth-500" /> : null}</span>)}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-white/10 pt-3 text-xs text-stealth-400">
                    <span>{motif.count} occurrences</span><span>Typical span {motif.typical_span_bars} bars</span><span>Next {motif.outcome.forward_bars} bars: {formatReturn(motif.outcome.median_return)}</span><span>n={motif.outcome.sample_size}</span>
                  </div>
                </article>
              );
            })}
          </div>
        ) : <p className="mt-4 rounded-xl border border-dashed border-stealth-700 p-5 text-center text-xs text-stealth-400">No repeated sequence has enough occurrences in the visible evaluation window.</p>}
      </section>

      <section className="rounded-2xl border border-stealth-700 bg-stealth-950/30 p-4 sm:p-5">
        <h3 className="text-base font-semibold text-white">Chronological relationship checks</h3>
        <div
          role="region"
          aria-label="Repeated field sequences table"
          tabIndex={0}
          className="mt-4 overflow-x-auto rounded-xl border border-stealth-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
        >
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead className="bg-stealth-950/60 uppercase tracking-[0.12em] text-stealth-400"><tr><th className="px-3 py-3">Test</th><th className="px-3 py-3">Sample</th><th className="px-3 py-3">Event</th><th className="px-3 py-3">Baseline</th><th className="px-3 py-3">Difference</th><th className="px-3 py-3">Status</th></tr></thead>
            <tbody className="divide-y divide-white/10">
              {research.relationship_atlas.map((result) => <tr key={result.id}><td className="px-3 py-3 text-stealth-200">{result.label}</td><td className="px-3 py-3 font-mono text-stealth-300">{result.sample_size}</td><td className="px-3 py-3 font-mono text-stealth-300">{formatReturn(result.event_mean)}</td><td className="px-3 py-3 font-mono text-stealth-400">{formatReturn(result.baseline_mean)}</td><td className="px-3 py-3 font-mono text-sky-300">{formatReturn(result.uplift)}</td><td className="px-3 py-3 text-stealth-400">{result.status}</td></tr>)}
            </tbody>
          </table>
        </div>
      </section>

      <details className="rounded-2xl border border-stealth-700 bg-stealth-950/30 p-4 sm:p-5">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold text-white"><span className="inline-flex items-center gap-2"><BookOpen className="h-4 w-4 text-violet-300" />Published foundations and limits</span><ChevronDown className="h-4 w-4 text-stealth-400" /></summary>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {FOUNDATIONS.map(([title, authors, url]) => <a key={title} href={url} target="_blank" rel="noreferrer" className="rounded-xl border border-white/10 px-3 py-3 text-xs text-stealth-300 hover:border-violet-400/40 hover:text-white"><span className="block font-medium text-stealth-100">{title}</span><span className="mt-1 block text-stealth-400">{authors}</span></a>)}
        </div>
        <div className="mt-4 space-y-2 text-xs leading-5 text-stealth-400">
          {research.notes.map((note) => <p key={note}>{note}</p>)}
          <p>{symbol} · {barSize} · chronological evaluation · overlapping outcomes · no multiple-test adjustment</p>
        </div>
      </details>
    </div>
  );
}

export default function MarketWeatherResearchLab(props: MarketWeatherResearchLabProps) {
  const { research } = props;
  const lexicon = research.lexicon;
  const [internalView, setInternalView] = useState<MarketWeatherLanguageView>("now");
  const view = props.view ?? internalView;
  const chooseView = (nextView: MarketWeatherLanguageView) => {
    if (props.onViewChange) props.onViewChange(nextView);
    else setInternalView(nextView);
  };
  const viewOptions: MarketWeatherLanguageView[] = ["now", "dictionary", "methods"];
  const labels: Record<MarketWeatherLanguageView, { tab: string; title: string; description: string }> = {
    now: { tab: "Now", title: "Current market state", description: "How the current reading formed and how its measured components changed together over time." },
    dictionary: { tab: "Dictionary", title: "Learned state dictionary", description: "Completed-session day shapes and daily field states relative to the earlier model-fit baseline." },
    methods: { tab: "Methods", title: "Methods and evidence", description: "Higher-order layers, experimental sequences, validation checks, references, and limitations." },
  };

  return (
    <section className="primary-card relative isolate overflow-hidden">
      <header className="border-b border-stealth-700 p-3 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-3xl">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-violet-300"><FlaskConical className="h-4 w-4" />Field language · {lexicon?.version ?? "learning"}</div>
            <h2 className="mt-1.5 text-xl font-semibold text-white sm:text-2xl">{labels[view].title}</h2>
            <p className="mt-1 text-xs leading-5 text-stealth-400 sm:text-sm">{labels[view].description}</p>
          </div>
          <div className="grid min-h-11 w-full grid-cols-3 rounded-xl border border-stealth-700 bg-stealth-950/45 p-1 sm:w-auto" role="tablist" aria-label="Field language view">
            {viewOptions.map((option) => (
              <button
                key={option}
                type="button"
                role="tab"
                id={`field-language-${option}-tab`}
                aria-controls={(option === "dictionary" || lexicon?.archetypes.length) && view === option ? `field-language-${option}-panel` : undefined}
                aria-selected={view === option}
                tabIndex={view === option ? 0 : -1}
                onClick={() => chooseView(option)}
                onKeyDown={(event) => {
                  const currentIndex = viewOptions.indexOf(option);
                  const nextIndex = event.key === "ArrowRight" || event.key === "ArrowDown"
                    ? (currentIndex + 1) % viewOptions.length
                    : event.key === "ArrowLeft" || event.key === "ArrowUp"
                      ? (currentIndex - 1 + viewOptions.length) % viewOptions.length
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? viewOptions.length - 1
                          : -1;
                  if (nextIndex < 0) return;
                  event.preventDefault();
                  const nextView = viewOptions[nextIndex];
                  chooseView(nextView);
                  window.requestAnimationFrame(() => document.getElementById(`field-language-${nextView}-tab`)?.focus());
                }}
                className={`min-h-11 min-w-0 rounded-lg px-3 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 sm:min-w-[96px] ${view === option ? "bg-violet-500/20 text-violet-100 ring-1 ring-violet-400/30" : "text-stealth-400 hover:text-white"}`}
              >
                {labels[option].tab}
              </button>
            ))}
          </div>
        </div>
      </header>

      {view === "now" && <div className="px-3 pt-3 sm:px-4">
        <DayShapeReading key={props.symbol} symbol={props.symbol} onDictionary={() => {
          chooseView("dictionary");
          window.requestAnimationFrame(() => document.getElementById("field-language-dictionary-tab")?.focus());
        }} />
      </div>}

      {view === "dictionary" || lexicon?.archetypes.length ? (
        <div id={`field-language-${view}-panel`} role="tabpanel" aria-labelledby={`field-language-${view}-tab`} className="min-w-0 p-3 sm:p-4">
          {view === "now" ? <CurrentStateView {...props} /> : null}
          {view === "dictionary" && <div className="space-y-6">
            <Suspense fallback={<p role="status">Loading day shapes…</p>}><DayShapeDictionary symbol={props.symbol} /></Suspense>
            {lexicon?.archetypes.length ? <DictionaryView research={research} /> : <p className="text-sm text-stealth-300">More history is needed to calibrate daily field states.</p>}
          </div>}
          {view === "methods" ? <MethodsView research={research} symbol={props.symbol} timeframe={props.timeframe} barSize={props.barSize} /> : null}
        </div>
      ) : (
        <div className="grid min-h-[260px] place-items-center p-8 text-center">
          <div><Activity className="mx-auto h-7 w-7 text-violet-300" /><div className="mt-3 text-sm font-medium text-stealth-200">Learning measured states</div><div className="mt-1 text-xs text-stealth-400">More eligible history is required before the state dictionary can be calibrated.</div></div>
        </div>
      )}
    </section>
  );
}
