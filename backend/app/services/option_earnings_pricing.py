from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timedelta
from functools import lru_cache
import logging
from math import exp, isfinite
from statistics import median
from zoneinfo import ZoneInfo

import pandas as pd
import requests
import yfinance as yf

from app.services.discord_sweep_universe import NASDAQ_EARNINGS_CALENDAR_URL, NASDAQ_HEADERS
from app.services.market_data.date_utils import parse_option_expiry
from app.services.market_data.provider import MarketDataProvider, OptionChainFrame
from app.services.options_quotes import RISK_FREE_RATE, option_quote_from_row

logger = logging.getLogger(__name__)
EASTERN = ZoneInfo("America/New_York")
_RELEASE_TIMING = {"time-pre-market": "before_open", "time-after-hours": "after_close"}
_HISTORICAL_LIMIT = 8
_MIN_HISTORY = 3


def _nasdaq_data(url: str, **params: str) -> dict:
    response = requests.get(url, params=params, headers=NASDAQ_HEADERS, timeout=5)
    response.raise_for_status()
    data = response.json().get("data")
    return data if isinstance(data, dict) else {}


@lru_cache(maxsize=256)
def _calendar_rows(day: date, cache_bucket: int) -> tuple[dict, ...]:
    return tuple(_nasdaq_data(NASDAQ_EARNINGS_CALENDAR_URL, date=day.isoformat()).get("rows") or ())


def _listing(symbol: str, day: date, cache_bucket: int) -> dict | None:
    try:
        return next(
            (row for row in _calendar_rows(day, cache_bucket) if row.get("symbol") == symbol),
            None,
        )
    except (requests.RequestException, ValueError):
        logger.info("Nasdaq earnings calendar unavailable for %s", day)
        return None


@lru_cache(maxsize=256)
def _upcoming(symbol: str, today: date, cache_bucket: int) -> dict | None:
    yahoo_symbol = symbol.replace(".", "-")
    dates = yf.Ticker(yahoo_symbol).get_calendar().get("Earnings Date") or []
    candidates = sorted({day for day in dates if isinstance(day, date) and day >= today})
    for day in candidates:
        row = _listing(symbol, day, cache_bucket)
        if row:
            return {
                "date": day.isoformat(),
                "timing": _RELEASE_TIMING.get(row.get("time"), "unknown"),
                "source": "Nasdaq earnings calendar",
                "status": "listed",
            }
    if len(candidates) == 1:
        return {
            "date": candidates[0].isoformat(), "timing": "unknown",
            "source": "Yahoo Finance", "status": "estimated",
        }
    return None


def _historical_reports(symbol: str, today: date) -> list[tuple[date, str]]:
    data = _nasdaq_data(f"https://api.nasdaq.com/api/company/{symbol}/earnings-surprise")
    table = data.get("earningsSurpriseTable") or {}
    reports: dict[str, date] = {}
    for row in table.get("rows") or []:
        period = row.get("fiscalQtrEnd")
        try:
            reported = datetime.strptime(row.get("dateReported", ""), "%m/%d/%Y").date()
        except (TypeError, ValueError):
            continue
        if period and reported < today:
            reports[period] = max(reported, reports.get(period, reported))
    return sorted(((day, period) for period, day in reports.items()), reverse=True)[:_HISTORICAL_LIMIT]


def _historical_timing(ticker: yf.Ticker, today: date) -> dict[date, str]:
    frame = ticker.get_earnings_dates(limit=16)
    if frame is None or "Reported EPS" not in frame:
        return {}
    result: dict[date, str] = {}
    for stamp in frame.loc[frame["Reported EPS"].notna()].index:
        if not isinstance(stamp, pd.Timestamp) or stamp.tzinfo is None:
            continue
        local = stamp.tz_convert(EASTERN)
        if local.date() >= today or local.time() == time(0):
            continue
        if local.time() < time(9, 30):
            result[local.date()] = "before_open"
        elif local.time() >= time(16):
            result[local.date()] = "after_close"
    return result


