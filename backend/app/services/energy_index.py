"""Energy Index calculator — futures-based energy market diagnostic.

Covers WTI crude, Brent crude, natural gas, refined products, and biofuel-linked
contracts via Yahoo Finance plus retail price and generation-mix context from
the FRED API. Alternative-energy ETF performance (ICLN, TAN, FAN, PHO) is
included for a side-by-side renewables vs traditional comparison.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from itertools import combinations
from math import tanh
from statistics import mean
from threading import Lock
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd
import requests

from app.core.config import settings
from app.services.endpoint_response_cache import (
    load_response_snapshot,
    response_refresh_lock,
    store_response_snapshot,
)
from app.services.ingestion.fred_client import FredClient, FredClientError
from app.services.ingestion.retry import ProviderRequestError, retry_sync
from app.services.ingestion.yahoo_client import YahooClient, YahooClientError


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

LOOKBACK_WINDOWS: Tuple[int, ...] = (5, 20, 60, 120)

GROUP_WEIGHTS: Dict[str, float] = {
    "crude": 40.0,
    "nat_gas": 25.0,
    "refined": 20.0,
    "biofuels": 15.0,
}

GROUP_LABELS: Dict[str, str] = {
    "crude": "Crude Oil",
    "nat_gas": "Natural Gas",
    "refined": "Refined Products",
    "biofuels": "Biofuels",
}

HTTP_HEADERS = {
    "User-Agent": "MarketDiagnosticDashboard/1.0 (energy-index)",
    "Accept": "application/json",
}

_CACHE: Dict[str, Any] = {}
_QUOTE_WINDOW = 1095  # maximum chart range, shared across all page requests
_CACHE_LOCK = Lock()
_CACHE_TTL_SECONDS = 20 * 60  # 20 minutes

_MIX_CACHE: Dict[str, Any] = {}
_MIX_CACHE_LOCK = Lock()
_MIX_CACHE_TTL_SECONDS = 6 * 60 * 60        # 6 hours (live data)
_MIX_CACHE_FALLBACK_TTL_SECONDS = 15 * 60  # 15 minutes (fallback — retry sooner)


# ---------------------------------------------------------------------------
# Symbol definitions
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class EnergySymbol:
    code: str
    name: str
    group: str
    tickers: Tuple[str, ...]
    unit: str = "USD"


ENERGY_FUTURES: Tuple[EnergySymbol, ...] = (
    EnergySymbol("CL", "WTI Crude Oil",   "crude",   ("CL=F",),  "$/bbl"),
    EnergySymbol("BZ", "Brent Crude Oil", "crude",   ("BZ=F",),  "$/bbl"),
    EnergySymbol("NG", "Natural Gas",     "nat_gas", ("NG=F",),  "$/MMBtu"),
    EnergySymbol("HO", "Heating Oil",     "refined", ("HO=F",),  "$/gal"),
    EnergySymbol("RB", "RBOB Gasoline",   "refined", ("RB=F",),  "$/gal"),
    EnergySymbol("EH", "Ethanol",         "biofuels", ("EH=F",), "$/gal"),
    EnergySymbol("ZL", "Soybean Oil",     "biofuels", ("ZL=F",), "c/lb"),
)

ALT_ENERGY_SYMBOLS: Tuple[EnergySymbol, ...] = (
    EnergySymbol("XLE",  "Energy Select SPDR (Traditional)", "traditional", ("XLE",),  "USD"),
    EnergySymbol("ICLN", "iShares Global Clean Energy",      "clean",       ("ICLN",), "USD"),
    EnergySymbol("TAN",  "Invesco Solar ETF",                "solar",       ("TAN",),  "USD"),
    EnergySymbol("FAN",  "First Trust Global Wind Energy",   "wind",        ("FAN",),  "USD"),
    EnergySymbol("PHO",  "Invesco Water Resources (Hydro)",  "hydro_water", ("PHO",),  "USD"),
)

# ---------------------------------------------------------------------------
# FRED series for retail prices and inventory
# ---------------------------------------------------------------------------

FRED_PRICE_SERIES: Dict[str, str] = {
    "retail_gasoline": "GASREGCOVW",   # Weekly US Regular Conventional Gas, $/gal
    "retail_diesel":   "GASDESW",      # Weekly US No. 2 Diesel, $/gal
    "crude_wti_spot":  "DCOILWTICO",   # Daily WTI spot, $/bbl
    "nat_gas_spot":    "DHHNGSP",      # Daily Henry Hub, $/MMBtu
    "crude_inventory": "WCESTUS1",     # Weekly crude stocks excl. SPR, mln bbl
}

EIA_GENERATION_URL = "https://api.eia.gov/v2/electricity/electric-power-operational-data/data/"

# EIA annual US generation mix by fuel type, all sectors, thousand MWh.
EIA_GENERATION_FUELS: Dict[str, str] = {
    "coal": "COW",
    "nat_gas": "NG",
    "nuclear": "NUC",
    "hydro": "HYC",
    "wind": "WND",
    "solar": "TSN",
    "petroleum": "PET",
    "geothermal": "GEO",
}

# EIA Electric Power Annual 2025, Tables 3.1.A and 3.1.B, thousand MWh.
# https://www.eia.gov/electricity/annual/table.php?t=epa_03_01_a.html
# https://www.eia.gov/electricity/annual/table.php?t=epa_03_01_b.html
# Includes small-scale solar and both petroleum liquids and coke.
GENERATION_FALLBACK_YEAR = 2025
GENERATION_MIX_FALLBACK = {
    "coal": 734_928,
    "nat_gas": 1_811_004,
    "nuclear": 785_304,
    "hydro": 241_303,
    "wind": 461_577,
    "solar": 393_343,
    "petroleum": 14_551 + 4_694,
    "geothermal": 15_628,
}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _safe_float(value: Any) -> Optional[float]:
    if value is None:
        return None
    try:
        cast = float(value)
    except (TypeError, ValueError):
        return None
    if not np.isfinite(cast):
        return None
    return cast


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _series_from_rows(rows: List[Dict[str, Any]]) -> pd.Series:
    if not rows:
        return pd.Series(dtype="float64")
    frame = pd.DataFrame(rows)
    if "date" not in frame.columns or "value" not in frame.columns:
        return pd.Series(dtype="float64")
    frame["date"] = pd.to_datetime(frame["date"], errors="coerce")
    frame["value"] = pd.to_numeric(frame["value"], errors="coerce")
    frame = frame.dropna(subset=["date", "value"]).drop_duplicates(subset=["date"], keep="last")
    if frame.empty:
        return pd.Series(dtype="float64")
    return pd.Series(
        frame.sort_values("date")["value"].values,
        index=pd.DatetimeIndex(frame.sort_values("date")["date"]),
    ).astype(float)


def _fred_fetch(series_id: str, start: str) -> pd.Series:
    if not settings.FRED_API_KEY:
        return pd.Series(dtype="float64")
    try:
        rows = FredClient().fetch_series_sync(series_id, start_date=start)
        return _series_from_rows(rows)
    except FredClientError:
        return pd.Series(dtype="float64")


def calculate_percent_changes(series: pd.Series) -> Dict[str, Optional[float]]:
    out: Dict[str, Optional[float]] = {}
    if series.empty:
        for lb in LOOKBACK_WINDOWS:
            out[f"{lb}d"] = None
        return out
    last = _safe_float(series.iloc[-1])
    for lb in LOOKBACK_WINDOWS:
        key = f"{lb}d"
        if last is None or len(series) <= lb:
            out[key] = None
            continue
        prev = _safe_float(series.iloc[-(lb + 1)])
        out[key] = ((last / prev) - 1.0) * 100.0 if prev else None
    return out


def normalize_score(changes: Dict[str, Optional[float]]) -> float:
    weights = {"5d": 0.35, "20d": 0.30, "60d": 0.20, "120d": 0.15}
    values: List[float] = []
    applied: List[float] = []
    for key, weight in weights.items():
        value = changes.get(key)
        if value is None:
            continue
        values.append(value * weight)
        applied.append(weight)
    if not applied:
        return 50.0
    blended = sum(values) / sum(applied)
    return _clamp(50.0 + 45.0 * tanh(blended / 12.0), 0.0, 100.0)


def stability_from_changes_and_volatility(
    changes: Dict[str, Optional[float]],
    volatility: Optional[float],
) -> float:
    weights = {"5d": 0.35, "20d": 0.30, "60d": 0.20, "120d": 0.15}
    values: List[float] = []
    applied: List[float] = []
    for key, weight in weights.items():
        value = changes.get(key)
        if value is None:
            continue
        values.append(abs(value) * weight)
        applied.append(weight)

    move_score = 50.0
    if applied:
        blended_abs = sum(values) / sum(applied)
        move_score = _clamp(100.0 - 90.0 * tanh(blended_abs / 12.0), 0.0, 100.0)

    if volatility is None:
        return move_score

    vol_score = _clamp(100.0 - 100.0 * tanh(volatility / 35.0), 0.0, 100.0)
    return round(0.8 * move_score + 0.2 * vol_score, 2)


def _volatility(series: pd.Series, lookback: int = 60) -> Optional[float]:
    if len(series) < 3:
        return None
    returns = series.pct_change().dropna().tail(lookback)
    if returns.empty:
        return None
    return float(returns.std(ddof=0) * (252.0 ** 0.5) * 100.0)


# ---------------------------------------------------------------------------
# Data fetchers
# ---------------------------------------------------------------------------

# Broad operational guardrails, not estimates of fair value or exchange limits.
# A breach withholds the contract for review, never clips its price.
_PRICE_BOUNDS = {
    "$/bbl": (5.0, 500.0),
    "$/MMBtu": (0.10, 50.0),
    "$/gal": (0.10, 15.0),
    "c/lb": (5.0, 300.0),
}


def _duplicate_histories(series_map: Dict[str, pd.Series]) -> set[str]:
    """Compare observed closes by date, allowing for an updating last trade."""
    duplicates: set[str] = set()
    for left, right in combinations(series_map, 2):
        pair = pd.concat([series_map[left], series_map[right]], axis=1, join="inner").tail(21)
        if len(pair) >= 11 and pair.iloc[:-1, 0].equals(pair.iloc[:-1, 1]):
            duplicates.update((left, right))
    return duplicates


def fetch_energy_futures_data(days: int) -> Tuple[Dict[str, pd.Series], List[Dict], List[Dict]]:
    client = YahooClient()
    now = datetime.utcnow()
    start = (now - timedelta(days=days + 260)).strftime("%Y-%m-%d")
    end = (now + timedelta(days=1)).strftime("%Y-%m-%d")
    candidates: Dict[str, pd.Series] = {}
    chosen: Dict[str, str] = {}
    reasons: Dict[str, str] = {}

    for instrument in ENERGY_FUTURES:
        code = instrument.code
        reasons[code] = "no usable provider history"
        for ticker in instrument.tickers:
            try:
                rows = client.fetch_series(ticker=ticker, start_date=start, end_date=end, interval="1d")
                if any(row.get("ticker", ticker) != ticker for row in rows):
                    reasons[code] = "wrong ticker"
                    continue
                series = _series_from_rows(rows)
            except YahooClientError:
                continue
            except (ValueError, TypeError, OSError):
                continue
            if len(series) < 30:
                reasons[code] = "fewer than 30 closes"
                continue
            candidates[code] = series
            chosen[code] = ticker
            low, high = _PRICE_BOUNDS[instrument.unit]
            valid = series.between(low, high)
            if not valid.tail(121).all():
                reasons[code] = f"outside {low:g}–{high:g} {instrument.unit} validation range"
            elif series.index[-1].date() > now.date():
                reasons[code] = "future close date"
            elif (now.date() - series.index[-1].date()).days > 7:
                reasons[code] = "last close over 7 days old"
            else:
                if not valid.all():
                    # A remote outlier must not suppress valid current prices.
                    candidates[code] = series.loc[series.index > series.index[~valid][-1]]
                del reasons[code]
                break

    # Do this before filtering by unit. Either side of a copied pair can be wrong.
    for code in _duplicate_histories(candidates):
        reasons[code] = "duplicate closing history"

    resolved: Dict[str, pd.Series] = {}
    availability, missing = [], []
    for instrument in ENERGY_FUTURES:
        code = instrument.code
        info = {"code": code, "name": instrument.name, "group": instrument.group}
        if code in reasons:
            info["reason"] = reasons[code]
            missing.append({**info, "attempted_tickers": list(instrument.tickers)})
            availability.append({**info, "status": "missing", "ticker": None, "points": 0})
        else:
            resolved[code] = candidates[code]
            availability.append({**info, "status": "ok", "ticker": chosen[code], "points": len(resolved[code])})
    return resolved, availability, missing


def fetch_alt_energy_data(days: int) -> Dict[str, pd.Series]:
    client = YahooClient()
    start = (datetime.utcnow() - timedelta(days=days + 30)).strftime("%Y-%m-%d")
    end = (datetime.utcnow() + timedelta(days=1)).strftime("%Y-%m-%d")
    resolved: Dict[str, pd.Series] = {}
    for instrument in ALT_ENERGY_SYMBOLS:
        for ticker in instrument.tickers:
            try:
                rows = client.fetch_series(
                    ticker=ticker, start_date=start, end_date=end, interval="1d"
                )
                series = _series_from_rows(rows)
                if len(series) >= 20:
                    resolved[instrument.code] = series
                    break
            except Exception:
                continue
    return resolved


def fetch_fred_prices(days: int) -> Dict[str, List[Dict[str, Any]]]:
    start = (datetime.utcnow() - timedelta(days=days + 30)).strftime("%Y-%m-%d")
    out: Dict[str, List[Dict[str, Any]]] = {}
    for key, series_id in FRED_PRICE_SERIES.items():
        series = _fred_fetch(series_id, start)
        if not series.empty:
            out[key] = [
                {"date": str(idx.date()), "value": round(float(v), 4)}
                for idx, v in series.items()
            ]
    return out


def _fetch_eia_generation_mix(start_year: int, end_year: int) -> Dict[str, List[Dict[str, Any]]]:
    api_key = settings.EIA_API_KEY or "DEMO_KEY"
    params = {
        "api_key": api_key,
        "frequency": "annual",
        "data[0]": "generation",
        "facets[location][]": "US",
        "facets[sectorid][]": "99",
        "start": str(start_year),
        "end": str(end_year),
        "sort[0][column]": "period",
        "sort[0][direction]": "asc",
        "offset": 0,
        "length": 5000,
    }
    def _request() -> dict:
        response = requests.get(EIA_GENERATION_URL, params=params, headers=HTTP_HEADERS, timeout=45)
        if response.status_code != 200:
            raise ProviderRequestError(
                source="eia",
                identifier="electricity-generation-mix",
                message="Failed to fetch EIA generation mix",
                status_code=response.status_code,
                request_id=response.headers.get("x-request-id"),
            )
        return response.json()

    payload = retry_sync(_request)
    rows = payload.get("response", {}).get("data", [])
    if not rows:
        return {}

    fuel_alias = {series_id: fuel for fuel, series_id in EIA_GENERATION_FUELS.items()}
    by_fuel: Dict[str, Dict[int, float]] = {fuel: {} for fuel in EIA_GENERATION_FUELS}

    for row in rows:
        fuel = fuel_alias.get(row.get("fueltypeid"))
        if fuel is None:
            continue
        year_raw = row.get("period")
        value = _safe_float(row.get("generation"))
        if value is None or year_raw is None:
            continue
        year = int(year_raw)
        by_fuel[fuel][year] = round(float(value), 0)

    valid_years = sorted({
        year
        for yearly in by_fuel.values()
        for year in yearly.keys()
        if all(year in candidate for candidate in by_fuel.values())
    })
    if not valid_years:
        return {}

    return {
        fuel: [{"year": year, "value": yearly[year]} for year in valid_years]
        for fuel, yearly in by_fuel.items()
    }


def fetch_generation_mix() -> Dict[str, Any]:
    """Fetch recent US electricity generation mix from authoritative EIA series.

    Returns annual generation by fuel type (thousand MWh) for recent full
    years, plus a summary of the latest complete year. Falls back to static
    EIA data when no equally recent complete year is available.
    """
    now = datetime.utcnow()
    with _MIX_CACHE_LOCK:
        cached = _MIX_CACHE.get("mix")
        if cached:
            ttl = _MIX_CACHE_FALLBACK_TTL_SECONDS if cached["data"].get("fallback_used") else _MIX_CACHE_TTL_SECONDS
            if (now - cached["timestamp"]).total_seconds() < ttl:
                return cached["data"]

    series_data: Dict[str, List[Dict[str, Any]]] = {}
    fallback_used = False

    try:
        series_data = _fetch_eia_generation_mix(start_year=2018, end_year=now.year - 1)
    except Exception:
        series_data = {}

    # A partial provider year must never become a smaller denominator.
    complete = set.intersection(*(
        {row["year"] for row in series_data.get(fuel, []) if row.get("value") is not None}
        for fuel in GENERATION_MIX_FALLBACK
    ))
    latest_year = max(complete, default=0)
    fallback_used = latest_year < GENERATION_FALLBACK_YEAR
    if fallback_used:
        latest_year = GENERATION_FALLBACK_YEAR
    series_data = {
        fuel: [row for row in series_data.get(fuel, []) if row["year"] in complete]
        for fuel in GENERATION_MIX_FALLBACK
    }
    if fallback_used:
        for fuel, value in GENERATION_MIX_FALLBACK.items():
            series_data[fuel].append({"year": latest_year, "value": value})

    # Build most-recent-year snapshot
    latest_by_fuel: Dict[str, float] = {}
    for fuel, rows in series_data.items():
        match = next((row for row in reversed(rows) if row["year"] == latest_year), None)
        if match:
            latest_by_fuel[fuel] = match["value"]

    total = sum(latest_by_fuel.values())
    latest_pct: Dict[str, float] = {
        fuel: round((v / total) * 100.0, 1)
        for fuel, v in latest_by_fuel.items()
        if total > 0
    }

    # Group into fossil / nuclear / renewables
    fossil = sum(latest_by_fuel.get(f, 0) for f in ("coal", "nat_gas", "petroleum"))
    renewables = sum(latest_by_fuel.get(f, 0) for f in ("hydro", "wind", "solar", "geothermal"))
    nuclear = latest_by_fuel.get("nuclear", 0)
    fossil_pct = round((fossil / total) * 100.0, 1) if total else 0.0
    renewables_pct = round((renewables / total) * 100.0, 1) if total else 0.0
    nuclear_pct = round((nuclear / total) * 100.0, 1) if total else 0.0

    data = {
        "as_of": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "latest_year": latest_year,
        "source": "EIA Electric Power Annual 3.1.A/B" if fallback_used else "EIA v2 electric-power-operational-data",
        "fallback_used": fallback_used,
        "series": series_data,
        "latest_by_fuel": latest_by_fuel,
        "latest_pct": latest_pct,
        "summary": {
            "fossil_pct": fossil_pct,
            "renewables_pct": renewables_pct,
            "nuclear_pct": nuclear_pct,
            "notes": (
                "Renewables include conventional hydro, wind, total solar, and geothermal. "
                "Solar uses EIA total-solar generation to capture utility-scale plus estimated small-scale output."
            ),
        },
    }

    with _MIX_CACHE_LOCK:
        _MIX_CACHE["mix"] = {"timestamp": now, "data": data}

    return data


# ---------------------------------------------------------------------------
# Scoring and composite
# ---------------------------------------------------------------------------

def _build_composite_history(
    series_map: Dict[str, pd.Series],
    symbol_data: Dict[str, Dict[str, Any]],
    weights: Dict[str, float],
    days: int,
) -> List[Dict[str, Any]]:
    """Build vectorized daily composite-score history."""
    frames = {code: s for code, s in series_map.items() if code in symbol_data}
    if not frames:
        return []

    df = pd.DataFrame(frames).sort_index()
    df = df.dropna(how="all").tail(days + 120)
    if len(df) < 25:
        return []

    score_cols: Dict[str, pd.Series] = {}
    for code, col in df.items():
        pct_5   = col.pct_change(5)   * 100.0
        pct_20  = col.pct_change(20)  * 100.0
        pct_60  = col.pct_change(60)  * 100.0
        pct_120 = col.pct_change(120) * 100.0

        avail_w = (
            0.35 * pct_5.notna().astype(float) +
            0.30 * pct_20.notna().astype(float) +
            0.20 * pct_60.notna().astype(float) +
            0.15 * pct_120.notna().astype(float)
        )
        blended = (
            0.35 * pct_5.fillna(0) +
            0.30 * pct_20.fillna(0) +
            0.20 * pct_60.fillna(0) +
            0.15 * pct_120.fillna(0)
        )
        blended_norm = blended.div(avail_w.replace(0, np.nan))
        score = (50.0 + 45.0 * np.tanh(blended_norm / 12.0)).clip(0, 100)
        score_cols[code] = score

    score_df = pd.DataFrame(score_cols)

    # Aggregate by group then weight groups
    group_frames: Dict[str, pd.DataFrame] = {}
    for code in score_cols:
        grp = symbol_data[code]["group"]
        group_frames.setdefault(grp, []).append(score_df[code])  # type: ignore[arg-type]

    composite = pd.Series(0.0, index=score_df.index)
    total_w = 0.0
    for grp, cols in group_frames.items():
        w = weights.get(grp, 0.0)
        if w <= 0:
            continue
        grp_mean = pd.concat(cols, axis=1).mean(axis=1)
        composite += grp_mean * (w / 100.0)
        total_w += w / 100.0

    if total_w > 0:
        composite = composite / total_w

    composite = composite.dropna().tail(days)
    return [
        {"date": str(idx.date()), "value": round(float(v), 2)}
        for idx, v in composite.items()
        if not np.isnan(v)
    ]


def _build_stability_history(
    series_map: Dict[str, pd.Series],
    symbol_data: Dict[str, Dict[str, Any]],
    weights: Dict[str, float],
    days: int,
) -> List[Dict[str, Any]]:
    frames = {code: s for code, s in series_map.items() if code in symbol_data}
    if not frames:
        return []

    df = pd.DataFrame(frames).sort_index().dropna(how="all").tail(days + 130)
    if len(df) < 25:
        return []

    score_cols: Dict[str, pd.Series] = {}
    weight_items = ((5, 0.35), (20, 0.30), (60, 0.20), (120, 0.15))
    for code, col in df.items():
        pct_moves = {lookback: col.pct_change(lookback).abs() * 100.0 for lookback, _ in weight_items}
        availability = sum(weight * pct_moves[lookback].notna().astype(float) for lookback, weight in weight_items)
        blended_abs = sum(weight * pct_moves[lookback].fillna(0.0) for lookback, weight in weight_items)
        blended_abs = blended_abs.div(availability.replace(0, np.nan))
        move_score = (100.0 - 90.0 * np.tanh(blended_abs / 12.0)).clip(0, 100)

        daily_returns = col.pct_change().fillna(0.0)
        rolling_vol = daily_returns.rolling(60, min_periods=10).std(ddof=0) * (252.0 ** 0.5) * 100.0
        vol_score = (100.0 - 100.0 * np.tanh(rolling_vol / 35.0)).clip(0, 100)

        score_cols[code] = 0.8 * move_score + 0.2 * vol_score

    if not score_cols:
        return []

    score_df = pd.DataFrame(score_cols)
    group_frames: Dict[str, pd.DataFrame] = {}
    for code in score_cols:
        grp = symbol_data[code]["group"]
        group_frames.setdefault(grp, []).append(score_df[code])  # type: ignore[arg-type]

    composite = pd.Series(0.0, index=score_df.index)
    total_w = 0.0
    for grp, cols in group_frames.items():
        w = weights.get(grp, 0.0)
        if w <= 0:
            continue
        grp_mean = pd.concat(cols, axis=1).mean(axis=1)
        composite += grp_mean * (w / 100.0)
        total_w += w / 100.0

    if total_w > 0:
        composite = composite / total_w

    composite = composite.dropna().tail(days)
    return [
        {"date": str(idx.date()), "value": round(float(v), 2)}
        for idx, v in composite.items()
        if not np.isnan(v)
    ]


def _build_alt_comparison(
    series_map: Dict[str, pd.Series], days: int
) -> List[Dict[str, Any]]:
    """Index alt-energy ETF prices to 100 at the start of the period."""
    if not series_map:
        return []
    df = pd.DataFrame(series_map).sort_index().dropna(how="all").tail(days)
    if df.empty:
        return []

    first_valid = {col: df[col].dropna().iloc[0] for col in df.columns if not df[col].dropna().empty}
    history: List[Dict[str, Any]] = []
    for idx, row in df.iterrows():
        point: Dict[str, Any] = {"date": str(idx.date())}
        for col in df.columns:
            base = first_valid.get(col)
            val = row[col]
            if base is not None and base != 0 and pd.notna(val):
                point[col] = round((float(val) / float(base)) * 100.0, 2)
        history.append(point)
    return history


def _build_indexed_history(
    series_map: Dict[str, pd.Series],
    codes: Tuple[str, ...],
    days: int,
) -> List[Dict[str, Any]]:
    """Index selected contract series to 100 at the start of the window."""
    frames = {code: series_map[code] for code in codes if code in series_map}
    if not frames:
        return []

    df = pd.DataFrame(frames).sort_index().dropna(how="all").tail(days)
    if df.empty:
        return []

    first_valid = {
        col: df[col].dropna().iloc[0]
        for col in df.columns
        if not df[col].dropna().empty
    }
    history: List[Dict[str, Any]] = []
    for idx, row in df.iterrows():
        point: Dict[str, Any] = {"date": str(idx.date())}
        for col in df.columns:
            base = first_valid.get(col)
            val = row[col]
            if base is not None and base != 0 and pd.notna(val):
                point[col] = round((float(val) / float(base)) * 100.0, 2)
        history.append(point)
    return history


def _pct_change_at(series: pd.Series, end_index: int, lookback: int) -> Optional[float]:
    if end_index < lookback:
        return None
    current = _safe_float(series.iloc[end_index])
    previous = _safe_float(series.iloc[end_index - lookback])
    if current is None or previous in (None, 0):
        return None
    return ((current / previous) - 1.0) * 100.0


def _build_radar_history(series_map: Dict[str, pd.Series]) -> List[Dict[str, Any]]:
    radar_codes = ("CL", "BZ", "NG", "RB", "HO")
    available = {code: series_map[code].dropna() for code in radar_codes if code in series_map}
    if len(available) < 3:
        return []

    combined = pd.DataFrame(available).sort_index().dropna(how="all")
    if combined.empty:
        return []

    month_ends = combined.groupby(combined.index.to_period("M")).tail(1).tail(12)
    history: List[Dict[str, Any]] = []

    for idx in month_ends.index:
        snapshot: Dict[str, Any] = {"date": str(idx.date())}
        prices_at_date: Dict[str, float] = {}

        for code in radar_codes:
            series = available.get(code)
            if series is None:
                continue
            valid = series.loc[series.index <= idx]
            if valid.empty:
                continue
            end_pos = len(valid) - 1
            changes = {
                f"{lookback}d": _pct_change_at(valid, end_pos, lookback)
                for lookback in LOOKBACK_WINDOWS
            }
            snapshot[code] = round(normalize_score(changes), 2)
            price = _safe_float(valid.iloc[end_pos])
            if price is not None:
                prices_at_date[code] = price

        if "CL" in prices_at_date and "BZ" in prices_at_date:
            spread_raw = prices_at_date["BZ"] - prices_at_date["CL"]
            snapshot["spread"] = round(_clamp((spread_raw / 10.0) * 100.0, 0.0, 100.0), 2)
        else:
            snapshot["spread"] = 50.0

        if {"CL", "BZ", "NG", "RB", "HO"}.issubset(snapshot):
            history.append(snapshot)

    return history


# ---------------------------------------------------------------------------
# Regime labelling
# ---------------------------------------------------------------------------

def _regime_label(score: float) -> str:
    if score >= 68:
        return "Energy Tightening"
    if score >= 58:
        return "Prices Elevated"
    if score >= 42:
        return "Balanced Supply"
    if score >= 32:
        return "Demand Softening"
    return "Supply Glut / Oversupply"


def _regime_summary(
    score: float,
    wti_20d: Optional[float],
    ng_20d: Optional[float],
    gas_latest: Optional[float],
    inv_latest: Optional[float],
    biofuel_20d: Optional[float],
) -> str:
    parts: List[str] = []
    if wti_20d is not None:
        direction = "up" if wti_20d > 0 else "down"
        parts.append(f"WTI crude is {direction} {abs(wti_20d):.1f}% over the past 20 sessions.")
    if ng_20d is not None:
        direction = "higher" if ng_20d > 0 else "lower"
        parts.append(f"Natural gas is {direction} {abs(ng_20d):.1f}% over the same window.")
    if gas_latest is not None:
        parts.append(f"U.S. conventional regular gasoline averages ${gas_latest:.2f}/gal.")
    if inv_latest is not None:
        parts.append(f"US crude inventories stand at {inv_latest:.0f} million barrels.")
    if biofuel_20d is not None:
        direction = "up" if biofuel_20d > 0 else "down"
        parts.append(f"Biofuel-linked contracts are {direction} {abs(biofuel_20d):.1f}% over the past 20 sessions.")
    if score >= 60:
        parts.append(
            "The energy composite indicates above-average price pressure across crude, "
            "natural gas, refined products, and biofuels."
        )
    elif score <= 40:
        parts.append(
            "The composite signals below-average price momentum, consistent with "
            "softer demand or elevated supply."
        )
    else:
        parts.append(
            "The energy complex is broadly balanced with no strong directional consensus."
        )
    return " ".join(parts)


# ---------------------------------------------------------------------------
# Main composite calculation
# ---------------------------------------------------------------------------

_SNAPSHOT_KEY = "energy-quotes:v1"


def _pack_series(series_map: Dict[str, pd.Series]) -> Dict[str, Any]:
    return {
        code: {"dates": series.index.strftime("%Y-%m-%d").tolist(), "values": series.tolist()}
        for code, series in series_map.items()
    }


def _unpack_series(packed: Dict[str, Any]) -> Dict[str, pd.Series]:
    return {
        code: pd.Series(item["values"], index=pd.to_datetime(item["dates"]), dtype=float)
        for code, item in packed.items()
    }


def _refresh_quotes(window: int) -> None:
    """Share validated inputs across API workers and the scheduler, preserving quote time."""
    key = f"{_SNAPSHOT_KEY}:{window}"
    with response_refresh_lock(key):
        saved = load_response_snapshot(key)
        if saved and saved.is_fresh(saved.payload["ttl"]):
            data = saved.payload
            stamp = saved.cached_at
            futures = (_unpack_series(data["futures"]), data["availability"], data["missing"])
            alt = _unpack_series(data["alt"])
            prices = data["prices"]
        else:
            stamp = datetime.utcnow()
            futures = fetch_energy_futures_data(window)
            alt = fetch_alt_energy_data(window)
            prices = fetch_fred_prices(window)
            data = {
                "ttl": _CACHE_TTL_SECONDS if futures[0] else 60,
                "futures": _pack_series(futures[0]), "availability": futures[1], "missing": futures[2],
                "alt": _pack_series(alt), "prices": prices,
            }
            store_response_snapshot(key, data, cached_at=stamp)
        _CACHE.update(
            timestamp=stamp, ttl=data["ttl"], window=window,
            futures=futures, alt=alt, prices=prices, views={},
        )


def calculate_energy_index(days: int = 365) -> Dict[str, Any]:
    """Only the chart window varies across home and detail requests."""
    window = max(_QUOTE_WINDOW, days)
    with _CACHE_LOCK:
        if (_CACHE.get("window") != window
                or (datetime.utcnow() - _CACHE["timestamp"]).total_seconds() >= _CACHE["ttl"]):
            _refresh_quotes(window)
        views = _CACHE["views"]
        if days in views:
            return views[days]
        stamp = _CACHE["timestamp"]
        series_map, availability, missing = _CACHE["futures"]
        cutoff = (stamp - timedelta(days=days + 30)).date().isoformat()
        prices = {key: [row for row in rows if row["date"] >= cutoff] for key, rows in _CACHE["prices"].items()}
        data = _build_energy_view(days, stamp, series_map, availability, missing, _CACHE["alt"], prices)
        # Bound the number of arbitrary query windows retained in memory.
        if days in (90, 180, 365, 1095):
            views[days] = data
        return data


def _build_energy_view(
    days: int,
    now: datetime,
    series_map: Dict[str, pd.Series],
    availability: List[Dict],
    missing: List[Dict],
    alt_series: Dict[str, pd.Series],
    fred_prices: Dict[str, List[Dict[str, Any]]],
) -> Dict[str, Any]:
    # Build per-symbol metadata
    symbol_data: Dict[str, Dict[str, Any]] = {}
    for instrument in ENERGY_FUTURES:
        if instrument.code not in series_map:
            continue
        series = series_map[instrument.code]
        changes = calculate_percent_changes(series)
        score = normalize_score(changes)
        current = _safe_float(series.iloc[-1]) if not series.empty else None
        vol = _volatility(series)
        stability_score = stability_from_changes_and_volatility(changes, vol)
        symbol_data[instrument.code] = {
            "code": instrument.code,
            "name": instrument.name,
            "group": instrument.group,
            "unit": instrument.unit,
            "ticker": instrument.tickers[0],
            "last_close_date": str(series.index[-1].date()),
            "current_price": round(current, 4) if current is not None else None,
            "changes": {k: round(v, 2) if v is not None else None for k, v in changes.items()},
            "momentum_score": round(score, 2),
            "stability_score": round(stability_score, 2),
            "volatility": round(vol, 2) if vol is not None else None,
        }

    # Effective group weights
    available_groups = {d["group"] for d in symbol_data.values()}
    total_gw = sum(GROUP_WEIGHTS.get(g, 0) for g in available_groups)
    effective_weights: Dict[str, float] = {}
    if total_gw > 0:
        effective_weights = {
            g: (GROUP_WEIGHTS[g] / total_gw) * 100.0
            for g in available_groups
            if g in GROUP_WEIGHTS
        }

    # Group scores
    groups: Dict[str, Dict[str, Any]] = {}
    for group, label in GROUP_LABELS.items():
        members = [c for c, d in symbol_data.items() if d["group"] == group]
        if not members or group not in effective_weights:
            continue
        scores = [symbol_data[c]["momentum_score"] for c in members]
        stability_scores = [symbol_data[c]["stability_score"] for c in members]
        group_changes: Dict[str, Optional[float]] = {}
        for lb in LOOKBACK_WINDOWS:
            key = f"{lb}d"
            vals = [symbol_data[c]["changes"].get(key) for c in members]
            valid = [float(v) for v in vals if v is not None]
            group_changes[key] = round(mean(valid), 2) if valid else None

        vols = [symbol_data[c]["volatility"] for c in members if symbol_data[c]["volatility"] is not None]
        sorted_m = sorted(members, key=lambda c: symbol_data[c]["momentum_score"], reverse=True)

        groups[group] = {
            "group": group,
            "label": label,
            "effective_weight": round(effective_weights[group], 2),
            "symbol_count": len(members),
            "group_composite": round(float(mean(scores)), 2),
            "group_stability": round(float(mean(stability_scores)), 2),
            "changes": group_changes,
            "volatility": round(float(mean(vols)), 2) if vols else None,
            "components": [
                {
                    "code": c,
                    "name": symbol_data[c]["name"],
                    "unit": symbol_data[c]["unit"],
                    "score": symbol_data[c]["momentum_score"],
                    "current_price": symbol_data[c]["current_price"],
                    "changes": symbol_data[c]["changes"],
                    "ticker": symbol_data[c]["ticker"],
                }
                for c in sorted_m
            ],
        }

    # Composite score (weighted sum of group means). Applying the full group
    # weight to every member overweights groups with multiple symbols and makes
    # the latest value incomparable with the correctly grouped history.
    composite_score = None
    if effective_weights and groups:
        weighted_sum = 0.0
        total_w = 0.0
        for grp, data in groups.items():
            w = effective_weights.get(grp, 0.0)
            weighted_sum += data["group_composite"] * (w / 100.0)
            total_w += w / 100.0
        composite_score = round(weighted_sum / total_w if total_w > 0 else 50.0, 2)

    stability_score = None
    if effective_weights and groups:
        weighted_sum = 0.0
        total_w = 0.0
        for grp, data in groups.items():
            w = effective_weights.get(grp, 0.0)
            weighted_sum += data["group_stability"] * (w / 100.0)
            total_w += w / 100.0
        stability_score = round(weighted_sum / total_w if total_w > 0 else 50.0, 2)

    history = _build_composite_history(series_map, symbol_data, effective_weights, days)
    stability_history = _build_stability_history(series_map, symbol_data, effective_weights, days)
    # Per-contract calendars can differ. At the current endpoint, use the same
    # per-contract lookbacks and rounded group scores as the headline.
    if series_map:
        last_session = max(str(series.index[-1].date()) for series in series_map.values())
        for points, score in ((history, composite_score), (stability_history, stability_score)):
            if points and points[-1]["date"] == last_session:
                points[-1]["value"] = score
    alt_comparison = _build_alt_comparison(alt_series, days)
    biofuel_comparison = _build_indexed_history(series_map, ("RB", "HO", "EH", "ZL"), days)
    radar_history = _build_radar_history(series_map)

    wti_20d = symbol_data.get("CL", {}).get("changes", {}).get("20d")
    ng_20d = symbol_data.get("NG", {}).get("changes", {}).get("20d")
    biofuel_members = [
        symbol_data[code]["changes"].get("20d")
        for code in ("EH", "ZL")
        if code in symbol_data
    ]
    biofuel_20d = round(mean([float(v) for v in biofuel_members if v is not None]), 2) if biofuel_members else None
    gas_latest: Optional[float] = None
    gas_rows = fred_prices.get("retail_gasoline", [])
    if gas_rows:
        gas_latest = gas_rows[-1]["value"]
    inv_latest: Optional[float] = None
    inv_rows = fred_prices.get("crude_inventory", [])
    if inv_rows:
        inv_latest = inv_rows[-1]["value"]

    data: Dict[str, Any] = {
        "as_of": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "regime_label": _regime_label(composite_score) if composite_score is not None else "Unavailable",
        "composite_score": composite_score,
        "stability_score": stability_score,
        "summary": _regime_summary(composite_score, wti_20d, ng_20d, gas_latest, inv_latest, biofuel_20d)
        if composite_score is not None else "No energy contracts passed validation.",
        "groups": list(groups.values()),
        "symbols": list(symbol_data.values()),
        "composite_history": history,
        "stability_history": stability_history,
        "radar_history": radar_history,
        "fred_prices": fred_prices,
        "alt_comparison": alt_comparison,
        "biofuel_comparison": biofuel_comparison,
        "alt_symbols": [
            {"code": s.code, "name": s.name, "group": s.group}
            for s in ALT_ENERGY_SYMBOLS
        ],
        "availability": {
            "symbols": availability,
            "missing_symbols": missing,
            "available_count": len(series_map),
            "total_configured": len(ENERGY_FUTURES),
        },
        "warnings": [
            f"{item['name']} ({item['code']}) unavailable and excluded from scores — {item['reason']}"
            for item in missing
        ],
    }
    return data
