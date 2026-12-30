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
    points: Number((Number(current.composite_score) - Number(prior.composite_score)).toFixed(1)),
    dates: [start, end].map(day => format.format(new Date(day + "T00:00:00Z"))).join(" – "),
  };
}

const labels: Record<string, string> = {
  UNRATE: "Unemployment", CONSUMER_HEALTH: "Consumer Health", SENTIMENT_COMPOSITE: "Sentiment",
  BREADTH_HEALTH: "Market Breadth", BOND_MARKET_STABILITY: "Bond Stability",
  ANALYST_ANXIETY: "Analyst Confidence",
};

export const inputLabel = (code: string) => labels[code] ?? code.replace(/_/g, " ");