def _realized_move(closes: dict[date, float], sessions: list[date], day: date, timing: str) -> float | None:
    if day not in closes or timing not in {"before_open", "after_close"}:
        return None
    index = sessions.index(day)
    prior = index - int(timing == "before_open")
    later = prior + 1
    if prior < 0 or later >= len(sessions) or (sessions[later] - sessions[prior]).days > 5:
        return None
    return (closes[sessions[later]] / closes[sessions[prior]] - 1) * 100


def _history(symbol: str, provider: MarketDataProvider, today: date, cache_bucket: int) -> dict | None:
    reports = _historical_reports(symbol, today)
    if not reports:
        return None
    try:
        reported_times = _historical_timing(yf.Ticker(symbol.replace(".", "-")), today)
    except Exception:
        reported_times = {}
    unresolved = [day for day, _ in reports if day not in reported_times]
    if unresolved:
        with ThreadPoolExecutor(max_workers=4) as executor:
            rows = executor.map(lambda day: _listing(symbol, day, cache_bucket), unresolved)
            for day, row in zip(unresolved, rows):
                if row and row.get("time") in _RELEASE_TIMING:
                    reported_times[day] = _RELEASE_TIMING[row["time"]]
    frame = provider.daily_bars(symbol, days=730)
    if frame is None or "Close" not in frame:
        return None
    closes: dict[date, float] = {}
    for stamp, value in frame["Close"].dropna().items():
        day = pd.Timestamp(stamp).date()
        price = float(value)
        if day < today and isfinite(price) and price > 0:
            closes[day] = price
    sessions = sorted(closes)
    moves = [
        {"report_date": day.isoformat(), "fiscal_period": period, "move_pct": move}
        for day, period in reports
        if (move := _realized_move(closes, sessions, day, reported_times.get(day, "unknown"))) is not None
    ]
    basis = "event_session"
    if len(moves) < _MIN_HISTORY:
        # Use the same window for every report when release times are sparse.
        basis = "two_session_window"
        moves = []
        session_index = {day: index for index, day in enumerate(sessions)}
        for day, period in reports:
            index = session_index.get(day)
            if index is None or index == 0 or index + 1 >= len(sessions):
                continue
            before, after = sessions[index - 1], sessions[index + 1]
            if (after - before).days <= 8:
                moves.append({
                    "report_date": day.isoformat(), "fiscal_period": period,
                    "move_pct": (closes[after] / closes[before] - 1) * 100,
                })
    return {
        "reports_checked": len(reports),
        "basis": basis,
        "moves": moves,
        "median_absolute_move_pct": (
            median(abs(move["move_pct"]) for move in moves) if len(moves) >= _MIN_HISTORY else None
        ),
    }




def _covers_event(expiry: date, day: date, timing: str) -> bool:
    return expiry > day or (expiry == day and timing == "before_open")


def _standard_mids(
    frame: pd.DataFrame, symbol: str, expiry: date, right: str,
) -> dict[float, dict]:
    if not {"strike", "contractSymbol"}.issubset(frame.columns):
        return {}
    root = "".join(character for character in symbol if character.isalnum())
    quotes = {}
    duplicate_strikes = set()
    for _, row in frame.dropna(subset=["strike"]).iterrows():
        strike = float(row["strike"])
        if not isfinite(strike) or strike <= 0:
            continue
        # Match the standard series, excluding adjusted option roots and mismatched legs.
        contract = "".join(character for character in str(row["contractSymbol"]) if character.isalnum())
        if contract != f"{root}{expiry:%y%m%d}{right}{round(strike * 1000):08d}":
            continue
        quote = option_quote_from_row(row)
        if quote["quality"] != "mid" or not isfinite(quote["mid"]):
            continue
        if strike in quotes:
            duplicate_strikes.add(strike)
        quotes[strike] = quote
    return {strike: quote for strike, quote in quotes.items() if strike not in duplicate_strikes}


