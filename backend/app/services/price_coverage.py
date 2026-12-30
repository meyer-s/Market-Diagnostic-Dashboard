"""Rotate through exact NYSE and Nasdaq listings outside the fixed stock samples.

Only the private scheduler state knows the rotation order. Public records contain
coverage counts, never per-security prices or cross-batch breadth estimates.
"""
from __future__ import annotations

from datetime import date, timedelta
from hashlib import sha256
import logging
import re

from app.services import exchange_breadth as breadth, exchange_directory as directory
from app.services import listing_breadth as listing
from app.services.endpoint_response_cache import load_response_snapshot, store_response_snapshot

log = logging.getLogger(__name__)
BATCH = 384
CODES = ("N", "Q")
KEY = "price-coverage:v1:"
PUBLIC = KEY + "counts"


def _digest(value):
    return sha256(value.encode("utf-8")).hexdigest()


def register(state, roster, code, sample):
    """Append a verified directory day and retain only continuous identities."""
    day = roster["date"]
    stamp = roster["published"]
    if code not in CODES or not roster[code] or not stamp.startswith(day + "T"):
        raise ValueError("Invalid price coverage directory")
    excluded = _digest("|".join(sorted(sample)))
    if state and (state["code"] != code or state["excluded"] != excluded or day <= state["latest"]):
        raise ValueError("Out-of-order directory or changed coverage cohort")
    prior = state.get("pool", {})
    funds = set(roster["funds"])
    pool = {}
    for symbol, name in roster[code].items():
        if symbol in sample or not name or not re.fullmatch("[A-Z]{1,5}", symbol):
            continue
        kind = "ETF" if symbol in funds else "EQUITY"
        identity = _digest(kind + "|" + name)
        item = prior.get(symbol)
        if not item or item["id"] != identity:
            item = dict(id=identity, kind=kind, since=day, through="", attempted="")
        pool[symbol] = item
    start = (date.fromisoformat(day) - timedelta(days=364)).isoformat()
    dates = {d: v for d, v in state.get("dates", {}).items() if d >= start}
    dates[day] = dict(listed=len(roster[code]), eligible=len(pool), published=stamp, pairs=0, ranges=0)
    state.update(code=code, excluded=excluded, latest=day, pool=pool, dates=dates)


def _due(state, slot):
    if slot not in (1, 2):
        raise ValueError("Unknown collection window")
    return state.get("completed") != state["latest"] or state.get("slot", 1) < slot


def next_batch(state, *, slot=1):
    """Oldest attempt first. Ties use a stable order independent of prices."""
    if not _due(state, slot):
        return []
    pool = state["pool"]
    # A late retry may repair an earlier failure, but never re-request a
    # committed batch, including skipped symbols with no usable bar.
    eligible = [s for s in pool if pool[s]["attempted"] != state["latest"]]
    return sorted(eligible, key=lambda s: (pool[s]["attempted"], _digest("price-coverage-v1|" + s)))[:BATCH]


def apply_batch(state, histories, sessions, *, slot=1):
    """A successful identity can contribute at most once to any directory date."""
    day = state["latest"]
    if day != sessions[-1] or not _due(state, slot):
        raise ValueError("Unexpected or repeated coverage session")
    pool = state["pool"]
    selected = next_batch(state, slot=slot)
    if not set(histories).issubset(selected):
        raise ValueError("Price outside the requested batch")
    checked = {s: v for s, v in histories.items() if v.get("type") == pool[s]["kind"]}
    days = sorted(state["dates"].keys() & set(sessions))
    points = breadth.signals(state["code"], checked, sessions, days)
    # Validate all dates before advancing either the counts or the per-symbol cutoff.
    updated = {d: row.copy() for d, row in state["dates"].items()}
    seen = {}
    for d, readings in points.items():
        row = updated[d]
        for s, (_, _, high, low) in readings.items():
            item = pool[s]
            if d < item["since"] or d <= item["through"]:
                continue
            seen[s] = d
            row["pairs"] += 1
            row["ranges"] += int(high is not None and low is not None)
        if not 0 <= row["ranges"] <= row["pairs"] <= row["eligible"]:
            raise ValueError("Coverage exceeds eligible listings")
    if selected and day not in seen.values():
        raise ValueError("No verified additional price comparisons")
    for s in selected:
        pool[s]["attempted"] = day
        # Late bars after the last matched pair can be picked up on the next rotation.
        if s in seen:
            pool[s]["through"] = seen[s]
    state.update(completed=day, dates=updated, slot=slot)


