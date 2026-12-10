export type RateFix = { date: string; effr: number; low: number; high: number };
export type MarketBar = { date: string; instrument: string; close: number };
export type Decision = {
  date: string; effective_date: string | null; low: number; high: number; source: string;
};
export type MarketClock = { trade_date: string; settled_through: string; closed_sessions: string[] };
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
  target: { low: number; high: number };
  startingEffr: number;
  meetings: Meeting[];
  contracts: { month: string; close: number; fittedAverage: number | null; residualBp: number | null }[];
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
const midpointOf = ({ low, high }: { low: number; high: number }) => (low + high) / 2;
export const nextDecisionDate = (date: string) => decisionDays.find((day) => day > date);
export const isDecisionDate = (date: string) => decisionDays.includes(date);
export const exampleClosures = new Set(["2026-09-07", "2026-11-26"]);

function settlementSession(date: string, closed: ReadonlySet<string>) {
  return atUtc(date).getUTCDay() % 6 !== 0 && !closed.has(date);
}

function validDate(date: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(atUtc(date).getTime()) && iso(atUtc(date)) === date;
}

export function parseMarketCsv(text: string, clock?: MarketClock): MarketBar[] {
  const lines = text.trim().replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines.shift()?.trim().toLowerCase() !== "date,instrument,close" || !lines.length || lines.length > 10_000) {
    throw new Error("Use date,instrument,close with 1 to 10,000 data rows.");
  }
  const keys = new Set<string>();
  const closed = new Set(clock?.closed_sessions);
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
    if (!settlementSession(date, closed)) {
      throw new Error(`Row ${index + 2} falls on a date without a scheduled settlement.`);
    }
    if (clock && date > clock.settled_through) {
      throw new Error(`Row ${index + 2} is newer than the last eligible settlement (${clock.settled_through}). Same-day CSV prices are eligible after 3:15 p.m. ET.`);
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

function project(date: string, fixes: RateFix[], prices: Map<string, number>, announcement?: Decision): Snapshot | null {
  // The rate dated today does not publish until the next business session.
  const published = fixes.filter((fix) => fix.date < date);
  const fix = published.at(-1);
  if (!fix || daysApart(fix.date, date) > 7 || date > calendarThrough) return null;

  const scheduled = [...decisionDays].reverse().find((day) => day <= date);
  const latest = announcement && announcement.date <= date && (!scheduled || announcement.date >= scheduled)
    ? announcement : undefined;
  const decidedOn = latest?.date ?? scheduled;
  const confirmedFix = decidedOn && fixes.find((item) => item.date > decidedOn && daysApart(decidedOn, item.date) <= 5);
  // For historical closes the first fixing after the meeting confirms the announced
  // target range. Its realized EFFR is never used before publication.
  const awaitingNewFix = latest?.effective_date ? fix.date < latest.effective_date : decidedOn && fix.date <= decidedOn;
  const target = awaitingNewFix ? latest ?? confirmedFix : fix;
  if (!target) return null;
  const startingEffr = fix.effr + midpointOf(target) - midpointOf(fix);

  const first = monthAt(date, 0);
  const firstDecision = decisions.get(first);
  const knownDays = Math.max(0, daysApart(first + "-01", fix.date) + 1);
  let realizedSum: number | null = 0;
  if (knownDays) {
    const cursor = atUtc(first + "-01");
    let fixingIndex = published.findIndex((item) => item.date >= first + "-01") - 1;
    for (let day = 0; day < knownDays; day++, cursor.setUTCDate(cursor.getUTCDate() + 1)) {
      if (published[fixingIndex + 1]?.date === iso(cursor)) fixingIndex++;
      if (fixingIndex < 0) {
        realizedSum = null;
        break;
      }
      realizedSum += published[fixingIndex].effr;
    }
  }
  if (firstDecision && firstDecision > date && realizedSum === null) return null;

  const horizon = addYear(date);
  const months: Month[] = [];
  const closes: number[] = [];
  for (let index = 0; index <= 12; index++) {
    const month = monthAt(date, index);
    const close = prices.get(month);
    if (close === undefined || month > calendarThrough.slice(0, 7)) break;
    const decision = decisions.get(month);
    months.push({ month, average: 100 - close, days: daysIn(month), meeting: decision && decision > date ? decision : undefined });
    closes.push(close);
  }

  const path: { date: string; effr: number; postDays: number }[] = [];
  let previous = startingEffr;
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
        ? (current.average * current.days - (realizedSum ?? 0) - (pre - knownDays) * startingEffr) / post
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

  const orderedPath = path.sort((a, b) => a.date.localeCompare(b.date));
  const contracts: Snapshot["contracts"] = [];
  const effective = latest?.effective_date ?? (decidedOn ? iso(new Date(atUtc(decidedOn).getTime() + dayMs)) : null);
  let fittedStart: number | null = startingEffr;
  for (const [index, month] of months.entries()) {
    const found = orderedPath.find((point) => point.date === month.meeting);
    if (month.meeting && (!found || found.effr < 0 || found.effr > 20)) fittedStart = null;
    const after = found?.postDays ?? 0;
    const fixed = index === 0 ? knownDays : 0;
    const realized = index === 0 ? realizedSum : 0;
    const oldDays = index === 0 && effective
      ? Math.max(0, Math.min(month.days, daysApart(first + "-01", effective)) - fixed) : 0;
    const oldSpread = startingEffr - fix.effr;
    const fittedSum = realized === null || fittedStart === null ? null
      : realized + (month.days - after - fixed) * fittedStart + after * (found?.effr ?? 0) - oldDays * oldSpread;
    const fitted = fittedSum === null ? null : fittedSum / month.days;
    contracts.push({
      month: month.month, close: closes[index],
      fittedAverage: fitted === null ? null : precision(fitted),
      residualBp: fitted === null ? null : precision((fitted - month.average) * 100),
    });
    if (found && fittedStart !== null) fittedStart = found.effr;
  }

  const baseline = midpointOf(target);
  let midpoint = baseline;
  let distribution = new Map([[0, 1]]);
  const meetings: Meeting[] = [];
  for (const point of orderedPath) {
    if (point.date > horizon) break;
    const next = baseline + point.effr - startingEffr;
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
        low: precision(target.low + steps * 0.25), high: precision(target.high + steps * 0.25), probability,
      })),
    });
    midpoint = next;
    distribution = combined;
  }
  const remaining = decisionDays.filter((meeting) => meeting > date && meeting <= horizon);
  return {
    date, fix, target: { low: target.low, high: target.high }, startingEffr: precision(startingEffr), meetings, contracts,
    complete: horizon <= calendarThrough && months.length === 13 && meetings.length === remaining.length,
    gold: prices.get("GC") ?? null,
  };
}

