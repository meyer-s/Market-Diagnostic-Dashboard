"""Audit daily OHLCV against each session's full listing directory.

The denominator is never derived from available prices. Only coverage counts
survive an incomplete pass. No listing-level records leave the scheduler.
"""
from __future__ import annotations

from collections import Counter
import re
from datetime import date, timedelta

from app.services import exchange_directory as directory
from app.services.endpoint_response_cache import load_response_snapshot, store_response_snapshot
from app.services.listing_breadth import MARKETS, advance, bar, daily_histories

KEY = "exchange-breadth:v1:daily"
DIRECTION = ("advancing", "declining", "volume_advancing", "volume_declining", "volume_unchanged")
RECORDS = ("new_highs", "new_lows")


def signals(code, histories, sessions, days):
    """Evaluate only completed sessions supplied by the exchange calendar."""
    if len(sessions) < 2 or sessions != sorted(set(sessions)) or not set(days).issubset(sessions):
        raise ValueError("Expected ordered, unique trading sessions")
    output = {day: {} for day in days}
    prepared = {}
    for symbol, item in histories.items():
        if (item.get("symbol") != symbol or item.get("source", symbol) != symbol
                or item.get("exchange") not in MARKETS[code]):
            continue
        bars = item.get("bars", {})
        points = tuple(bar(bars[d]) if d in bars else None for d in sessions)
        if any(points):
            prepared[symbol] = points
    # A provider returning one instrument for several tickers is ambiguous.
    copies = Counter(prepared.values())
    for symbol, points in prepared.items():
        if copies[points] != 1:
            continue
        state = {}
        for i, point in enumerate(points):
            if point is None:
                continue
            counts = Counter()
            advance(state, i, point, counts)
            day = sessions[i]
            if day not in output or not counts["up"] + counts["down"] + counts["flat"]:
                continue
            side = next(k for k in ("up", "down", "flat") if counts[k])
            high = low = None
            if counts["range_count"]:
                high, low = counts["highs"], counts["lows"]
            output[day][symbol] = (side, point[3], high, low)
    return output


def audit(roster, names, observed):
    """Match at-date symbols AND security descriptions, including non-common issues."""
    if not roster:
        raise ValueError("Missing listing population")
    totals = Counter()
    for symbol, name in roster.items():
        if not name or names.get(symbol) != name or symbol not in observed:
            continue
        side, shares, high, low = observed[symbol]
        totals[side] += 1
        totals[side + "_volume"] += shares
        if high is not None and low is not None:
            totals["ranges"] += 1
            totals["highs"] += high
            totals["lows"] += low
    pairs = totals["up"] + totals["down"] + totals["flat"]
    n = len(roster)
    row = dict(listed=n, pairs=pairs, ranges=totals["ranges"])
    if pairs == n:
        row.update(advancing=totals["up"], declining=totals["down"], volume_advancing=totals["up_volume"],
                   volume_declining=totals["down_volume"], volume_unchanged=totals["flat_volume"])
    if totals["ranges"] == n:
        row.update(new_highs=totals["highs"], new_lows=totals["lows"])
    return row


def pending(code, day):
    """A late directory can arrive between the first run and the retry."""
    current = load_response_snapshot(directory.ROSTER_KEY)
    if not current or current.payload.get("date") != day:
        return False
    saved = load_response_snapshot(KEY)
    return not saved or directory.MARKETS[code] not in saved.payload.get(day, {})


def record(code, names, histories, sessions):
    """Called under the listing job lock. A missed directory leaves a gap."""
    day = sessions[-1]
    current = load_response_snapshot(directory.ROSTER_KEY)
    if not current or current.payload["date"] != day:
        return
    roster = current.payload[code]
    # American fits in a small supplemental pass. Never guess class/warrant
    # aliases or make unbounded requests for the much larger listing markets.
    if code == "A":
        extra = [s for s in roster if s not in names and re.fullmatch("[A-Z]{1,5}", s)]
        if len(extra) <= 80:
            names = {**names, **{s: roster[s] for s in extra}}
            histories = {**histories, **daily_histories(code, extra)}
    values = signals(code, histories, sessions, [day])[day]
    row = audit(roster, names, values)
    saved = load_response_snapshot(KEY)
    start = (date.fromisoformat(day) - timedelta(days=364)).isoformat()
    history = {d: v for d, v in saved.payload.items() if d >= start} if saved else {}
    existing = history.setdefault(day, {})
    market = directory.MARKETS[code]
    if market in existing:
        return
    existing[market] = row
    store_response_snapshot(KEY, history)


def _valid(n):
    return type(n) is int and 0 <= n <= 10**13


def verified(row, listed, tape):
    """Validate again on read. Never fill a gap from a tape or a different session."""
    if not isinstance(row, dict):
        return None
    n, pairs, ranges = (row.get(k) for k in ("listed", "pairs", "ranges"))
    if not (all(_valid(x) for x in (n, pairs, ranges)) and ranges <= pairs <= n == listed and n):
        return None
    out = dict(listed=n, pairs=pairs, ranges=ranges, **dict.fromkeys(DIRECTION + RECORDS))
    if pairs == n and all(_valid(row.get(k)) for k in DIRECTION):
        adv, dec, up, down, flat = (row[k] for k in DIRECTION)
        if (adv + dec <= n and (adv == 0) == (up == 0) and (dec == 0) == (down == 0)
                and (adv + dec == n) == (flat == 0) and up >= adv and down >= dec
                and flat >= n - adv - dec and (tape is None or up + down + flat == tape)):
            out.update({k: row[k] for k in DIRECTION})
    # An outside day can set both records. Check the counts independently.
    if ranges == n and all(_valid(row.get(k)) and row[k] <= n for k in RECORDS):
        out.update({k: row[k] for k in RECORDS})
    return out


def history_view(data):
    saved = load_response_snapshot(KEY)
    if not saved:
        return []
    tapes = {r["date"]: r for r in data["consolidated"]}
    rows = []
    for entry in data["directory"]:
        day = entry["date"]
        markets = saved.payload.get(day, {})
        item = {}
        for market in directory.MARKETS.values():
            tape = tapes.get(day, {}).get(market, {}).get("shares")
            # Tape B pools multiple listing exchanges. It cannot check American.
            if market != "american" and tape is None:
                tape = -1
            value = verified(markets.get(market), entry[market]["issues"], tape)
            if value:
                item[market] = value
        if item:
            rows.append(dict(date=day, **item))
    return rows
