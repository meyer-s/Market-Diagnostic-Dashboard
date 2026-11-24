"""Bounded, source-dated observations for the browser-local portfolio scenario model.

Observed returns are never promoted to forecasts. No account or position data is read.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from copy import deepcopy
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
import math
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pandas as pd
import yfinance as yf

from app.core.config import settings
from app.services.endpoint_response_cache import load_response_snapshot, response_refresh_lock, store_response_snapshot
from app.services.market_data.factory import get_market_data_provider

CACHE_KEY = "portfolio-stress:assumptions:v2"
TTL = 60 * 60
TICKERS = ("VOO", "NOBL", "BND", "IEF", "GOVT", "BIICX")
SERIES = {
    "CPIAUCSL": ("CPI · seasonally adjusted · YoY", "index_yoy", 75),
    "PCEPI": ("PCE inflation · YoY", "index_yoy", 100),
    "PCEPILFE": ("Core PCE inflation · YoY", "index_yoy", 100),
    "MICH": ("Michigan · 1-year inflation expectation", "percent", 65),
    "EXPINF10YR": ("Cleveland Fed · 10-year expected inflation", "percent", 75),
    "T5YIE": ("5-year market breakeven inflation", "percent", 10),
    "DGS7": ("7-year Treasury yield", "percent", 10),
    "DGS10": ("10-year Treasury yield", "percent", 10),
    "BAMLC0A0CM": ("US corporate option-adjusted spread", "percent", 10),
    "UNRATE": ("Unemployment rate", "percent", 75),
}


def _number(value: Any) -> float | None:
    try:
        result = float(value)
        return result if math.isfinite(result) else None
    except (ValueError, TypeError):
        return None


def observation(key: str, label: str, value: Any, as_of: str | None, provider: str, url: str, now: datetime, max_age_days: int, unit: str = "%", kind: str = "observed") -> dict:
    number = _number(value)
    try:
        age = (now.date() - date.fromisoformat(str(as_of)[:10])).days
    except (ValueError, TypeError):
        age = None
    status = "unavailable" if number is None or age is None or age < 0 else "stale" if age > max_age_days else "current"
    return {"id": key, "label": label, "value": number if status != "unavailable" else None, "as_of": as_of, "retrieved_at": now.isoformat(), "provider": provider, "url": url, "status": status, "unit": unit, "kind": kind, "age_days": age}


def monthly_yoy(rows: list[dict]) -> tuple[float | None, str | None]:
    valid = {str(r["date"])[:7]: r for r in rows if _number(r.get("value")) is not None}
    if not valid:
        return None, None
    for month in sorted(valid, reverse=True):
        latest = valid[month]
        period = date.fromisoformat(latest["date"][:10])
        prior = valid.get(f"{period.year - 1:04d}-{period.month:02d}")
        if prior is not None and float(prior["value"]) > 0:
            return (float(latest["value"]) / float(prior["value"]) - 1) * 100, latest["date"]
    return None, valid[sorted(valid)[-1]]["date"]


def _fred(series: str, now: datetime) -> dict:
    label, transform, age = SERIES[series]
    params = {"series_id": series, "api_key": settings.FRED_API_KEY, "file_type": "json", "observation_start": (now.date() - timedelta(days=800)).isoformat()}
    with httpx.Client(timeout=12) as client:
        if settings.FRED_API_KEY:
            response = client.get("https://api.stlouisfed.org/fred/series/observations", params=params)
            response.raise_for_status()
            rows = [{"date": r["date"], "value": _number(r["value"])} for r in response.json()["observations"]]
        else:
            from io import StringIO
            response = client.get("https://fred.stlouisfed.org/graph/fredgraph.csv", params={"id": series, "cosd": params["observation_start"]})
            response.raise_for_status()
            table = pd.read_csv(StringIO(response.text))
            rows = [{"date": str(row.iloc[0]), "value": _number(row.iloc[1])} for _, row in table.iterrows()]
    rows = sorted((r for r in rows if r["value"] is not None and r["date"] <= now.date().isoformat()), key=lambda r: r["date"])
    value, as_of = monthly_yoy(rows) if transform == "index_yoy" else (rows[-1]["value"], rows[-1]["date"]) if rows else (None, None)
    kind = "forecast" if series in {"MICH", "EXPINF10YR"} else "market_proxy" if series == "T5YIE" else "observed"
    return observation(series, label, value, as_of, "FRED", f"https://fred.stlouisfed.org/series/{series}", now, age, kind=kind)


def _bls(now: datetime) -> dict:
    payload = {"seriesid": ["CUUR0000SA0"], "startyear": str(now.year - 2), "endyear": str(now.year)}
    if settings.BLS_API_KEY:
        payload["registrationkey"] = settings.BLS_API_KEY
    with httpx.Client(timeout=12) as client:
        response = client.post("https://api.bls.gov/publicAPI/v2/timeseries/data/", json=payload)
        response.raise_for_status()
        result = response.json()
    if result.get("status") != "REQUEST_SUCCEEDED":
        raise ValueError("BLS observation unavailable")
    rows = [{"date": f'{r["year"]}-{r["period"][1:]}-01', "value": _number(r["value"])} for r in result["Results"]["series"][0]["data"] if r["period"] in {f"M{i:02d}" for i in range(1, 13)}]
    value, as_of = monthly_yoy(rows)
    return observation("BLS_CPI", "BLS CPI-U · not seasonally adjusted · YoY", value, as_of, "BLS", "https://www.bls.gov/cpi/", now, 75)


def distribution_from_history(frame: pd.DataFrame, now: datetime) -> tuple[float | None, str | None]:
    if frame is None or frame.empty or not {"Close", "Dividends"}.issubset(frame.columns):
        return None, None
    index = pd.to_datetime(frame.index)
    if index.tz is not None:
        index = index.tz_convert("America/New_York").tz_localize(None)
    frame = frame.copy()
    frame.index = index
    market_now = now.astimezone(ZoneInfo("America/New_York"))
    last_date = market_now.date() if market_now.hour >= 16 else market_now.date() - timedelta(days=1)
    frame = frame[frame.index.date <= last_date].sort_index()
    if frame.empty:
        return None, None
    as_of = frame.index[-1].date()
    # Require full trailing-year coverage. Zero payouts are valid; missing coverage is not.
    if frame.index[0].date() > as_of - timedelta(days=365):
        return None, as_of.isoformat()
    close = _number(frame["Close"].iloc[-1])
    trailing = frame.loc[frame.index > pd.Timestamp(as_of - timedelta(days=365)), "Dividends"]
    payouts = pd.to_numeric(trailing, errors="coerce")
    if close is None or close <= 0 or payouts.isna().any() or (payouts < 0).any():
        return None, as_of.isoformat()
    value = float(payouts.sum()) / close * 100
    return (value if 0 <= value <= 30 else None), as_of.isoformat()


def _fund(ticker: str, now: datetime) -> dict:
    frame = yf.Ticker(ticker).history(period="2y", auto_adjust=False, actions=True, timeout=12, raise_errors=True)
    value, as_of = distribution_from_history(frame, now)
    return observation(f"{ticker}_distribution", f"{ticker} · trailing cash distribution yield", value, as_of, "Yahoo Finance", f"https://finance.yahoo.com/quote/{ticker}/history/", now, 7, kind="income_proxy")


def _price(ticker: str, now: datetime) -> dict:
    provider = get_market_data_provider()
    frame = provider.daily_bars(ticker, days=5)
    if frame is None or frame.empty or "Close" not in frame:
        raise ValueError("No dated price")
    index = pd.to_datetime(frame.index)
    if index.tz is not None:
        index = index.tz_convert("America/New_York").tz_localize(None)
    frame = frame.copy()
    frame.index = index
    market_now = now.astimezone(ZoneInfo("America/New_York"))
    last_date = market_now.date() if market_now.hour >= 16 else market_now.date() - timedelta(days=1)
    frame = frame[frame.index.date <= last_date].sort_index()
    if frame.empty:
        raise ValueError("No completed price session")
    source_for = getattr(provider, "source_for", None)
    source = source_for("daily_bars") if callable(source_for) else provider.name
    result = observation(f"{ticker}_price", f"{ticker} · provider daily close", frame["Close"].iloc[-1], frame.index[-1].date().isoformat(), source, f"https://finance.yahoo.com/quote/{ticker}/", now, 7, unit="USD")
    result["configured_provider"] = provider.name
    result["fallback_used"] = source != provider.name
    return result


def build_inputs(rows: list[dict]) -> dict:
    current = {r["id"]: r for r in rows if r["status"] == "current" and r["value"] is not None}
    def inflation(ids):
        for key in ids:
            row = current.get(key)
            if row is not None and -5 <= row["value"] <= 20:
                return {"value": row["value"] / 100, "source_id": key, "as_of": row["as_of"]}
        return None
    long_term = inflation(["EXPINF10YR", "T5YIE"])
    near_term = inflation(["MICH", "BLS_CPI", "CPIAUCSL"])
    return {"asset_yields": {ticker: {"value": current[f"{ticker}_distribution"]["value"] / 100, "source_id": f"{ticker}_distribution", "as_of": current[f"{ticker}_distribution"]["as_of"]} for ticker in TICKERS if f"{ticker}_distribution" in current}, "inflation_near": near_term, "inflation_long": long_term}


def get_portfolio_assumptions() -> dict:
    cached = load_response_snapshot(CACHE_KEY)
    if cached and cached.is_fresh(TTL if cached.payload.get("status") == "current" else 300):
        return {**deepcopy(cached.payload), "cache_age_seconds": round(cached.age_seconds)}
    with response_refresh_lock(CACHE_KEY, wait_timeout_seconds=0) as acquired:
        if not acquired:
            if cached:
                result = deepcopy(cached.payload)
                for row in result["observations"]:
                    if row["status"] == "current": row["status"] = "stale"
                result.update(status="stale", inputs=build_inputs(result["observations"]), cache_age_seconds=round(cached.age_seconds))
                return result
            return {"schema_version": 1, "status": "refreshing", "observations": [], "inputs": build_inputs([]), "retrieved_at": None, "refresh_interval_seconds": TTL}
        # Another process may have refreshed while the lock was being acquired.
        latest = load_response_snapshot(CACHE_KEY)
        if latest and latest.is_fresh(300):
            return {**deepcopy(latest.payload), "cache_age_seconds": round(latest.age_seconds)}
        now = datetime.now(timezone.utc)
        tasks = [(key, label, "FRED", f"https://fred.stlouisfed.org/series/{key}", lambda key=key: _fred(key, now)) for key, (label, _, _) in SERIES.items()]
        tasks.append(("BLS_CPI", "BLS CPI-U · not seasonally adjusted · YoY", "BLS", "https://www.bls.gov/cpi/", lambda: _bls(now)))
        for ticker in TICKERS:
            tasks.append((f"{ticker}_distribution", f"{ticker} · trailing cash distribution yield", "Yahoo Finance", f"https://finance.yahoo.com/quote/{ticker}/history/", lambda ticker=ticker: _fund(ticker, now)))
            tasks.append((f"{ticker}_price", f"{ticker} · provider price", "configured market provider", f"https://finance.yahoo.com/quote/{ticker}/", lambda ticker=ticker: _price(ticker, now)))
        prior = {r["id"]: r for r in cached.payload.get("observations", [])} if cached else {}
        observations = []
        with ThreadPoolExecutor(max_workers=6) as pool:
            pending = {pool.submit(fn): (key, label, provider, url) for key, label, provider, url, fn in tasks}
            for future in as_completed(pending):
                key, label, provider, url = pending[future]
                try:
                    row = future.result()
                except Exception:
                    # Never return upstream exception strings: they can contain credential-bearing URLs.
                    row = {**prior[key], "status": "stale", "refresh_error": "Provider refresh unavailable"} if key in prior else observation(key, label, None, None, provider, url, now, 0)
                observations.append(row)
        observations.sort(key=lambda r: r["id"])
        inputs = build_inputs(observations)
        required = {"CPIAUCSL", "PCEPI", "MICH", "EXPINF10YR", *(f"{t}_distribution" for t in TICKERS)}
        available = {r["id"] for r in observations if r["status"] == "current"}
        payload = {"schema_version": 1, "retrieved_at": now.isoformat(), "status": "current" if required.issubset(available) else "partial", "observations": observations, "inputs": inputs, "cache_age_seconds": 0, "refresh_interval_seconds": TTL, "limits": ["Trailing cash distributions are income proxies, not SEC yields or yield to maturity.", "Durations, convexities, corporate shares, stress shocks, and equity real growth remain manual assumptions.", "Inflation expectations are forecasts; market breakevens include risk and liquidity premia.", "No short-horizon trend score or trailing price return is extrapolated into a long-term return forecast."]}
        store_response_snapshot(CACHE_KEY, payload)
        return payload


@lru_cache(maxsize=256)
def lookup_ticker(symbol: str, quarter_hour: int) -> dict:
    """Cache a bounded set of lookups per worker and recheck them each quarter hour."""
    now = datetime.now(timezone.utc)
    fund = yf.Ticker(symbol)
    frame = fund.history(period="2y", auto_adjust=False, actions=True, timeout=12)
    if frame is None or frame.empty:
        return {"symbol": symbol, "available": False}
    metadata = fund.get_history_metadata() or {}
    if (metadata.get("symbol", "").upper() != symbol or metadata.get("currency") != "USD"
            or metadata.get("instrumentType") not in {"ETF", "EQUITY", "MUTUALFUND"}):
        return {"symbol": symbol, "available": False}
    value, as_of = distribution_from_history(frame, now)
    income = observation(f"{symbol}_distribution", f"{symbol} · trailing cash distribution yield",
                         value, as_of, "Yahoo Finance", f"https://finance.yahoo.com/quote/{symbol}/history/",
                         now, 7, kind="income_proxy")
    return {"symbol": symbol, "available": True, "instrument_type": metadata["instrumentType"], "income": income}