export function buildSnapshots(rows: MarketBar[], fixes: RateFix[], decision?: Decision) {
  const dates = new Map<string, Map<string, number>>();
  for (const { date, instrument, close } of rows) {
    if (!dates.has(date)) dates.set(date, new Map());
    dates.get(date)!.set(instrument, close);
  }
  const orderedFixes = [...fixes].sort((a, b) => a.date.localeCompare(b.date));
  return [...dates.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, prices]) => ({
    date,
    snapshot: project(date, orderedFixes, prices, decision),
  }));
}

export type ResearchHistory = ReturnType<typeof buildSnapshots>;

function compare(current: Snapshot, prior: Snapshot | null) {
  if (!prior) return null;
  for (const meeting of [...current.meetings].reverse()) {
    const old = prior.meetings.find((item) => item.date === meeting.date);
    if (old) return { date: meeting.date, bp: precision((meeting.midpoint - old.midpoint) * 100) };
  }
  return null;
}

function consecutiveSettlements(start: string, end: string, closed: ReadonlySet<string>) {
  for (let time = atUtc(start).getTime() + dayMs; time < atUtc(end).getTime(); time += dayMs) {
    if (settlementSession(iso(new Date(time)), closed)) return false;
  }
  return daysApart(start, end) <= 7;
}

export function goldPairs(
  history: ResearchHistory, index: number, closed: ReadonlySet<string>,
  announcedOn?: string,
) {
  const announcementDay = (date: string) => isDecisionDate(date) || date === announcedOn;
  const pairs: { date: string; goldDate: string; x: number; y: number }[] = [];
  for (let cursor = Math.max(1, index - 59); cursor <= index; cursor++) {
    const prior = history[cursor - 1].snapshot;
    const current = history[cursor].snapshot;
    if (!prior || !current || !consecutiveSettlements(prior.date, current.date, closed)) continue;
    const decision = announcementDay(current.date);
    // Use the first GC settlement after the announcement. Its return is reserved
    // for that decision-day ZQ move, so the next day's ZQ move is left unpaired.
    if (!decision && announcementDay(prior.date)) continue;
    const goldStart = decision ? current : prior;
    const goldEnd = decision ? (cursor < index ? history[cursor + 1].snapshot : null) : current;
    if (!goldStart.gold || !goldEnd?.gold || !consecutiveSettlements(goldStart.date, goldEnd.date, closed)) continue;
    const delta = compare(current, prior);
    if (!delta) continue;
    pairs.push({ date: current.date, goldDate: goldEnd.date, x: delta.bp / 10, y: Math.log(goldEnd.gold / goldStart.gold) * 100 });
  }
  return pairs;
}

