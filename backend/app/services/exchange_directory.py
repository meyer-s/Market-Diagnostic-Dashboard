"""Cross-check the complete post-close listing directories, never a current-list backfill."""
from __future__ import annotations

import csv
from datetime import datetime, timedelta, timezone
import io
import logging
import re

from app.services.endpoint_response_cache import load_response_snapshot, store_response_snapshot
from app.services.exchange_reports import _download, completed_sessions
from app.services.freshness import ET
from app.services.scheduler_lock import scheduler_job_lock

KEY = "exchange-directory:v1:daily"
ROSTER_KEY = "exchange-roster:v1:latest"
FILES = ("nasdaqlisted", "otherlisted", "nasdaqtraded")
SOURCE = "https://www.nasdaqtrader.com/dynamic/SymDir/{}.txt"
MARKETS = {"N": "nyse", "A": "american", "Q": "nasdaq"}
log = logging.getLogger(__name__)


def _file(name, raw):
    rows = csv.reader(io.StringIO(raw.decode("utf-8-sig")), delimiter="|", strict=True)
    fields = next(rows, [])
    listed = name == "nasdaqlisted"
    ticker = "ACT Symbol" if name == "otherlisted" else "Symbol"
    exchange = "Listing Exchange" if name == "nasdaqtraded" else "Exchange"
    required = {ticker, "Test Issue", "ETF"}
    if not listed:
        required.add(exchange)
    if len(set(fields)) != len(fields) or not required.issubset(fields):
        raise ValueError("Missing or ambiguous directory fields")
    stamp = None
    issues = {}
    for values in rows:
        if not values or stamp:
            raise ValueError("Unexpected directory trailer")
        if values[0].startswith("File Creation Time:"):
            match = re.fullmatch(r"File Creation Time: (\d{10}:\d{2})", values[0])
            if not match or any(values[1:]):
                raise ValueError("Invalid directory publication time")
            stamp = datetime.strptime(match[1], "%m%d%Y%H:%M").replace(tzinfo=ET)
            continue
        if len(values) != len(fields):
            raise ValueError("Incomplete listing record")
        row = dict(zip(fields, values))
        if row["Test Issue"] not in ("Y", "N"):
            raise ValueError("Unknown test status")
        if row["Test Issue"] == "Y":
            continue
        symbol = row[ticker].strip()
        market = "Q" if listed else row[exchange]
        if (not symbol or symbol in issues or not market or row["ETF"] not in ("Y", "N")
                or (market == "Q" and name == "otherlisted")):
            raise ValueError("Invalid or duplicate listing")
        issues[symbol] = (market, row["ETF"] == "Y")
    if not stamp or not issues:
        raise ValueError("Missing publication time or listings")
    return stamp, issues


def directory_row(files, day, now):
    """Match every non-test symbol and verify the three target markets and ETF flags."""
    parts = [_file(name, files[name]) for name in FILES]
    stamps = [item[0] for item in parts]
    if (any(t.date().isoformat() != day or t.hour < 16 or t > now for t in stamps)
            or max(stamps) - min(stamps) > timedelta(minutes=15)):
        raise ValueError("Directories do not cover the same completed trading day")
    nasdaq, other, combined = (item[1] for item in parts)
    def relevant(directory):
        return {s: pair for s, pair in directory.items() if pair[0] in MARKETS}

    # Some non-target exchanges have different codes across these files.
    if (nasdaq.keys() & other.keys() or nasdaq.keys() | other.keys() != combined.keys()
            or relevant(nasdaq | other) != relevant(combined)):
        raise ValueError("Published symbol directories disagree")
    row = {"date": day, "published": max(stamps).isoformat()}
    for code, market in MARKETS.items():
        flags = [etf for listing, etf in combined.values() if listing == code]
        if not flags:
            raise ValueError("Missing listing exchange")
        row[market] = {"issues": len(flags), "etfs": sum(flags)}
    return row


def roster(files, row):
    """Use only with the same files already cross-checked by directory_row."""
    groups = {code: {} for code in MARKETS}
    funds = []
    text = files["nasdaqtraded"].decode("utf-8-sig")
    for item in csv.DictReader(io.StringIO(text), delimiter="|"):
        code = item.get("Listing Exchange")
        if item.get("Test Issue") == "N" and code in groups:
            name = (item.get("Security Name") or "").strip()
            if not name:
                return None
            symbol = item["Symbol"].strip()
            groups[code][symbol] = name
            if item["ETF"] == "Y":
                funds.append(symbol)
    if any(len(groups[c]) != row[m]["issues"] for c, m in MARKETS.items()):
        return None
    return dict(date=row["date"], published=row["published"], funds=funds, **groups)


def refresh_exchange_directory():
    now = datetime.now(timezone.utc)
    day = now.astimezone(ET).date().isoformat()
    sessions = completed_sessions(now)
    if sessions[-1] != day:
        return
    with scheduler_job_lock("exchange_directory") as acquired:
        if not acquired:
            return
        saved = load_response_snapshot(KEY)
        history = saved.payload if saved else {}
        if day in history:
            return
        files = {name: _download(SOURCE.format(name)) for name in FILES}
        row = directory_row(files, day, datetime.now(timezone.utc))
        previous = {d: history[d] for d in sessions if d in history}
        if previous:
            last = previous[max(previous)]
            if any(abs(row[m]["issues"] / last[m]["issues"] - 1) > .10 for m in MARKETS.values()):
                log.warning("Directory size changed by over 10 percent. Retained earlier observations.")
                return
        current = roster(files, row)
        if current:
            store_response_snapshot(ROSTER_KEY, current)
        store_response_snapshot(KEY, {**previous, day: row})


def directory_history(sessions):
    saved = load_response_snapshot(KEY)
    return [saved.payload[d] for d in sessions if saved and d in saved.payload]
