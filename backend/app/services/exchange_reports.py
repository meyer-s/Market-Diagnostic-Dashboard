"""Published exchange histories. No provider traffic in request handlers."""
import csv
from datetime import date, datetime, timedelta, timezone
import io
import logging
import re
from math import isfinite

import requests

from app.services.endpoint_response_cache import load_response_snapshot, store_response_snapshot
from app.services.freshness import ET, _sessions

log = logging.getLogger(__name__)
KEY = "reported-exchange-history:v1"
CBOE = "https://cdn.cboe.com/resources/us/equities/market-statistics/historical-market-volume/market_history_{}.csv"
NASDAQ = "https://www.nasdaqtrader.com/dynamic/dailyfiles/daily{}.csv"
VENUES = {"NYSE American (A)": "american", "NYSE (N)": "nyse", "NASDAQ (Q)": "nasdaq"}
# A gross discrepancy calls the whole Nasdaq row into question. Tape C
# covers Nasdaq listings across venues, not executions on Nasdaq alone.
MAX_DIFFERENCE = 0.02
# Cboe participant codes observed across the daily and monthly files. Include
# all three FINRA reporting facilities, even when a venue has no executions.
_CENTERS = frozenset("A B C DB DN DQ G H J K L M N P Q U V X Y Z".split())


def _centers(day):
    expected = _CENTERS
    if day < "2025-10-14":
        expected = expected - {"G"}
    if day >= "2026-07-10":
        expected = expected | {"F"}
    return expected


def completed_sessions(now, days=365):
    dates, closes = _sessions(now.year)
    end = now.astimezone(ET).date()
    start = end - timedelta(days=days - 1)
    return [day.isoformat() for day, close in zip(dates, closes) if day >= start and close <= now]


def _rows(content, required):
    if not content or len(content) > 3_000_000:
        raise ValueError("Unexpected exchange report size")
    reader = csv.DictReader(io.StringIO(content.decode("utf-8-sig")), strict=True)
    fields = reader.fieldnames or []
    if len(fields) != len(set(fields)) or not required.issubset(fields):
        raise ValueError("Unexpected exchange columns")
    for row in reader:
        if None in row or None in row.values():
            raise ValueError("Truncated exchange report")
        yield row


def _number(value, *, whole=True):
    n = float(value)
    if not isfinite(n) or not 0 <= n < 1e13 or (whole and not n.is_integer()):
        raise ValueError("Invalid exchange count")
    return int(n) if whole else n


def parse_venues(content, year, sessions):
    columns = {"Day", "Market Participant"}
    for field in ("Shares", "Trade Count"):
        columns.update(f"{prefix} {field}" for prefix in ("Tape A", "Tape B", "Tape C", "Total"))
    seen = set()
    centers = {}
    consolidated = {}
    dates = {}
    for row in _rows(content, columns):
        day, name = row["Day"], row["Market Participant"]
        if date.fromisoformat(day).year != year or not name or (day, name) in seen:
            raise ValueError("Ambiguous Cboe date or venue")
        seen.add((day, name))
        if day not in sessions:
            continue
        values = dates.setdefault(day, {"tape_shares": 0, "tape_trades": 0})
        key = VENUES.get(name)
        match = re.search(r"\(([A-Z]+)\)$", name)
        code = match[1] if match else None
        centers.setdefault(day, []).append(code)
        tapes = consolidated.setdefault(day, {m: {"shares": 0, "trades": 0} for m in ("nyse", "nasdaq")})
        for field, target in (("Shares", "tape_shares"), ("Trade Count", "tape_trades")):
            # Off-exchange reporting facilities can report fractional shares.
            whole = bool(key) or field == "Trade Count"
            parts = [_number(row[f"Tape {tape} {field}"], whole=whole) for tape in "ABC"]
            total = _number(row[f"Total {field}"], whole=whole)
            if abs(sum(parts) - total) > (0 if whole else 0.00001):
                raise ValueError("Cboe tape totals disagree")
            values[target] += parts[2]
            # The monthly file sums each center's daily whole shares.
            # Tape B pools several primary listings and cannot isolate American.
            metric = "shares" if field == "Shares" else "trades"
            for market, n in (("nyse", parts[0]), ("nasdaq", parts[2])):
                tapes[market][metric] += int(n)
            if key and field == "Shares" and total:
                values[key] = total
    for day, codes in centers.items():
        if (len(codes) == len(set(codes)) and set(codes) == _centers(day)
                and all(v > 0 for tape in consolidated[day].values() for v in tape.values())):
            dates[day]["consolidated"] = consolidated[day]
    return {day: values for day, values in dates.items()
            if all(key in values for key in VENUES.values()) and values["tape_shares"] and values["tape_trades"]}