def _straddle(
    chain: OptionChainFrame, symbol: str, expiry: date, spot: float, now: datetime,
) -> dict | None:
    calls = _standard_mids(chain.calls, symbol, expiry, "C")
    puts = _standard_mids(chain.puts, symbol, expiry, "P")
    common = {strike for strike in calls.keys() & puts.keys() if abs(strike / spot - 1) <= 0.05}
    if not common:
        return None
    strike = min(common, key=lambda strike: (abs(calls[strike]["mid"] - puts[strike]["mid"]), abs(strike - spot), strike))
    call, put = calls[strike], puts[strike]
    days = (expiry - now.date()).days
    forward = strike + exp(RISK_FREE_RATE * days / 365) * (call["mid"] - put["mid"])
    if forward <= 0 or abs(strike / forward - 1) > 0.02:
        return None
    premium = call["mid"] + put["mid"]
    sources = sorted({
        source for quote in (call, put)
        if isinstance(source := quote["quote_source"], str) and source
    })
    return {
        "expiry": expiry.isoformat(),
        "strike": strike,
        "forward": forward,
        "move_pct": premium / forward * 100,
        "premium_per_share": premium,
        "bid_pct": (call["bid"] + put["bid"]) / forward * 100,
        "ask_pct": (call["ask"] + put["ask"]) / forward * 100,
        "source": chain.source,
        "quote_source": ", ".join(sources) if sources else chain.quote_source,
        "snapshot_retrieved_at": chain.retrieved_at,
    }


def _price_event(
    symbol: str, position_expiry: date, event_day: date, timing: str,
    provider: MarketDataProvider, now: datetime,
) -> dict | None:
    expiries = (
        parsed for expiry in provider.option_expirations(symbol)
        if (parsed := parse_option_expiry(expiry)) is not None
    )
    expiry = min(
        (expiry for expiry in expiries if expiry <= position_expiry and _covers_event(expiry, event_day, timing)),
        default=None,
    )
    if expiry is None:
        return None
    spot = provider.quote(symbol).price
    if spot is None or not isfinite(spot) or spot <= 0:
        return None
    strikes = sorted(
        (strike for strike in provider.option_strikes(symbol, expiry.isoformat()) if abs(strike / spot - 1) <= 0.05),
        key=lambda strike: (abs(strike - spot), strike),
    )[:7]
    if not strikes:
        return None
    chain = provider.option_chain(symbol, expiry.isoformat(), right="ALL", strikes=strikes)
    return _straddle(chain, symbol, expiry, spot, now)


def build_position_earnings_pricing(
    symbol: str, position_expiry: date, provider: MarketDataProvider, *,
    include_pricing: bool = False, as_of: datetime | None = None,
) -> dict:
    now = (as_of or datetime.now(EASTERN)).astimezone(EASTERN)
    today = now.date()
    symbol = symbol.strip().upper()
    if position_expiry < today:
        return {"status": "expired"}
    # Adjusted roots and unsupported symbols cannot share the standard-stock straddle.
    if not symbol.replace(".", "").replace("-", "").isalpha():
        return {"status": "unavailable"}
    cache_bucket = int(now.timestamp() // 900)
    try:
        event = _upcoming(symbol, today, cache_bucket)
    except Exception:
        logger.info("Upcoming earnings calendar unavailable for %s", symbol, exc_info=True)
        return {"status": "calendar_unavailable"}
    if event is None:
        return {"status": "no_date"}

    day = date.fromisoformat(event["date"])
    timing = event["timing"]
    if position_expiry < day or (position_expiry == day and timing == "after_close"):
        return {"status": "expires_before", "event": event}
    if position_expiry == day and timing == "unknown":
        return {"status": "timing_unknown", "event": event}
    if today == day and (timing != "after_close" or now.time() >= time(16)):
        return {"status": "event_window_started", "event": event}

    result = {
        "status": "covers_event", "event": event,
        "position_days_after_earnings": (position_expiry - day).days,
        "pricing": None, "history": None,
    }
    if not include_pricing or event["status"] != "listed":
        return result

    try:
        result["pricing"] = _price_event(symbol, position_expiry, day, timing, provider, now)
    except Exception:
        logger.info("Earnings quote unavailable for %s", symbol, exc_info=True)
    try:
        result["history"] = _history(symbol, provider, today, cache_bucket)
    except Exception:
        logger.info("Earnings move history unavailable for %s", symbol, exc_info=True)
    return result
