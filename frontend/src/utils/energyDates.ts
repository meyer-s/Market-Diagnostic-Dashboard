/** Use only spot observations on or before the weekly pump date. */
export function priorSpot(prices: Record<string, number>, date: string): number | null {
  const day = Date.parse(date);
  if (!Number.isFinite(day)) return null;
  for (let lag = 0; lag <= 7; lag++) {
    const key = new Date(day - lag * 86_400_000).toISOString().slice(0, 10);
    if (Number.isFinite(prices[key])) return prices[key];
  }
  return null;
}
