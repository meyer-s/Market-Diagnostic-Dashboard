import { useMemo, useState, type PointerEvent, type ReactNode } from "react";
import { inputLabel, type ModelDay } from "../../utils/systemHistory";
import SegmentedControl from "../ui/SegmentedControl";

type Day = ModelDay & { timestamp: string; total_count?: number };

// Color families are a reading aid only. Each band uses its own saved point value.
const families = [
  { label: "Rates", color: "#52b6ff", codes: ["LIQUIDITY_PROXY", "BOND_MARKET_STABILITY", "T10Y2Y"] },
  { label: "Economy", color: "#42d4bc", codes: ["UNRATE", "CONSUMER_HEALTH"] },
  { label: "Assets", color: "#eeb16b", codes: ["AAS", "REAL_ESTATE_STABILITY", "ENERGY_STABILITY", "AGRICULTURE_STABILITY"] },
  { label: "Sentiment", color: "#c098ff", codes: ["SENTIMENT_COMPOSITE", "ANALYST_ANXIETY", "VIX"] },
  { label: "Equities", color: "#6695ff", codes: ["BREADTH_HEALTH", "SPY", "SECTOR_REGIME_ALIGNMENT"] },
];

const dayMs = 86400000;
const dateText = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const yearTick = new Intl.DateTimeFormat("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });
const label = (code: string) => code === "AAS" ? "Alternative assets" : inputLabel(code);
const stamp = (day: Day) => Date.parse(day.timestamp.slice(0, 10) + "T00:00:00Z");

function breakdown(day: Day) {
  const { contributions, composite_score: score } = day;
  if (!contributions || score == null || !Number.isFinite(score)) return null;
  const values = Object.values(contributions);
  if (!values.length || values.length !== (day.total_count ?? values.length)
    || values.some(n => !Number.isFinite(n) || n < 0)) return null;
  // The published composite rounds to tenths, individual points to hundredths.
  const sum = values.reduce((total, n) => total + n, 0);
  return Math.abs(sum - score) <= .05 + .005 * values.length + 1e-9 ? contributions : null;
}

function prepare(history: Day[]) {
  if (history.length < 2) return null;
  const dates = history.map(stamp);
  const start = dates[0];
  const end = dates[dates.length - 1];
  if (dates.some((t, i) => !Number.isFinite(t) || (i > 0 && t <= dates[i - 1]))) return null;
  const xs = dates.map(t => 100 * (t - start) / (end - start));
  const points = history.map(breakdown);
  if (!points.some((p, i) => p && points[i + 1] && dates[i + 1] - dates[i] === dayMs)) return null;
  const codes = new Set(points.flatMap(p => Object.keys(p ?? {})));
  const groups = families.map(group => ({ ...group, codes: group.codes.filter(code => codes.has(code)) }))
    .filter(group => group.codes.length);
  const other = [...codes].filter(code => !families.some(group => group.codes.includes(code)));
  if (other.length) groups.push({ label: "Other", color: "#cbd5e1", codes: other.sort() });

  const scores = history.map(d => Number.isFinite(d.composite_score) ? d.composite_score : null);
  const top = Math.ceil((Math.max(...scores.map(n => n ?? 0)) + 3) / 20) * 20;
  // Use an actual time axis. Break both the total and its fills across missing dates.
  function path(upper: (number | null)[], lower?: number[]) {
    let result = "";
    for (let i = 0; i < dates.length; i++) {
      if (upper[i] == null) continue;
      const first = i;
      result += `M${xs[i]},${upper[i]}`;
      while (upper[i + 1] != null && dates[i + 1] - dates[i] === dayMs) {
        i++;
        result += `L${xs[i]},${upper[i]}`;
      }
      if (lower) {
        for (let j = i; j >= first; j--) result += `L${xs[j]},${lower[j]}`;
        result += "Z";
      }
    }
    return result;
  }
  const base = history.map(() => 0);
  const bands = groups.flatMap(group => group.codes.map((code, i) => {
    const lower = base.slice();
    const upper = points.map((p, j) => {
      if (!p) return null;
      base[j] += p[code] ?? 0;
      return base[j];
    });
    return { code, group, opacity: [.52, .73, .43, .65][i % 4], shape: path(upper, lower) };
  }));
  return { groups, bands, dates, xs, start, end, top, scores, points, line: path(scores) };
}

type Cursor = { day: number; code?: string };
type Plot = NonNullable<ReturnType<typeof prepare>>;

function Composition({ history, plot }: { history: Day[]; plot: Plot }) {
  const { bands, dates, xs, start, end, top, scores, points, groups } = plot;
  const last = dates.length - 1;
  const [pinned, pin] = useState<Cursor>();
  const [hover, setHover] = useState<Cursor>();
  const [focus, setFocus] = useState<string>();
  const cursor = hover ?? pinned;
  const index = Math.min(cursor?.day ?? last, last);
  const day = history[index];
  const current = points[index];
  const group = groups.find(g => g.label === focus);
  const active = bands.find(b => b.code === cursor?.code && current?.[b.code] != null);
  const notice = Object.entries(day.close_review ?? {}).map(([code, check]) =>
    inputLabel(code) + " " + (check === "differs" ? "differs from replay" : check));
  const score = scores[index];
  const longWindow = end - start >= 360 * dayMs;
  const tick = (time: number) => longWindow ? yearTick.format(time).replace(" ", " ’") : dateText.format(time);
  const date = dateText.format(dates[index]) + (longWindow ? ", " + day.timestamp.slice(0, 4) : "");
  const spoken = [day.timestamp.slice(0, 10), score?.toFixed(1) ?? "no score",
    ...(group?.codes ?? []).map(code => label(code) + " " + (current?.[code]?.toFixed(2) ?? "unavailable")),
    ...notice].join(", ");

  function inspect(event: PointerEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - left) / width * 100;
    const day = xs.reduce((best, v, i) => Math.abs(v - x) < Math.abs(xs[best] - x) ? i : best, 0);
    // Touch captures the first target even when a finger moves to another layer.
    const target = event.pointerType === "touch"
      ? document.elementFromPoint(event.clientX, event.clientY) : event.target as Element;
    const code = target?.getAttribute("data-input") ?? undefined;
    setHover({ day, code });
    if (event.buttons || event.pointerType === "touch") pin({ day, code });
  }

  return (
    <div className="mt-2 text-xs tabular-nums text-stealth-300">
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-2">
          <span className="h-0.5 w-4 bg-sky-100" />
          <strong className="text-sm text-sky-100">{score?.toFixed(1) ?? "—"}</strong>
          {date}
        </span>
        {active ? <span className="text-stealth-100">{label(active.code)} · {current?.[active.code].toFixed(2)} pts</span>
          : <span>{current ? Object.keys(current).length + " weighted inputs" : "Breakdown unavailable"}</span>}
      </div>
      <div className="relative mb-7 ml-7 mr-1.5 mt-3 h-44 sm:h-52">
        {[0, 1, 2, 3, 4].map(i => (
          <div key={i}>
            <span className="absolute -left-7 w-5 translate-y-1/2 text-right text-stealth-400"
              style={{ bottom: i * 25 + "%" }}>{top * i / 4}</span>
            <span className={`absolute top-full mt-1.5 whitespace-nowrap text-stealth-400 ${i % 2 ? "max-[370px]:hidden" : ""}`}
              style={{ left: i * 25 + "%", transform: `translateX(-${i === 0 ? 0 : i === 4 ? 100 : 50}%)` }}>
              {tick(start + (end - start) * i / 4)}
            </span>
          </div>
        ))}
        <div role="slider" aria-label="Daily composite score by date" tabIndex={0}
          aria-valuemin={0} aria-valuemax={last} aria-valuenow={index}
          aria-valuetext={spoken}
          className="relative h-full cursor-crosshair touch-pan-y focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sky-300"
          onPointerMove={inspect} onPointerDown={inspect} onPointerLeave={() => setHover(undefined)} onPointerCancel={() => setHover(undefined)}
          onKeyDown={event => {
            const move: Record<string, number> = { ArrowLeft: index - 1, ArrowDown: index - 1,
              ArrowRight: index + 1, ArrowUp: index + 1, Home: 0, End: last, Escape: last };
            if (move[event.key] == null) return;
            event.preventDefault();
            setHover(undefined);
            pin(event.key === "Escape" ? undefined : { day: Math.min(last, Math.max(0, move[event.key])) });
          }}>
          <svg aria-hidden="true" width="100%" height="100%" viewBox={`0 0 100 ${top}`}
            preserveAspectRatio="none" className="overflow-visible">
            <g transform={`translate(0 ${top}) scale(1 -1)`}>
              {[0, 1, 2, 3, 4].map(i => (
                <path key={i} d={`M0,${i * top / 4}H100`} stroke="var(--chart-grid)"
                  strokeDasharray={i ? "3 3" : undefined} vectorEffect="non-scaling-stroke" />
              ))}
              {bands.map(b => (
                <path key={b.code} data-input={b.code} d={b.shape} fill={b.group.color}
                  fillOpacity={active === b ? .96 : group && group !== b.group ? .11 : b.opacity}
                  vectorEffect="non-scaling-stroke" stroke="var(--field-surface)" strokeOpacity={group && group !== b.group ? .2 : .64} strokeWidth={.5} />
              ))}
              <path d={plot.line} fill="none" stroke="#e0f2fe" strokeWidth={2.2} strokeLinejoin="round"
                vectorEffect="non-scaling-stroke" pointerEvents="none" />
            </g>
          </svg>
          {cursor && <span className="pointer-events-none absolute inset-y-0 w-px bg-sky-100/60"
            style={{ left: xs[index] + "%" }} />}
          {score != null && <span className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-stealth-900 bg-sky-100"
            style={{ left: xs[index] + "%", bottom: 100 * score / top + "%" }} />}
        </div>
      </div>
      <div role="group" aria-label="Highlight components" className="flex flex-wrap justify-between gap-x-1 sm:justify-start sm:gap-x-4">
        {groups.map(g => (
          <button key={g.label} type="button" aria-pressed={group === g}
            className="flex min-h-11 flex-col items-center justify-center gap-1 rounded hover:text-white focus-visible:outline-sky-300 aria-pressed:text-white aria-pressed:underline aria-pressed:underline-offset-4 sm:min-h-9 sm:flex-row sm:gap-1.5"
            onClick={() => {
              if (pinned?.code) pin({ day: index });
              setFocus(group === g ? undefined : g.label);
            }}>
            <span className="h-1 w-5 rounded-sm sm:h-2.5 sm:w-2.5" style={{ backgroundColor: g.color }} />{g.label}
          </button>
        ))}
      </div>
      {group && <div className="mt-1 grid grid-cols-1 gap-x-5 gap-y-1 rounded-lg bg-stealth-900/60 px-3 py-2 sm:grid-cols-2">
        {bands.filter(b => b.group === group).map(({ code, opacity }) => (
          <div key={code} className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: group.color, opacity }} />
              {label(code)}
            </span>
            <strong className="whitespace-nowrap text-stealth-100">{current?.[code] != null ? current[code].toFixed(2) + " pts" : "—"}</strong>
          </div>
        ))}
      </div>}
      <div className="mt-1 flex flex-wrap justify-between gap-x-3 gap-y-1">
        {!group && <span className="text-stealth-400">Select a group for individual points.</span>}
        {notice.length > 0 && <span className="text-amber-200">Close review · {notice.join(" · ")}</span>}
      </div>
    </div>
  );
}

export default function ScoreComposition({ history, children }: { history: Day[]; children: ReactNode }) {
  const [mode, setMode] = useState<"components" | "zones">("components");
  const plot = useMemo(() => prepare(history), [history]);
  return (
    <section aria-label="Daily composite score" className="border-t border-stealth-700 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h4 className="text-sm font-semibold text-stealth-200">Daily composite score</h4>
        {plot && <SegmentedControl<"components" | "zones"> label="Score view" accent="sky"
          className="[&_.segmented-control-option]:min-h-9 [&_.segmented-control-option]:px-2 [&_.segmented-control-option]:py-1 [&_.segmented-control-option]:text-xs"
          value={mode} onChange={setMode} options={[
            { label: "Components", value: "components" }, { label: "Zones", value: "zones" },
          ]} />}
      </div>
      {plot && mode === "components"
        ? <Composition key={plot.start} history={history} plot={plot} />
        : <div className="mt-3">{children}</div>}
    </section>
  );
}