def verify_roster(state, roster, members):
    """Bind a second pass to exactly the same directory and exclusions."""
    expected = {}
    register(expected, roster, state["code"], members)
    day = state["latest"]
    if (expected["latest"] != day or expected["excluded"] != state["excluded"]
            or expected["dates"][day]["published"] != state["dates"][day]["published"]
            or expected["dates"][day]["listed"] != state["dates"][day]["listed"]
            or expected["pool"].keys() != state["pool"].keys()
            or any(item["id"] != state["pool"][s]["id"] or item["kind"] != state["pool"][s]["kind"]
                   for s, item in expected["pool"].items())):
        raise ValueError("Directory or cohort changed between passes")


def summary(state):
    """Keep rotation state and security identifiers off the API read path."""
    return {"through": state["completed"], "dates": state["dates"]}


def _refresh_market(roster, code, members, sessions, prior, slot):
    key = KEY + code
    saved = load_response_snapshot(key)
    state = saved.payload if saved else {}
    if prior and (not state or state["completed"] < prior["through"]):
        raise ValueError("Missing or regressed rotation state")
    if state.get("completed") == roster["date"]:
        if not _due(state, slot):
            return state
        verify_roster(state, roster, members)
    else:
        register(state, roster, code, members)
    symbols = next_batch(state, slot=slot)
    histories = listing.daily_histories(code, symbols, funds=set(roster["funds"]))
    apply_batch(state, histories, sessions, slot=slot)
    store_response_snapshot(key, state)
    # Snapshot writes are best effort. Publish counts only for a durable pass.
    confirmed = load_response_snapshot(key)
    if not confirmed or confirmed.payload != state:
        raise RuntimeError("Rotation state was not saved")
    return state


def refresh_extra_prices(now):
    """Run under the existing listing job lock, after the sample refreshes."""
    current = load_response_snapshot(directory.ROSTER_KEY)
    if not current or "funds" not in current.payload:
        return
    roster = current.payload
    sessions = listing.history_sessions(now)
    if roster["date"] != sessions[-1]:
        return
    slot = 2 if now.astimezone(listing.ET).hour == 23 else 1
    prior = load_response_snapshot(PUBLIC)
    public = prior.payload if prior else {}
    for code in CODES:
        sample = load_response_snapshot(listing.snapshot_key(code))
        if not sample or sample.payload["last"] != sessions[-1]:
            continue
        market = directory.MARKETS[code]
        try:
            state = _refresh_market(roster, code, sample.payload["members"], sessions, public.get(market), slot)
            if public.get(market) != summary(state):
                public[market] = summary(state)
                store_response_snapshot(PUBLIC, public)
        except (listing.yf.exceptions.YFRateLimitError, RuntimeError) as exc:
            log.warning("Additional price checks paused (%s)", type(exc).__name__)
            return
        except Exception as exc:
            log.warning("Extra price check for %s withheld (%s)", market, type(exc).__name__)


def include_coverage(data):
    """Add disjoint counts to the coverage panel only. Never promote a total."""
    if not data["breadth"]:
        return
    saved = load_response_snapshot(PUBLIC)
    if not saved:
        return
    stamps = {d["date"]: d["published"] for d in data["directory"]}
    for row in data["breadth"]:
        day = row["date"]
        for code in CODES:
            market = directory.MARKETS[code]
            base = row.get(market)
            more = saved.payload.get(market, {})
            extra = more.get("dates", {}).get(day)
            if not base or not extra or extra.get("published") != stamps.get(day):
                continue
            through = more.get("through")
            n, eligible, pairs, ranges = (extra.get(k) for k in ("listed", "eligible", "pairs", "ranges"))
            if not (through in stamps and day <= through
                    and all(type(v) is int for v in (n, eligible, pairs, ranges))
                    and 0 <= ranges <= pairs <= eligible <= n == base["listed"]
                    and base["pairs"] + eligible <= n):
                continue
            base.update(pairs=base["pairs"] + pairs, ranges=base["ranges"] + ranges,
                        additional_pairs=pairs, additional_ranges=ranges, checked_through=through)
