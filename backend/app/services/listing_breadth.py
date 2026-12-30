"""Daily estimates for a fixed sample of listed stocks. Never exchange totals."""
from __future__ import annotations

import csv
import io
import logging
import re
import time
from collections import Counter
from datetime import datetime, timedelta, timezone
from hashlib import sha256

import requests
import yfinance as yf

from app.services.endpoint_response_cache import load_response_snapshot, store_response_snapshot
from app.services.exchange_reports import completed_sessions
from app.services.freshness import ET
from app.services.scheduler_lock import scheduler_job_lock

log = logging.getLogger(__name__)
MARKETS = {"N": ("NYQ",), "A": ("ASE",), "Q": ("NMS", "NGM", "NCM")}
LIMIT = 256
LOOKBACK = 252
KEY = "listing-sample:v1:"
BASE = "https://www.nasdaqtrader.com/dynamic/SymDir/"


def directory(contents):
    """Restrict membership to identifiable common and ordinary share lines."""
    listed = {market: {} for market in MARKETS}
    for file, text in contents.items():
        nasdaq = file == "nasdaqlisted"
        field = "Symbol" if nasdaq else "ACT Symbol"
        rows = csv.DictReader(io.StringIO(text), delimiter="|")
        for row in rows:
            if row.get("Test Issue") != "N" or row.get("ETF") != "N":
                continue
            market = "Q" if nasdaq else row["Exchange"]
            symbol = row[field]
            if market not in listed or not re.fullmatch("[A-Z]{1,5}", symbol):
                continue
            name = row["Security Name"]
            if not re.search(r"\b(common (stock|shares?)|ordinary shares?)\b", name, re.I):
                continue
            if re.search(r"\b(warrants?|rights?|units?|preferred|depositary|notes?|bonds?|debentures?|ETF|ETN)\b", name, re.I):
                continue
            if symbol in listed[market]:
                raise ValueError("Duplicate listing")
            listed[market][symbol] = name
    if not all(listed.values()):
        raise ValueError("Incomplete exchange directory")
    return listed


def select_members(names):
    """Select independently of price, turnover, returns and available history."""
    return {s: names[s] for s in sorted(names, key=lambda s: sha256(("breadth-v1|" + s).encode()).digest())[:LIMIT]}


def _price(raw):
    if isinstance(raw, bool):
        raise ValueError("Invalid price")
    n = round(float(raw), 6)
    if not 0 < n < 10_000_000:
        raise ValueError("Invalid price")
    return n


def bar(row):
    try:
        price, high, low = (_price(row[k]) for k in ("Close", "High", "Low"))
        if isinstance(row["Volume"], bool):
            return None
        volume = float(row["Volume"])
        if not (low <= price <= high and low <= _price(row["Open"]) <= high
                and volume.is_integer() and 0 < volume <= 1e11):
            return None
        return price, high, low, int(volume)
    except (TypeError, ValueError, KeyError, OverflowError):
        return None


def _push(queue, index, value, sign):
    """Maintain just the candidates for the next trailing maximum or minimum."""
    while queue and sign * queue[-1][1] <= sign * value:
        queue.pop()
    queue.append([index, value])


def advance(state, index, point, totals):
    """Count a stock only when the previous completed session also traded."""
    close, high, low, volume = point
    consecutive = state.get("last") == index - 1
    if not consecutive:
        state.update(maxima=[], minima=[], first=index)
    for queue in (state["maxima"], state["minima"]):
        while queue and queue[0][0] < index - LOOKBACK:
            queue.pop(0)
    if consecutive:
        side = "up" if close > state["close"] else "down" if close < state["close"] else "flat"
        totals[side] += 1
        totals[side + "_volume"] += volume
        if index - state["first"] >= LOOKBACK:
            totals["range_count"] += 1
            totals["highs"] += int(high > state["maxima"][0][1])
            totals["lows"] += int(low < state["minima"][0][1])
    _push(state["maxima"], index, high, 1)
    _push(state["minima"], index, low, -1)
    state.update(last=index, close=close)


def summarize(day, totals, size):
    compared = totals["up"] + totals["down"] + totals["flat"]
    if size < 50 or compared < size * 0.60:
        return None
    row = {key: totals[key] for key in ("up", "down", "flat", "up_volume", "down_volume", "flat_volume", "range_count")}
    enough = totals["range_count"] >= max(50, size * 0.4)
    return dict(row, date=day, compared=compared, highs=totals["highs"] if enough else None,
                lows=totals["lows"] if enough else None)


def reconstruct(market, names, histories, sessions, selected):
    """Bootstrap off the request path from identity-checked daily OHLCV."""
    members = select_members(names)
    prepared = {}
    for symbol in members:
        item = histories.get(symbol, {})
        if item.get("symbol") != symbol or item.get("exchange") not in MARKETS[market]:
            continue
        bars = item.get("bars", {})
        points = [bar(bars[day]) if day in bars else None for day in sessions]
        if any(points):
            prepared[symbol] = points
    repeats = Counter(tuple(series) for series in prepared.values())
    totals = [Counter() for _ in sessions]
    for points in prepared.values():
        if repeats[tuple(points)] != 1:
            continue
        state = {}
        for index, point in enumerate(points):
            if point:
                advance(state, index, point, totals[index])
    rows = [summarize(day, counts, len(members)) for day, counts in zip(sessions, totals)]
    history = [row for row in rows if row and row["date"] >= (selected - timedelta(days=364)).isoformat()]
    if len(history) < 20 or history[-1]["date"] != sessions[-1]:
        raise ValueError("Insufficient sample history")
    return dict(market=market, selected=selected.isoformat(), eligible=len(names), members=members,
                history=history, last=sessions[-1])


