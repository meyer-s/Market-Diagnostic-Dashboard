export type RateFix = { date: string; effr: number; low: number; high: number };
export type MarketBar = { date: string; instrument: string; close: number };
export type Meeting = {
  date: string;
  impliedEffr: number;
  midpoint: number;
  changeBp: number;
  outcomes: { low: number; high: number; probability: number }[];
  postDays: number;
};
export type Snapshot = {
  date: string;
  fix: RateFix;
  meetings: Meeting[];
  contracts: { month: string; close: number }[];
  complete: boolean;
  gold: number | null;
};
type Month = { month: string; average: number; days: number; meeting?: string };

// Decision dates from the Federal Reserve calendar and its November 2026 revision.
// The October 2027 strategy meeting has no scheduled policy decision.
const decisionDays = [
  "2024-01-31", "2024-03-20", "2024-05-01", "2024-06-12", "2024-07-31",
  "2024-09-18", "2024-11-07", "2024-12-18",
  "2025-01-29", "2025-03-19", "2025-05-07", "2025-06-18", "2025-07-30",
  "2025-09-17", "2025-10-29", "2025-12-10",
  "2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17", "2026-07-29",
  "2026-09-16", "2026-10-28", "2026-12-09",
  "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09", "2027-07-28",
  "2027-09-15", "2027-11-17", "2028-01-26",
];
export const calendarThrough = "2028-01-31";
const decisions = new Map(decisionDays.map((date) => [date.slice(0, 7), date]));
const dayMs = 86_400_000;
const iso = (date: Date) => date.toISOString().slice(0, 10);
const atUtc = (date: string) => new Date(date + "T00:00:00Z");
const daysApart = (start: string, end: string) => (atUtc(end).getTime() - atUtc(start).getTime()) / dayMs;
const monthAt = (date: string, offset: number) => {
  const first = atUtc(date.slice(0, 7) + "-01");
  first.setUTCMonth(first.getUTCMonth() + offset);
  return iso(first).slice(0, 7);
};
const daysIn = (month: string) => daysApart(month + "-01", monthAt(month, 1) + "-01");
const precision = (value: number) => Number(value.toFixed(8));

function validDate(date: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(atUtc(date).getTime()) && iso(atUtc(date)) === date;
}

export function parseMarketCsv(text: string): MarketBar[] {
  const lines = text.trim().replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines.shift()?.trim().toLowerCase() !== "date,instrument,close" || !lines.length || lines.length > 10_000) {
    throw new Error("Use date,instrument,close with 1 to 10,000 data rows.");
  }
  const keys = new Set<string>();
  return lines.map((line, index) => {
    const [date, instrument, raw, ...extra] = line.split(",").map((field) => field.trim());
    const close = Number(raw);
    const key = date + ":" + instrument;
    const contract = /^\d{4}-(0[1-9]|1[0-2])$/.test(instrument);
    if (extra.length || !validDate(date) || date < "2024-01-01" || date > calendarThrough
      || !raw || !Number.isFinite(close) || close <= 0 || keys.has(key)
      || (instrument !== "GC" && (!contract || instrument < date.slice(0, 7) || close > 100))) {
      throw new Error(`Check row ${index + 2}. Use a unique session and delivery month (YYYY-MM) or GC, with a valid close.`);
    }
    keys.add(key);
    return { date, instrument, close };
  });
}

export function moveWeights(changeBp: number) {
  const steps = precision(changeBp / 25);
  const lower = Math.floor(steps);
  const fraction = steps - lower;
  return fraction ? [[lower, 1 - fraction], [lower + 1, fraction]] : [[lower, 1]];
}

export function inferStart(average: number, end: number, preDays: number, postDays: number) {
  return (average * (preDays + postDays) - end * postDays) / preDays;
}

function addYear(date: string) {
  const yearMonth = monthAt(date, 12);
  const day = Math.min(Number(date.slice(-2)), daysIn(yearMonth));
  return yearMonth + "-" + String(day).padStart(2, "0");
}