def parse_nasdaq(content, year, sessions, venues):
    columns = {"Date", "Advances", "Declines", "Unchanged", "Volume", "NasdaqTrades"}
    rows = {}
    for raw in _rows(content, columns):
        stamp = datetime.strptime(raw["Date"].split()[0], "%m/%d/%Y")
        day = stamp.date().isoformat()
        if stamp.year != year or day in rows:
            raise ValueError("Ambiguous Nasdaq date")
        if day not in sessions:
            continue
        tape = venues.get(day)
        if not tape:
            rows[day] = {"gap": "no_comparison"}
            continue
        try:
            adv, dec, flat, shares, trades = (_number(raw[key]) for key in (
                "Advances", "Declines", "Unchanged", "Volume", "NasdaqTrades"))
            if not 0 < adv + dec <= adv + dec + flat <= 100_000:
                raise ValueError("Invalid Nasdaq issue counts")
        except ValueError:
            rows[day] = {"gap": "counts_missing"}
            continue
        if (abs(shares - tape["tape_shares"]) > MAX_DIFFERENCE * tape["tape_shares"]
                or abs(trades - tape["tape_trades"]) > MAX_DIFFERENCE * tape["tape_trades"]):
            rows[day] = {"gap": "volume_mismatch"}
            continue
        rows[day] = {"advancing": adv, "declining": dec, "unchanged": flat}
    return rows


def _download(url):
    with requests.get(url, timeout=(3, 8), stream=True, allow_redirects=False) as response:
        if response.status_code != 200:
            raise ValueError("Exchange report unavailable")
        return response.raw.read(3_000_001, decode_content=True)


def collect(now, previous=None):
    """Retain the previous year's Nasdaq rows when its annual URL retires."""
    sessions = set(completed_sessions(now))
    previous = previous or {}
    updated = {}
    for year in sorted({int(day[:4]) for day in sessions}):
        year_key = str(year)
        prior = previous.get(year_key, {})
        current = dict(prior)
        prior_tapes = {d for d, row in prior.get("venues", {}).items()
                       if d in sessions and "consolidated" in row}
        if year < now.astimezone(ET).year and prior.get("closed") and prior_tapes:
            updated[year_key] = prior
            continue
        try:
            volumes = parse_venues(_download(CBOE.format(year)), year, sessions)
            if not volumes or not set(prior.get("venues", {})).intersection(sessions).issubset(volumes):
                raise ValueError("Venue dates regressed")
            if any("consolidated" not in volumes[d] for d in prior_tapes):
                raise ValueError("Consolidated coverage regressed")
            current["venues"] = volumes
            current["venue_check"] = now.isoformat()
        except Exception as exc:
            log.warning("Cboe history retained for %s (%s)", year, type(exc).__name__)
            if prior:
                updated[year_key] = prior
            continue
        try:
            counts = parse_nasdaq(_download(NASDAQ.format(year)), year, sessions, volumes)
            if not counts or not set(prior.get("issues", {})).intersection(sessions).issubset(counts):
                raise ValueError("Nasdaq dates regressed")
            current["issues"] = counts
            current["issue_check"] = now.isoformat()
        except Exception as exc:
            log.warning("Nasdaq history retained for %s (%s)", year, type(exc).__name__)
        if year < now.astimezone(ET).year and now.astimezone(ET).timetuple().tm_yday > 7:
            current["closed"] = True
        updated[year_key] = current
    return updated


def refresh_exchange_reports():
    now = datetime.now(timezone.utc)
    saved = load_response_snapshot(KEY)
    previous = saved.payload if saved else None
    updated = collect(now, previous)
    if updated and updated != previous:
        store_response_snapshot(KEY, updated)


def history_view(reports, now, days):
    """Report actual dates, not HTTP request times. Keep gaps visible."""
    sessions = completed_sessions(now, days)
    output = {"consolidated": []}
    for field, checked in (("venues", "venue_check"), ("issues", "issue_check")):
        rows = []
        for day in sessions:
            year = reports.get(day[:4], {})
            value = year.get(field, {}).get(day)
            if not value:
                continue
            if field == "venues":
                if "consolidated" in value:
                    output["consolidated"].append({"date": day, **value["consolidated"]})
                value = {name: value[name] for name in VENUES.values()}
            rows.append({"date": day, **value})
        valid = [row for row in rows if "gap" not in row]
        latest = valid[-1]["date"] if valid else None
        latest_check = reports[latest[:4]][checked] if latest else None
        output[field] = {
            "history": rows, "latest": latest, "checked_at": latest_check,
            "sessions_behind": len(sessions) - 1 - sessions.index(latest) if latest else None,
            "stale": not latest or (now.astimezone(ET).date() - date.fromisoformat(latest)).days > 7,
        }
    return {**output, "sessions": sessions, "window_days": days}


def reported_history(days):
    saved = load_response_snapshot(KEY)
    return history_view(saved.payload if saved else {}, datetime.now(timezone.utc), days)