def _listings():
    files = {}
    for file in ("nasdaqlisted", "otherlisted"):
        response = requests.get(BASE + file + ".txt", timeout=(3, 8))
        response.raise_for_status()
        files[file] = response.text
    return directory(files)


def history_sessions(now):
    from exchange_calendars import get_calendar
    end = now.astimezone(ET).date()
    calendar = get_calendar("XNYS", start=end - timedelta(days=780), end=end)
    return [day.date().isoformat() for day, close in calendar.closes.items() if close <= now][-502:]


def daily_histories(market, symbols, *, funds=frozenset()):
    histories = {}
    failures = 0
    for symbol in symbols:
        try:
            provider = yf.Ticker(symbol)
            frame = provider.history(period="2y", interval="1d", auto_adjust=False, actions=True,
                                     timeout=8, raise_errors=True)
            metadata = provider._price_history._history_metadata
            expected_type = "ETF" if symbol in funds else "EQUITY"
            if (frame.empty or frame.index.tz is None or frame.index.has_duplicates
                    or not frame.index.is_monotonic_increasing or metadata.get("symbol") != symbol
                    or metadata.get("exchangeName") not in MARKETS[market]
                    or metadata.get("instrumentType") != expected_type or metadata.get("currency") != "USD"
                    or metadata.get("exchangeTimezoneName") != "America/New_York"):
                continue
            frame.index = frame.index.tz_convert(ET).strftime("%Y-%m-%d")
            if frame.index.has_duplicates:
                continue
            failures = 0
            histories[symbol] = dict(symbol=symbol, exchange=metadata["exchangeName"], type=expected_type,
                                     bars=frame.to_dict(orient="index"))
        except yf.exceptions.YFRateLimitError:
            raise
        except Exception:
            failures += 1
            if failures >= 6:
                raise RuntimeError("Daily history provider unavailable")
        finally:
            time.sleep(1)
    return histories


def collect(market, saved, listings, now, histories=None):
    """Use one daily feed across the lookback, including split adjustments."""
    members = saved["members"]
    histories = {} if histories is None else histories
    histories.update(daily_histories(market, [s for s, name in members.items() if listings.get(s) == name]))
    fresh = reconstruct(market, members, histories, history_sessions(now), now.astimezone(ET).date())
    fresh.update(eligible=saved["eligible"], selected=saved["selected"])
    start = completed_sessions(now)[0]
    old = [row for row in saved["history"] if row["date"] >= start]
    fresh["history"] = old + [r for r in fresh["history"] if r["date"] > saved["last"]]
    return fresh


def snapshot_key(market):
    # Separate namespaces keep a successful market from evicting a delayed one.
    return KEY + market + ":daily"


def refresh_listing_breadth(*, bootstrap=False):
    """One throttled pass after the close. A second attempt skips published markets."""
    from app.services.exchange_breadth import pending, record

    now = datetime.now(timezone.utc)
    with scheduler_job_lock("listing_breadth") as locked:
        if not locked:
            return
        sessions = completed_sessions(now)
        today = now.astimezone(ET).date().isoformat()
        if sessions[-1] != today and not bootstrap:
            return
        listings = None
        for market in MARKETS:
            key = snapshot_key(market)
            saved = load_response_snapshot(key)
            published = bool(saved and saved.payload["last"] >= sessions[-1])
            if saved and (bootstrap or (published and not pending(market, sessions[-1]))):
                continue
            if not saved and not bootstrap:
                continue
            if listings is None:
                listings = _listings()
            names = listings[market]
            prior = saved.payload if saved else dict(members=select_members(names), eligible=len(names),
                                                     selected=today, history=[], last="")
            try:
                histories = {}
                if published:
                    # Recheck a late directory without replacing the published sample.
                    symbols = [s for s, n in prior["members"].items() if names.get(s) == n]
                    histories = daily_histories(market, symbols)
                else:
                    updated = collect(market, prior, names, now, histories)
                    store_response_snapshot(key, updated)
                record(market, {s: n.strip() for s, n in prior["members"].items()},
                       histories, history_sessions(now))
            except (yf.exceptions.YFRateLimitError, RuntimeError) as exc:
                log.warning("Listing samples paused (%s)", type(exc).__name__)
                return
            except Exception as exc:
                log.warning("Listing sample %s unavailable (%s)", market, type(exc).__name__)

        # Always finish the existing samples before using the remaining request budget.
        if not bootstrap:
            from app.services.price_coverage import refresh_extra_prices
            refresh_extra_prices(now)


def sample_view(days, now=None):
    sessions = completed_sessions(now or datetime.now(timezone.utc), days)
    markets = {}
    for market in MARKETS:
        saved = load_response_snapshot(snapshot_key(market))
        if not saved:
            continue
        item = saved.payload
        history = [r for r in item["history"] if r["date"] in sessions]
        if not history:
            continue
        markets[market] = dict(selected=item["selected"], size=len(item["members"]), eligible=item["eligible"],
                               history=history, lag=len(sessions) - 1 - sessions.index(history[-1]["date"]))
    return {"window_days": days, "sessions": sessions, "markets": markets}


if __name__ == "__main__":
    refresh_listing_breadth(bootstrap=True)