export function calculateResearch(history: ResearchHistory, index: number, closed: ReadonlySet<string>, announcedOn?: string) {
  const current = history[index].snapshot!;
  const changes = goldPairs(history, index, closed, announcedOn);
  const n = changes.length;
  const meanX = changes.reduce((total, { x }) => total + x, 0) / n;
  const meanY = changes.reduce((total, { y }) => total + y, 0) / n;
  const variance = changes.reduce((total, { x }) => total + (x - meanX) ** 2, 0);
  const outcomeVariance = changes.reduce((total, { y }) => total + (y - meanY) ** 2, 0);
  const covariance = changes.reduce((total, { x, y }) => total + (x - meanX) * (y - meanY), 0);
  const beta = n >= 30 && variance > 1e-8 ? covariance / variance : null;
  let standardError: number | null = null;
  if (beta !== null) {
    let robustSum = 0;
    let estimated = true;
    for (const { x, y } of changes) {
      const centered = x - meanX;
      const residual = y - meanY - beta * centered;
      const remainingLeverage = 1 - 1 / n - centered ** 2 / variance;
      if (remainingLeverage <= 1e-8) {
        estimated = false;
        break;
      }
      robustSum += (centered * residual / remainingLeverage) ** 2;
    }
    if (estimated) standardError = Math.sqrt(robustSum) / variance;
  }
  const adjacent = (sessions: number) => {
    const prior = index - sessions;
    if (prior < 0) return null;
    for (let cursor = prior + 1; cursor <= index; cursor++) {
      if (!consecutiveSettlements(history[cursor - 1].date, history[cursor].date, closed)) return null;
    }
    return compare(current, history[prior].snapshot);
  };
  return {
    day: adjacent(1), week: adjacent(5), beta, standardError,
    rSquared: beta !== null && outcomeVariance > 1e-8
      ? Math.min(1, covariance ** 2 / (variance * outcomeVariance)) : null,
    pairs: n,
  };
}

export const scenarios = {
  easing: { label: "Easing with a pause", changes: [-0.18, -0.12, 0, -0.16, -0.03, 0, -0.10, -0.06] },
  hikes: { label: "Hikes, then a hold", changes: [0.20, 0.13, 0.07, 0, 0, -0.03, 0, 0] },
  flat: { label: "Flat with year-end funding pressure", changes: [0, 0, 0, 0, 0, 0, 0, 0] },
} as const;
export type Scenario = keyof typeof scenarios;

export function makeExample(scenario: Scenario = "easing") {
  const date = atUtc("2026-09-01");
  const rows: MarketBar[] = [];
  const fixes: RateFix[] = [];
  const startingEffr = 4.12;
  let gold = 2750;
  let session = 0;
  // Fixed historical endpoint, prior to the December decision. Each scenario
  // has its own fictional starting rate and contract history.
  for (; iso(date) <= "2026-12-08"; date.setUTCDate(date.getUTCDate() + 1)) {
    const day = iso(date);
    if (!settlementSession(day, exampleClosures)) continue;
    fixes.push({ date: day, effr: startingEffr, low: 4, high: 4.25 });
    const shock = scenario === "flat" ? 0 : Math.sin(session / 5) * 0.015 + Math.cos(session / 3) * 0.009;
    let projected = startingEffr;
    let step = 0;
    for (let offset = 0; offset <= 12; offset++) {
      const month = monthAt(day, offset);
      const decision = decisions.get(month);
      const before = decision && decision > day ? Number(decision.slice(-2)) : daysIn(month);
      const after = daysIn(month) - before;
      const change = after ? (scenarios[scenario].changes[step++] ?? 0) + shock : 0;
      const average = projected + (after / daysIn(month)) * change;
      // A temporary December money-market premium tests the diagnostic residual.
      const premium = month === "2026-12" ? (scenario === "flat" ? 0.018 : 0.007) : 0;
      rows.push({ date: day, instrument: month, close: precision(100 - average - premium) });
      projected += change;
    }
    gold *= 1 + 0.002 * Math.sin(session / 5) + 0.005 * Math.cos(session * 1.3);
    rows.push({ date: day, instrument: "GC", close: precision(gold) });
    session++;
  }
  return { rows, fixes };
}

export function rateAxis(values: number[]) {
  if (!values.length) return { domain: [0, 0.25], ticks: [0, 0.25] };
  const low = Math.floor(Math.min(...values) * 4);
  const high = Math.max(low + 1, Math.ceil(Math.max(...values) * 4));
  const stride = Math.ceil((high - low) / 5);
  const ticks = [];
  for (let step = low; step <= high; step += stride) ticks.push(step / 4);
  if (ticks.at(-1) !== high / 4) ticks.push(high / 4);
  return { domain: [low / 4, high / 4], ticks };
}
