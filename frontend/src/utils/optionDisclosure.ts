export function calendarDte(expiration: string | null | undefined, at = new Date()): number | null {
  if (!expiration) return null;
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/New_York" }).format(at);
  const date = expiration.slice(0, 10);
  const end = Date.parse(date);
  if (!Number.isFinite(end) || new Date(end).toISOString().slice(0, 10) !== date) return null;
  return (end - Date.parse(today)) / 86_400_000;
}

export function displayLosses(loaded: Date | null, count: number, priced: number, losing: number) {
  if (!loaded || (!priced && count)) return "—";
  return priced < count ? `${losing} of ${priced} marked` : losing;
}