function project(date: string, fixes: RateFix[], prices: Map<string, number>): Snapshot | null {
  // The rate dated today does not publish until the next business session.
  const published = fixes.filter((fix) => fix.date < date);
  const fix = published.at(-1);
  if (!fix || daysApart(fix.date, date) > 7 || date > calendarThrough) return null;

  const first = monthAt(date, 0);
  const firstDecision = decisions.get(first);
  const knownDays = firstDecision && firstDecision >= date
    ? Math.max(0, daysApart(first + "-01", fix.date) + 1)
    : 0;
  let realizedSum = 0;
  if (knownDays) {
    const cursor = atUtc(first + "-01");
    let fixingIndex = published.findIndex((item) => item.date >= first + "-01") - 1;
    if (fixingIndex < 0) return null;
    for (let day = 0; day < knownDays; day++, cursor.setUTCDate(cursor.getUTCDate() + 1)) {
      if (published[fixingIndex + 1]?.date === iso(cursor)) fixingIndex++;
      realizedSum += published[fixingIndex].effr;
    }
  }

  const horizon = addYear(date);
  const months: Month[] = [];
  const contracts: Snapshot["contracts"] = [];
  for (let index = 0; index <= 12; index++) {
    const month = monthAt(date, index);
    const close = prices.get(month);
    if (close === undefined || month > calendarThrough.slice(0, 7)) break;
    const decision = decisions.get(month);
    months.push({ month, average: 100 - close, days: daysIn(month), meeting: decision && decision >= date ? decision : undefined });
    contracts.push({ month, close });
  }

  const path: { date: string; effr: number; postDays: number }[] = [];
  let previous = fix.effr;
  for (let index = 0; index < months.length;) {
    const current = months[index];
    if (!current.meeting) {
      // Only a full future nonmeeting month supplies an anchor.
      if (index > 0) previous = current.average;
      index++;
      continue;
    }
    if (index === 0) {
      const pre = Number(current.meeting.slice(-2));
      const post = current.days - pre;
      const nextAnchor = months[1]?.meeting ? undefined : months[1]?.average;
      if (!post && nextAnchor === undefined) break;
      // Anchor the remaining pre-decision days to the last published fixing.
      previous = post
        ? (current.average * current.days - realizedSum - (pre - knownDays) * fix.effr) / post
        : nextAnchor!;
      path.push({ date: current.meeting, effr: previous, postDays: post });
      index++;
      continue;
    }
    let stop = index;
    while (months[stop]?.meeting) stop++;
    const block = months.slice(index, stop);
    const anchor = months[stop]?.average;
    if (anchor !== undefined) {
      let end = anchor;
      for (const month of [...block].reverse()) {
        const meeting = month.meeting!;
        const pre = Number(meeting.slice(-2));
        const post = month.days - pre;
        path.push({ date: meeting, effr: end, postDays: post });
        end = inferStart(month.average, end, pre, post);
      }
      previous = anchor;
    } else {
      for (const month of block) {
        const meeting = month.meeting!;
        const pre = Number(meeting.slice(-2));
        const post = month.days - pre;
        if (!post) break;
        previous = (month.average * month.days - pre * previous) / post;
        path.push({ date: meeting, effr: previous, postDays: post });
      }
    }
    index = stop;
  }

  const baseline = (fix.low + fix.high) / 2;
  let midpoint = baseline;
  let distribution = new Map([[0, 1]]);
  const meetings: Meeting[] = [];
  for (const point of path.sort((a, b) => a.date.localeCompare(b.date))) {
    if (point.date > horizon) break;
    const next = baseline + point.effr - fix.effr;
    if (!Number.isFinite(next) || point.effr < 0 || point.effr > 20) break;
    const changeBp = precision((next - midpoint) * 100);
    const combined = new Map<number, number>();
    for (const [cumulative, prior] of distribution) {
      for (const [step, weight] of moveWeights(changeBp)) {
        const outcome = cumulative + step;
        combined.set(outcome, (combined.get(outcome) ?? 0) + prior * weight);
      }
    }
    meetings.push({
      date: point.date, impliedEffr: precision(point.effr), midpoint: precision(next),
      changeBp, postDays: point.postDays,
      outcomes: [...combined.entries()].sort(([a], [b]) => a - b).map(([steps, probability]) => ({
        low: precision(fix.low + steps * 0.25), high: precision(fix.high + steps * 0.25), probability,
      })),
    });
    midpoint = next;
    distribution = combined;
  }
  const scheduled = decisionDays.filter((meeting) => meeting >= date && meeting <= horizon);
  return {
    date, fix, meetings, contracts,
    complete: horizon <= calendarThrough && months.length === 13 && meetings.length === scheduled.length,
    gold: prices.get("GC") ?? null,
  };
}

