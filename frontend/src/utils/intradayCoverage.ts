// NYSE equity calendars, https://www.nyse.com/markets/hours-calendars
// Match bucket starts to daily dates. This cannot detect partial source hours.
const earlyClose = new Set([
  "2024-07-03", "2024-11-29", "2024-12-24", "2025-07-03", "2025-11-28", "2025-12-24",
  "2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24",
  "2029-07-03", "2029-11-23", "2029-12-24",
]);
const eastern = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function intervalCoverage(daily: { date: string }[], bars: { timestamp: string }[]) {
  const days = new Set(daily.slice(-252).map(row => row.date.slice(0, 10)));
  if (!days.size || [...days].some(d => d < "2024-01-01" || d > "2029-12-31")) {
    return " Session coverage unavailable.";
  }
  const observed = new Set<string>();
  for (const bar of bars) {
    const stamp = new Date(bar.timestamp);
    if (Number.isFinite(stamp.getTime())) observed.add(eastern.format(stamp));
  }
  let total = 0;
  let gaps = 0;
  for (const day of days) {
    const slots = earlyClose.has(day) ? ["09:30", "11:30"] : ["09:30", "11:30", "13:30", "15:30"];
    for (const time of slots) {
      total++;
      if (!observed.has(day + " " + time)) gaps++;
    }
  }
  return gaps ? ` ${gaps} missing of ${total} expected for displayed sessions.` : "";
}
