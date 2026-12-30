"""Compare original daily observations with prior-session references, without rescoring."""
import csv
import io
import logging
import math
from datetime import date, datetime, timedelta

import pandas as pd
import requests

from app.models.endpoint_response_snapshot import EndpointResponseSnapshot
from app.services.endpoint_response_cache import load_response_snapshot, store_response_snapshot
from app.services.freshness import ET, _sessions
from app.services.ingestion.yahoo_client import duplicate_histories, symbol_history

logger = logging.getLogger(__name__)
CACHE_KEY = "close-review:v1:daily"
CBOE = "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv"
TOLERANCE = {"VIX": 0.005, "SPY": 0.005, "BREADTH_HEALTH": 0.000005}
# Earlier RSP/SPY history uses a different dividend adjustment vintage.
# Its original as-of inputs are unknown. Avoid treating that break as a price error.
BREADTH_START = "2026-03-20"


def _vix(text, start, today):
    reader = csv.DictReader(io.StringIO(text))
    if reader.fieldnames != ["DATE", "OPEN", "HIGH", "LOW", "CLOSE"]:
        raise ValueError("Unexpected Cboe format")
    result = {}
    for row in reader:
        day = datetime.strptime(row["DATE"], "%m/%d/%Y").date()
        if not start <= day < today:
            continue
        low, close, high = (float(row[key]) for key in ("LOW", "CLOSE", "HIGH"))
        if not 0 < low <= close <= high < math.inf or day.isoformat() in result:
            raise ValueError("Invalid Cboe observation")
        result[day.isoformat()] = [close]
    return result


def _fetch_vix(start, today):
    with requests.get(CBOE, stream=True, timeout=(4, 10)) as response:
        response.raise_for_status()
        body = bytearray()
        for chunk in response.iter_content(65536):
            body.extend(chunk)
            if len(body) > 2_000_000:
                raise ValueError("Unexpected Cboe file size")
    return {"VIX": _vix(body.decode("utf-8-sig"), start, today)}


def _etfs(start, today):
    warmup = start - timedelta(days=510)
    sessions = sorted({d.isoformat() for year in range(today.year, warmup.year - 1, -2)
                       for d in _sessions(year)[0] if warmup <= d < today})
    frames = {}
    for symbol in ("SPY", "RSP"):
        data = symbol_history(symbol, auto_adjust=False, interval="1d", timeout=10,
                              start=warmup.isoformat(), end=today.isoformat())
        frame = data[["Close", "Adj Close"]].astype(float).copy()
        frame.index = frame.index.strftime("%Y-%m-%d")
        if frame.index.has_duplicates or not frame.index.is_monotonic_increasing:
            raise ValueError("Ambiguous ETF dates")
        frames[symbol] = frame.where((frame > 0) & (frame < math.inf)).reindex(sessions)
    if duplicate_histories({symbol: frame["Close"].dropna() for symbol, frame in frames.items()}):
        raise ValueError("Duplicate ETF histories")
    spy, rsp = frames["SPY"], frames["RSP"]
    prices = spy["Adj Close"]
    # A missing close invalidates the EMA until a new warmup has completed.
    ema = prices.groupby(prices.isna().cumsum()).transform(
        lambda p: p.ewm(span=50, adjust=False, min_periods=300).mean()
    )
    gaps = ((prices / ema - 1) * 100).dropna().loc[start.isoformat():]
    ratios = (rsp / spy).dropna().loc[max(start.isoformat(), BREADTH_START):]
    return {
        "SPY": {day: [float(gap)] for day, gap in gaps.items()},
        "BREADTH_HEALTH": {day: list(pair) for day, pair in zip(ratios.index, ratios.values.tolist())},
    }


def refresh_close_review():
    """Scheduler only. Retain previous checks on outages and retry incomplete days."""
    today = datetime.now(ET).date()
    start = today - timedelta(days=1100)
    latest = max(day for day in _sessions(today.year)[0] if day < today).isoformat()
    saved = load_response_snapshot(CACHE_KEY)
    payload = dict(saved.payload) if saved and isinstance(saved.payload, dict) else {}
    updated = False
    for fetch, codes in ((_fetch_vix, ("VIX",)), (_etfs, ("SPY", "BREADTH_HEALTH"))):
        if all(payload.get(code, {}).get("checked") == today.isoformat()
               and latest in payload[code]["days"] for code in codes):
            continue
        try:
            for code, rows in fetch(start, today).items():
                if not rows or max(rows) < latest:
                    logger.warning("Prior-session reference incomplete for %s", code)
                    continue
                old = payload.get(code, {}).get("days", {})
                days = {day: values for day, values in old.items() if start.isoformat() <= day < latest}
                days.update(rows)
                payload[code] = {"checked": today.isoformat(), "days": days}
                updated = True
        except Exception as exc:
            logger.warning("Close comparison unavailable for %s (%s)", codes, type(exc).__name__)
    if updated:
        store_response_snapshot(CACHE_KEY, payload)
    return {code: len(item["days"]) for code, item in payload.items()}


class CloseReview:
    """Read a single snapshot per response. Reference prices stay private."""

    def __init__(self, db):
        row = db.get(EndpointResponseSnapshot, CACHE_KEY) if hasattr(db, "get") else None
        self.payload = row.payload if row and isinstance(row.payload, dict) else {}
        self.today = datetime.now(ET).date().isoformat()

    def status(self, code, value):
        if code not in TOLERANCE or value is None or not isinstance(value.timestamp, datetime):
            return None
        day = value.timestamp.date().isoformat()
        if day == self.today:
            return "pending"
        if day > self.today or (code == "BREADTH_HEALTH" and day < BREADTH_START):
            return "unchecked"
        refs = self.payload.get(code, {}).get("days", {}).get(day)
        raw = getattr(value, "raw_value", None)
        if not refs or raw is None or not math.isfinite(raw):
            return "unchecked"
        if any(abs(raw - ref) <= TOLERANCE[code] + 1e-9 for ref in refs):
            return "matched"
        return "differs"

    def concerns(self, indicators, latest):
        return {ind.code: status for ind in indicators
                if (status := self.status(ind.code, latest.get(ind.id))) and status != "matched"}