export function buildSnapshots(rows: MarketBar[], fixes: RateFix[]) {
  const dates = new Map<string, Map<string, number>>();
  for (const { date, instrument, close } of rows) {
    if (!dates.has(date)) dates.set(date, new Map());
    dates.get(date)!.set(instrument, close);
  }
  const orderedFixes = [...fixes].sort((a, b) => a.date.localeCompare(b.date));
  return [...dates.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, prices]) => ({
    date,
    snapshot: project(date, orderedFixes, prices),
  }));
}

export type ResearchHistory = ReturnType<typeof buildSnapshots>;

function compare(current: Snapshot, prior: Snapshot | null) {
  if (!prior) return null;
  for (const meeting of [...current.meetings].reverse()) {
    const old = prior.meetings.find((item) => item.date === meeting.date);
    if (old) return { date: meeting.date, bp: precision((old.midpoint - meeting.midpoint) * 100) };
  }
  return null;
}

export function calculateResearch(history: ResearchHistory, fixes: RateFix[], index: number) {
  const current = history[index].snapshot!;
  const activeDates = new Set(fixes.map((fix) => fix.date));
  const continuous = (start: string, end: string) => {
    for (let time = atUtc(start).getTime() + dayMs; time < atUtc(end).getTime(); time += dayMs) {
      if (activeDates.has(iso(new Date(time)))) return false;
    }
    return daysApart(start, end) <= 7;
  };
  const changes = history.slice(Math.max(0, index - 60), index + 1).flatMap((entry, cursor, window) => {
    const last = window[cursor - 1]?.snapshot;
    const next = entry.snapshot;
    if (!last?.gold || !next?.gold || !continuous(last.date, next.date)) return [];
    const delta = compare(next, last);
    return delta ? [[delta.bp / 10, Math.log(next.gold / last.gold) * 100]] : [];
  });
  const meanX = changes.reduce((total, [x]) => total + x, 0) / changes.length;
  const meanY = changes.reduce((total, [, y]) => total + y, 0) / changes.length;
  const variance = changes.reduce((total, [x]) => total + (x - meanX) ** 2, 0);
  const covariance = changes.reduce((total, [x, y]) => total + (x - meanX) * (y - meanY), 0);
  const adjacent = (sessions: number) => {
    const prior = index - sessions;
    if (prior < 0) return null;
    for (let cursor = prior + 1; cursor <= index; cursor++) {
      if (!continuous(history[cursor - 1].date, history[cursor].date)) return null;
    }
    return compare(current, history[prior].snapshot);
  };
  return {
    day: adjacent(1),
    week: adjacent(5),
    beta: changes.length >= 30 && variance > 1e-8 ? covariance / variance : null,
    pairs: changes.length,
  };
}

export function makeExample() {
  const date = atUtc("2026-09-02");
  const rows: MarketBar[] = [];
  const fixes: RateFix[] = [];
  let gold = 2750;
  for (let index = 0, session = 0; index < 99; index++, date.setUTCDate(date.getUTCDate() + 1)) {
    if (date.getUTCDay() % 6 === 0) continue;
    const day = iso(date);
    const baseline = 4.12;
    fixes.push({ date: day, effr: baseline, low: 4, high: 4.25 });
    const shock = Math.sin(session / 5) * 0.08 + Math.cos(session / 3) * 0.035;
    for (let offset = 0; offset <= 12; offset++) {
      const month = monthAt(day, offset);
      const distance = (Number(month.slice(0, 4)) - 2026) * 12 + Number(month.slice(-2)) - 9;
      const easing = Math.max(0, distance - 1);
      rows.push({ date: day, instrument: month, close: precision(100 - baseline + easing * (0.048 + shock / 10)) });
    }
    gold *= 1 + 0.002 * Math.sin(session / 5) + 0.005 * Math.cos(session * 1.3);
    rows.push({ date: day, instrument: "GC", close: precision(gold) });
    session++;
  }
  return { rows, fixes };
}
