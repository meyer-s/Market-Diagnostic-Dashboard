/** The inclusive UTC date range ends at the publication, independent of viewer time. */
export function marketWindow(asOf: string | undefined, days: number) {
  const end = asOf?.slice(0, 10);
  const timestamp = Date.parse(end + "T00:00:00Z");
  const start = Number.isFinite(timestamp)
    ? new Date(timestamp - (days - 1) * 86400000).toISOString().slice(0, 10) : undefined;

  return function select<T extends Record<string, unknown>>(rows: T[] | undefined, indexed = false): T[] {
    if (!start || !end || !rows) return [];
    const selected = rows.filter(row => typeof row.date === "string" && row.date >= start && row.date <= end);
    if (!indexed) return selected;
    const bases = new Map<string, number>();
    return selected.map(row => {
      const copy: Record<string, unknown> = { ...row };
      for (const [key, value] of Object.entries(row)) {
        if (typeof value !== "number" || !Number.isFinite(value) || value === 0) continue;
        const base = bases.get(key) ?? value;
        bases.set(key, base);
        copy[key] = Number((100 * value / base).toFixed(2));
      }
      return copy as T;
    });
  };
}

export function chartDates(points: { date: string }[]) {
  if (!points.length) return "No observations in this window";
  return points[0].date + " – " + points[points.length - 1].date + " · " + points.length + " observations";
}
