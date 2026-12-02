"""Source-dated context for the metals technical scores."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from io import BytesIO, StringIO
import logging
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile
from zoneinfo import ZoneInfo

import httpx
import numpy as np
import pandas as pd

from app.services.endpoint_response_cache import (
    load_response_snapshot,
    response_refresh_lock,
    store_response_snapshot,
)
from app.services.metal_market_sources import SPDR_GLD_ARCHIVE_URL
from app.services.metal_projections import METAL_INSTRUMENTS, fetch_metal_price_history

logger = logging.getLogger(__name__)
CACHE_KEY = "metals-score-context:v1"
LOOKBACK = 20
BETA_WINDOW = 126
SOURCE_AGES = {"DFII10": 7, "DTWEXBGS": 12, "CFNAIMA3": 70, "GLD": 7}


def _dated_values(frame: pd.DataFrame, dates: pd.Series, cutoff: date) -> pd.DataFrame:
    frame = frame.set_index(pd.DatetimeIndex(dates))
    frame = frame.loc[frame.index.notna() & (frame.index <= pd.Timestamp(cutoff))]
    return frame.loc[~frame.index.duplicated(keep="last")].sort_index()


def _fetch_fred(symbol: str, cutoff: date) -> pd.Series:
    response = httpx.get(
        "https://fred.stlouisfed.org/graph/fredgraph.csv",
        params={"id": symbol, "cosd": (cutoff - timedelta(days=400)).isoformat()},
        timeout=8,
    )
    response.raise_for_status()
    frame = pd.read_csv(StringIO(response.text))
    series = _dated_values(
        frame[[symbol]].apply(pd.to_numeric, errors="coerce"),
        pd.to_datetime(frame.iloc[:, 0], errors="coerce"),
        cutoff,
    )[symbol]
    series = series[np.isfinite(series)]
    return series[series > 0] if symbol == "DTWEXBGS" else series


def _fetch_gld(cutoff: date) -> pd.DataFrame:
    response = httpx.get(SPDR_GLD_ARCHIVE_URL, timeout=8, follow_redirects=True)
    response.raise_for_status()
    frame = pd.read_excel(BytesIO(response.content), sheet_name="US GLD Historical Archive")
    columns = {
        "Total Ounces of Gold in the Trust": "holdings",
        "Ounces of Gold per Share": "ounces_per_share",
        "Total Net Asset Value in the Trust": "net_assets",
        "NAV/Share at 10:30am NYT": "nav_per_share",
    }
    numeric = frame.reindex(columns=columns).replace(",", "", regex=True).apply(pd.to_numeric, errors="coerce")
    values = _dated_values(
        numeric.rename(columns=columns),
        pd.to_datetime(frame["Date"], errors="coerce", format="mixed"),
        cutoff,
    )
    values = values.where(np.isfinite(values) & (values > 0))
    return values.dropna(subset=["holdings"])


def _source_status(values: pd.Series | pd.DataFrame, today: date, max_age: int, minimum: int) -> dict:
    as_of = None if values.empty else values.index[-1].date()
    if as_of is None or len(values) < minimum:
        status = "unavailable"
    else:
        status = "stale" if (today - as_of).days > max_age else "fresh"
    return {"status": status, "as_of": as_of.isoformat() if as_of else None}


def _change(series: pd.Series, today: date, symbol: str) -> dict:
    source = _source_status(series, today, SOURCE_AGES[symbol], LOOKBACK + 1)
    if source["status"] == "fresh" and (series.index[-1] - series.index[-1 - LOOKBACK]).days > 40:
        source["status"] = "unavailable"
    value, change = None, None
    if source["status"] == "fresh":
        value = float(series.iloc[-1])
        previous = float(series.iloc[-1 - LOOKBACK])
        change = (value - previous) * 100 if symbol == "DFII10" else (value / previous - 1) * 100
    return {**source, "value": value, "change_20": change}


def _growth(series: pd.Series, today: date) -> dict:
    source = _source_status(series, today, SOURCE_AGES["CFNAIMA3"], 2)
    value, previous = (float(series.iloc[-1]), float(series.iloc[-2])) if source["status"] == "fresh" else (None, None)
    return {**source, "value": value, "previous": previous}


def _gld_positioning(values: pd.DataFrame, today: date) -> dict:
    source = _source_status(values, today, SOURCE_AGES["GLD"], LOOKBACK + 1)
    holdings_change, shares_change = None, None
    if source["status"] == "fresh" and (values.index[-1] - values.index[-1 - LOOKBACK]).days > 40:
        source["status"] = "unavailable"
    if source["status"] == "fresh":
        pair = values.iloc[[-1 - LOOKBACK, -1]]
        holdings_change = float((pair["holdings"].iloc[1] / pair["holdings"].iloc[0] - 1) * 100)
        share_count = pair["holdings"] / pair["ounces_per_share"]
        implied_nav_shares = pair["net_assets"] / pair["nav_per_share"]
        if share_count.notna().all() and implied_nav_shares.notna().all():
            change = float((share_count.iloc[1] / share_count.iloc[0] - 1) * 100)
            check = float((implied_nav_shares.iloc[1] / implied_nav_shares.iloc[0] - 1) * 100)
            if abs(change - check) <= 0.25:
                shares_change = change
    return {**source, "holdings_change_20_pct": holdings_change, "estimated_shares_change_20_pct": shares_change}


def _sensitivity(price: pd.Series, rates: pd.Series, dollar: pd.Series, today: date) -> dict | None:
    matched = pd.concat([np.log(price), rates, np.log(dollar)], axis=1, join="inner").dropna()
    source = _source_status(matched, today, SOURCE_AGES["DTWEXBGS"], BETA_WINDOW + 1)
    if source["status"] != "fresh":
        return None
    changes = matched.iloc[-(BETA_WINDOW + 1):].diff().iloc[1:].to_numpy()
    target = changes[:, 0]
    design = np.column_stack([np.ones(BETA_WINDOW), changes[:, 1:]])
    beta, _, rank, _ = np.linalg.lstsq(design, target, rcond=None)
    total_variation = np.square(target - target.mean()).sum()
    if rank < 3 or total_variation == 0:
        return None
    residual = target - design @ beta
    return {
        "as_of": source["as_of"],
        "real_yield_beta_pct_per_100bp": float(beta[1] * 100),
        "dollar_beta_pct_per_1pct": float(beta[2]),
        "r_squared": float(np.clip(1 - np.square(residual).sum() / total_variation, 0, 1)),
    }


def _price_structure(price: pd.Series, today: date) -> dict:
    source = _source_status(price, today, 7, 61)
    ratio, state, range_break = None, None, None
    if source["status"] == "fresh":
        changes = np.log(price).diff().dropna()
        reference_volatility = changes.iloc[-60:].std()
        if reference_volatility > 0:
            ratio = float(changes.iloc[-20:].std() / reference_volatility)
            state = "compressing" if ratio <= 0.75 else "elevated" if ratio >= 1.25 else "typical"
        prior_range = price.iloc[-21:-1]
        close = price.iloc[-1]
        range_break = "above" if close > prior_range.max() else "below" if close < prior_range.min() else "inside"
    return {**source, "volatility_ratio": ratio, "volatility_state": state, "range_break": range_break}


def _gold_watch(macro: dict, gld: dict, structure: dict) -> str:
    rates = macro["real_yields"]["change_20"]
    dollar = macro["dollar"]["change_20"]
    growth = macro["growth"]
    shares = gld["estimated_shares_change_20_pct"]
    range_break = structure["range_break"]
    if any(value is None for value in (rates, dollar, growth["value"], growth["previous"], shares, range_break)):
        return "awaiting_evidence"
    backdrop = growth["value"] < growth["previous"] and rates < 0 and dollar < 0
    if backdrop and shares > 0.1 and range_break == "above":
        return "aligned"
    if backdrop and structure["volatility_state"] == "compressing" and range_break == "inside":
        return "watch"
    return "mixed"


def _read_source(symbol: str, cutoff: date) -> pd.DataFrame | pd.Series:
    try:
        return _fetch_gld(cutoff) if symbol == "GLD" else _fetch_fred(symbol, cutoff)
    except (httpx.HTTPError, ValueError, KeyError, ImportError, OSError, BadZipFile, ParseError) as exc:
        logger.warning("Metals context source %s unavailable: %s", symbol, type(exc).__name__)
        return pd.DataFrame() if symbol == "GLD" else pd.Series(dtype=float)


def _build_context(today: date) -> dict:
    cutoff = today - timedelta(days=1)
    with ThreadPoolExecutor(max_workers=len(SOURCE_AGES)) as executor:
        sources = dict(zip(SOURCE_AGES, executor.map(lambda symbol: _read_source(symbol, cutoff), SOURCE_AGES)))
    rates, dollar = sources["DFII10"], sources["DTWEXBGS"]
    macro = {
        "real_yields": _change(rates, today, "DFII10"),
        "dollar": _change(dollar, today, "DTWEXBGS"),
        "growth": _growth(sources["CFNAIMA3"], today),
    }
    positioning = _gld_positioning(sources["GLD"], today)
    rate_data_ready = macro["real_yields"]["status"] == macro["dollar"]["status"] == "fresh"
    metals = {}
    for metal in METAL_INSTRUMENTS:
        history = fetch_metal_price_history(metal)
        prices = history.loc[:pd.Timestamp(cutoff), "price"] if not history.empty else pd.Series(dtype=float)
        metals[metal] = {
            "price_structure": _price_structure(prices, today),
            "sensitivity": _sensitivity(prices, rates, dollar, today) if rate_data_ready else None,
        }
    return {
        "status": "ready",
        "macro": macro,
        "gld": positioning,
        "metals": metals,
        "gold_watch": _gold_watch(macro, positioning, metals["AU"]["price_structure"]),
    }


def get_metal_score_context() -> dict:
    today = datetime.now(ZoneInfo("America/New_York")).date()
    snapshot = load_response_snapshot(CACHE_KEY)
    if snapshot and snapshot.payload["checked_on"] == today.isoformat() and snapshot.is_fresh(snapshot.payload["refresh_after_seconds"]):
        return snapshot.payload

    with response_refresh_lock(CACHE_KEY, wait_timeout_seconds=0) as acquired:
        if not acquired:
            if snapshot and snapshot.payload["checked_on"] == today.isoformat() and snapshot.is_fresh(3600):
                return snapshot.payload
            return {"status": "refreshing"}
        snapshot = load_response_snapshot(CACHE_KEY)
        if snapshot and snapshot.payload["checked_on"] == today.isoformat() and snapshot.is_fresh(snapshot.payload["refresh_after_seconds"]):
            return snapshot.payload
        context = _build_context(today)
        all_sources_fresh = all(item["status"] == "fresh" for item in [*context["macro"].values(), context["gld"]])
        shares_available = context["gld"]["estimated_shares_change_20_pct"] is not None
        context["checked_on"] = today.isoformat()
        context["refresh_after_seconds"] = 1800 if all_sources_fresh and shares_available else 300
        store_response_snapshot(CACHE_KEY, context)
        return context
