import type { SystemStatus } from "../types";

type DailyScore = { timestamp?: string; composite_score: number | null };

export function weeklyChange(history: DailyScore[], current: DailyScore) {
  const end = current.timestamp?.slice(0, 10);
  if (!end || !Number.isFinite(current.composite_score)) return null;
  const date = new Date(end + "T00:00:00Z");
  if (!Number.isFinite(date.getTime())) return null;
  date.setUTCDate(date.getUTCDate() - 7);
  const start = date.toISOString().slice(0, 10);
  const prior = history.find(row => row.timestamp?.slice(0, 10) === start);
  if (!prior || !Number.isFinite(prior.composite_score)) return null;
  const format = new Intl.DateTimeFormat("en-US", {
    day: "numeric", month: "short", timeZone: "UTC",
    year: start.slice(0, 4) === end.slice(0, 4) ? undefined : "numeric",
  });
  return {
    start,
    points: Number((Number(current.composite_score) - Number(prior.composite_score)).toFixed(1)),
    dates: [start, end].map(day => format.format(new Date(day + "T00:00:00Z"))).join(" – "),
  };
}

const labels: Record<string, string> = {
  ENERGY_STABILITY: "Energy", REAL_ESTATE_STABILITY: "Real estate", AGRICULTURE_STABILITY: "Agriculture",
  T10Y2Y: "Treasury spread", SECTOR_REGIME_ALIGNMENT: "Sector alignment", LIQUIDITY_PROXY: "Liquidity",
  UNRATE: "Unemployment", CONSUMER_HEALTH: "Consumer Health", SENTIMENT_COMPOSITE: "Sentiment",
  BREADTH_HEALTH: "Market Breadth", BOND_MARKET_STABILITY: "Bond Stability",
  ANALYST_ANXIETY: "Analyst Confidence",
};

export const inputLabel = (code: string) => labels[code] ?? code.replace(/_/g, " ");

export type ModelDay = DailyScore & Pick<SystemStatus, "contributions" | "input_states" | "stale_codes" | "missing_codes" | "close_review">;
export type Overview = { current: SystemStatus; history: ModelDay[] };

export function weeklyDrivers({ current, history }: Overview) {
  const change = weeklyChange(history, current);
  const prior = change && history.find(day => day.timestamp?.startsWith(change.start));
  const uncertain = new Set([...(current.missing_codes ?? []), ...(current.stale_codes ?? []),
    ...(current.partial_codes ?? []), ...(prior?.missing_codes ?? []), ...(prior?.stale_codes ?? [])]);
  const reviews = [current.close_review, prior?.close_review].flatMap(item => Object.entries(item ?? {}));
  for (const [code, status] of reviews) if (status !== "pending") uncertain.add(code);
  const unconfirmed = new Set([...uncertain, ...reviews.map(([code]) => code)]);
  const states = current.input_states ?? {};
  const codes = Object.keys(states);
  const compare = prior?.contributions && current.contributions && prior.input_states;
  const movers = !compare ? [] : codes.flatMap(code => {
    const before = prior.contributions?.[code];
    const after = current.contributions?.[code];
    if (before == null || after == null || !prior.input_states?.[code]) return [];
    const points = Number((after - before).toFixed(2));
    return points === 0 ? [] : [{ code, points }];
  }).sort((a, b) => Math.abs(b.points) - Math.abs(a.points)).slice(0, 3);
  const flips = !compare ? [] : codes.flatMap(code => {
    const before = prior.input_states?.[code];
    return !before || before === states[code] ? [] : [{ code, state: states[code], unconfirmed: unconfirmed.has(code) }];
  });
  const risk = codes.filter(code => states[code] === "RED").sort((a, b) =>
    (current.weights_used?.[b] ?? 0) - (current.weights_used?.[a] ?? 0));
  const watch = [...new Set([...uncertain, ...flips.filter(f => f.state === "RED").map(f => f.code), ...risk])].slice(0, 3);
  return { change, movers, flips, watch, priorReview: prior?.close_review, comparable: Boolean(compare) };
}

export function contribution(model: SystemStatus | undefined, code: string) {
  const weight = model?.weights_used?.[code];
  const points = model?.contributions?.[code];
  return weight == null || points == null ? null : `${(weight * 100).toFixed(1)}% weight · ${points.toFixed(2)} pts`;
}
