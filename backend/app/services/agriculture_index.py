"""Agriculture Index calculator.

V1 goals:
- Futures-first, Yahoo-backed agriculture diagnostic.
- Defensive handling for unsupported symbols and partial group availability.
- Transparent composite, stability, correlation, and regime outputs.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from math import tanh
from statistics import mean
from threading import Lock
from typing import Any, Dict, Iterable, List, Optional, Tuple

import numpy as np
import pandas as pd

from app.services.commodity_reports import dated_contract, wheat_history
from app.services.ingestion.yahoo_client import YahooClient, YahooClientError, duplicate_histories


LOOKBACK_WINDOWS = (5, 20, 60, 120)

GROUP_WEIGHTS = {
    "grains_oilseeds": 45.0,
    "livestock": 20.0,
    "softs": 15.0,
    "dairy": 7.5,
    "lumber": 7.5,
    "fertilizer_inputs": 5.0,
}

GROUP_LABELS = {
    "grains_oilseeds": "Grains / Oilseeds",
    "livestock": "Livestock",
    "softs": "Softs",
    "dairy": "Dairy",
    "lumber": "Lumber",
    "fertilizer_inputs": "Fertilizer / Inputs",
}


@dataclass(frozen=True)
class AgricultureSymbol:
    code: str
    name: str
    group: str
    tickers: Tuple[str, ...]


AGRICULTURE_SYMBOLS: Tuple[AgricultureSymbol, ...] = (
    AgricultureSymbol("ZS", "Soybeans", "grains_oilseeds", ("ZS=F",)),
    AgricultureSymbol("ZC", "Corn", "grains_oilseeds", ("ZC=F",)),
    AgricultureSymbol("ZW", "Chicago Wheat", "grains_oilseeds", ("ZW=F",)),
    AgricultureSymbol("KE", "KC Hard Red Winter Wheat", "grains_oilseeds", ("KE=F", "KW=F")),
    AgricultureSymbol("MW", "Minneapolis Spring Wheat", "grains_oilseeds", ()),
    AgricultureSymbol("ZL", "Soybean Oil", "grains_oilseeds", ("ZL=F",)),
    AgricultureSymbol("ZM", "Soybean Meal", "grains_oilseeds", ("ZM=F",)),
    AgricultureSymbol("ZO", "Oats", "grains_oilseeds", ("ZO=F",)),
    AgricultureSymbol("ZR", "Rough Rice", "grains_oilseeds", ("ZR=F",)),
    AgricultureSymbol("LE", "Live Cattle", "livestock", ("LE=F",)),
    AgricultureSymbol("GF", "Feeder Cattle", "livestock", ("GF=F",)),
    AgricultureSymbol("HE", "Lean Hogs", "livestock", ("HE=F",)),
    AgricultureSymbol("DC", "Class III Milk", "dairy", ("DC=F",)),
    AgricultureSymbol("DAIRY_CLASS_IV", "Class IV Milk", "dairy", ("GDK=F",)),
    AgricultureSymbol("LBR", "Lumber", "lumber", ("LBR=F",)),
    AgricultureSymbol("SYP", "Southern Yellow Pine", "lumber", ("SYP=F",)),
    AgricultureSymbol("KC", "Coffee", "softs", ("KC=F",)),
    AgricultureSymbol("CC", "Cocoa", "softs", ("CC=F",)),
    AgricultureSymbol("SB", "Sugar", "softs", ("SB=F",)),
    AgricultureSymbol("CT", "Cotton", "softs", ("CT=F",)),
    AgricultureSymbol("OJ", "Orange Juice", "softs", ("OJ=F",)),
    AgricultureSymbol("RS", "Canola", "softs", ()),
    AgricultureSymbol("FERT_N", "Nitrogen Proxy (CF Industries)", "fertilizer_inputs", ("CF",)),
    AgricultureSymbol("FERT_P", "Phosphate Proxy (Mosaic)", "fertilizer_inputs", ("MOS",)),
    AgricultureSymbol("FERT_K", "Potash Proxy (Nutrien)", "fertilizer_inputs", ("NTR",)),
)

MACRO_SERIES = {
    "crude_oil": ("CL=F",),
    "natural_gas": ("NG=F",),
    "heating_oil": ("HO=F",),
    "dxy": ("DX-Y.NYB", "DX=F"),
    "ten_year_yield": ("^TNX",),
    "broad_commodity": ("DBC",),
    "vix": ("^VIX",),
}


_CACHE: Dict[int, Dict[str, Any]] = {}
_CACHE_LOCK = Lock()
_CACHE_TTL_SECONDS = 15 * 60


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
    frame = frame.sort_values("date")
    return pd.Series(frame["value"].values, index=frame["date"]).astype(float)


class AgricultureUnavailable(RuntimeError):
    pass


def fetch_agriculture_data(days: int) -> Tuple[Dict[str, pd.Series], List[Dict[str, Any]], List[Dict[str, Any]]]:
    client = YahooClient()
    start = (datetime.utcnow() - timedelta(days=days + 260)).strftime("%Y-%m-%d")
    end = (datetime.utcnow() + timedelta(days=1)).strftime("%Y-%m-%d")

    today = datetime.utcnow().date()
    candidates, details, reasons = {}, {}, {}
    for instrument in AGRICULTURE_SYMBOLS:
        code = instrument.code
        tickers = instrument.tickers
        if code in ("MW", "CC"):
            tickers = (dated_contract(code, today),) + tickers
        info = {"code": code, "name": instrument.name, "group": instrument.group,
                "attempted_tickers": list(tickers)}
        details[code] = info
        # RS=F resolves to NYMEX, not the ICE Futures US canola contract.
        reasons[code] = ("No verified ICE canola feed" if code == "RS" else
                         "No usable daily history from the provider")
        for ticker in tickers:
            try:
                rows = (wheat_history(today) if code == "MW" else
                        client.fetch_series(ticker=ticker, start_date=start, end_date=end, interval="1d"))
                if any(row.get("ticker") != ticker for row in rows):
                    reasons[code] = "Wrong contract in price history"
                    continue
                series = _series_from_rows(rows)
            except (YahooClientError, TypeError, KeyError, ValueError, OSError):
                continue
            info["points"] = len(series)
            if len(series) < 30:
                reasons[code] = "Fewer than 30 daily prices"
                continue
            candidates[code] = series
            age = (today - series.index[-1].date()).days
            if not 0 <= age <= 7:
                reasons[code] = "Future session date" if age < 0 else "Last price over 7 days old"
            elif not (np.isfinite(series) & (series > 0)).all():
                reasons[code] = "Invalid daily price"
            elif (series.index[-1] - series.index[-30]).days > 60:
                reasons[code] = "Fewer than 30 recent daily prices"
            else:
                info.update(ticker=ticker, last_close_date=series.index[-1].date().isoformat(),
                            current_price=round(float(series.iloc[-1]), 4),
                            source="MIAX daily settlement" if code == "MW" else "Yahoo Finance")
                del reasons[code]
                break

    for code in duplicate_histories(candidates):
        reasons[code] = "Duplicate closing history"
    resolved = {code: series for code, series in candidates.items() if code not in reasons}
    missing, availability = [], []
    for code, info in details.items():
        if code in reasons:
            info = {key: info[key] for key in ("code", "name", "group", "attempted_tickers")}
            info.update(reason=reasons[code], status="missing", ticker=None, points=0)
            missing.append(info)
        else:
            info["status"] = "ok"
        availability.append(info)

    return resolved, availability, missing


def calculate_percent_changes(series: pd.Series) -> Dict[str, Optional[float]]:
    out: Dict[str, Optional[float]] = {}
    if series.empty:
        for lookback in LOOKBACK_WINDOWS:
            out[f"{lookback}d"] = None
        return out

    last = _safe_float(series.iloc[-1])
    for lookback in LOOKBACK_WINDOWS:
        key = f"{lookback}d"
        if last is None or len(series) <= lookback:
            out[key] = None
            continue
        prev = _safe_float(series.iloc[-(lookback + 1)])
        if prev is None or prev == 0:
            out[key] = None
            continue
        out[key] = ((last / prev) - 1.0) * 100.0
    return out


def normalize_series(changes: Dict[str, Optional[float]]) -> float:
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
    score = 50.0 + 45.0 * tanh(blended / 12.0)
    return _clamp(score, 0.0, 100.0)


def _series_volatility(series: pd.Series, lookback: int = 60) -> Optional[float]:
    if len(series) < 3:
        return None
    returns = series.pct_change().dropna().tail(lookback)
    if returns.empty:
        return None
    return float(returns.std(ddof=0) * (252.0 ** 0.5) * 100.0)


def _series_daily_returns(series: pd.Series) -> pd.Series:
    return series.pct_change().dropna()


def _effective_group_weights(group_members: Dict[str, List[str]]) -> Dict[str, float]:
    available_groups = [group for group, members in group_members.items() if members]
    if not available_groups:
        return {}
    total = sum(GROUP_WEIGHTS[group] for group in available_groups)
    if total <= 0:
        return {}
    return {group: (GROUP_WEIGHTS[group] / total) * 100.0 for group in available_groups}


def calculate_sector_scores(
    symbol_data: Dict[str, Dict[str, Any]],
    series_map: Dict[str, pd.Series],
    effective_weights: Dict[str, float],
) -> Dict[str, Dict[str, Any]]:
    group_members: Dict[str, List[str]] = {group: [] for group in GROUP_WEIGHTS.keys()}
    for code, payload in symbol_data.items():
        group_members[payload["group"]].append(code)

    groups: Dict[str, Dict[str, Any]] = {}
    for group, members in group_members.items():
        if not members or group not in effective_weights:
            continue

        lookback_changes: Dict[str, Optional[float]] = {}
        for lookback in LOOKBACK_WINDOWS:
            key = f"{lookback}d"
            values = [symbol_data[code]["changes"].get(key) for code in members]
            valid = [float(v) for v in values if v is not None]
            lookback_changes[key] = float(mean(valid)) if valid else None

        momentum_values = [symbol_data[code]["momentum_score"] for code in members]
        vol_values = [symbol_data[code]["volatility"] for code in members if symbol_data[code]["volatility"] is not None]

        breadth_candidates = []
        for code in members:
            c20 = symbol_data[code]["changes"].get("20d")
            c60 = symbol_data[code]["changes"].get("60d")
            if c20 is None and c60 is None:
                continue
            score = 0.0
            if c20 is not None:
                score += 50.0 if c20 > 0 else 0.0
            if c60 is not None:
                score += 50.0 if c60 > 0 else 0.0
            breadth_candidates.append(score)

        sorted_members = sorted(members, key=lambda code: symbol_data[code]["momentum_score"], reverse=True)
        strongest = [
            {
                "code": code,
                "name": symbol_data[code]["name"],
                "score": round(float(symbol_data[code]["momentum_score"]), 2),
                "ticker": symbol_data[code]["ticker"],
            }
            for code in sorted_members[:3]
        ]
        weakest = [
            {
                "code": code,
                "name": symbol_data[code]["name"],
                "score": round(float(symbol_data[code]["momentum_score"]), 2),
                "ticker": symbol_data[code]["ticker"],
            }
            for code in sorted_members[-3:]
        ]
        components = [
            {
                "code": code,
                "name": symbol_data[code]["name"],
                "score": round(float(symbol_data[code]["momentum_score"]), 2),
                "ticker": symbol_data[code]["ticker"],
                "changes": {
                    key: (round(value, 2) if value is not None else None)
                    for key, value in symbol_data[code]["changes"].items()
                },
                "volatility": round(float(symbol_data[code]["volatility"]), 2) if symbol_data[code]["volatility"] is not None else None,
            }
            for code in sorted_members
        ]

        groups[group] = {
            "group": group,
            "label": GROUP_LABELS[group],
            "effective_weight": round(effective_weights[group], 2),
            "symbol_count": len(members),
            "group_composite": round(float(mean(momentum_values)), 2),
            "changes": {k: (round(v, 2) if v is not None else None) for k, v in lookback_changes.items()},
            "volatility": round(float(mean(vol_values)), 2) if vol_values else None,
            "breadth_score": round(float(mean(breadth_candidates)), 2) if breadth_candidates else None,
            "strongest": strongest,
            "weakest": weakest,
            "components": components,
            "stability_contribution": 0.0,
        }

    return groups


def _group_return_series(groups: Dict[str, Dict[str, Any]], symbol_data: Dict[str, Dict[str, Any]], series_map: Dict[str, pd.Series]) -> Dict[str, pd.Series]:
    out: Dict[str, pd.Series] = {}
    for group in groups.keys():
        members = [code for code, payload in symbol_data.items() if payload["group"] == group]
        if not members:
            continue
        # A dollar bushel, a cent per pound and a dollar tonne cannot be
        # averaged. As in the long view, equal-weight changes within each group.
        # A new or absent settlement must not move a group by changing its divisor.
        frame = pd.DataFrame({code: _series_daily_returns(series_map[code])
                              for code in members if code in series_map})
        if frame.empty:
            continue
        returns = frame.mean(axis=1, skipna=True).dropna()
        if not returns.empty:
            out[group] = returns
    return out


def _composite_return_series(group_returns: Dict[str, pd.Series], effective_weights: Dict[str, float]) -> pd.Series:
    if not group_returns:
        return pd.Series(dtype="float64")
    frame = pd.DataFrame(group_returns).dropna(how="all")
    if frame.empty:
        return pd.Series(dtype="float64")
    weighted = pd.Series(0.0, index=frame.index)
    total = 0.0
    for group, weight in effective_weights.items():
        if group not in frame.columns:
            continue
        weighted = weighted.add(frame[group].fillna(0.0) * (weight / 100.0), fill_value=0.0)
        total += weight / 100.0
    if total <= 0:
        return pd.Series(dtype="float64")
    return weighted / total


def calculate_correlation_matrix(
    group_returns: Dict[str, pd.Series],
    symbol_returns: Dict[str, pd.Series],
    composite_returns: pd.Series,
    macro_returns: Dict[str, pd.Series],
) -> Dict[str, Any]:
    windows = [20, 60, 120]
    frame = pd.DataFrame(group_returns)
    matrices: Dict[str, List[Dict[str, Any]]] = {}

    for window in windows:
        rows: List[Dict[str, Any]] = []
        if not frame.empty:
            corr = frame.tail(window).corr()
            for row_name in corr.index:
                row_values: Dict[str, Optional[float]] = {}
                for col_name in corr.columns:
                    value = _safe_float(corr.loc[row_name, col_name])
                    row_values[col_name] = round(value, 3) if value is not None else None
                rows.append({"row": row_name, "values": row_values})
        matrices[str(window)] = rows

    def pair_corr(left: Optional[pd.Series], right: Optional[pd.Series], window: int) -> Optional[float]:
        if left is None or right is None:
            return None
        joined = pd.concat([left, right], axis=1).dropna().tail(window)
        if len(joined) < max(8, int(window * 0.4)):
            return None
        value = _safe_float(joined.iloc[:, 0].corr(joined.iloc[:, 1]))
        return round(value, 3) if value is not None else None

    pair_insights: Dict[str, Dict[str, Optional[float]]] = {}
    for window in windows:
        key = str(window)
        pair_insights[key] = {
            "grains_vs_livestock": pair_corr(group_returns.get("grains_oilseeds"), group_returns.get("livestock"), window),
            "grains_vs_soybean_oil": pair_corr(group_returns.get("grains_oilseeds"), symbol_returns.get("ZL"), window),
            "grains_vs_fertilizer": pair_corr(group_returns.get("grains_oilseeds"), group_returns.get("fertilizer_inputs"), window),
            "soybean_oil_vs_crude_oil": pair_corr(symbol_returns.get("ZL"), macro_returns.get("crude_oil"), window),
            "livestock_vs_corn": pair_corr(group_returns.get("livestock"), symbol_returns.get("ZC"), window),
            "softs_vs_dxy": pair_corr(group_returns.get("softs"), macro_returns.get("dxy"), window),
            "agriculture_vs_energy_composite": pair_corr(composite_returns, macro_returns.get("energy_composite"), window),
        }

    return {
        "group_matrix": matrices,
        "pair_insights": pair_insights,
    }


def _trend_agreement_score(groups: Dict[str, Dict[str, Any]], composite_change_20d: Optional[float]) -> float:
    if not groups or composite_change_20d is None:
        return 50.0
    comp_sign = 0 if abs(composite_change_20d) < 0.2 else (1 if composite_change_20d > 0 else -1)
    if comp_sign == 0:
        return 55.0
    matches = 0
    total = 0
    for group in groups.values():
        change = group["changes"].get("20d")
        if change is None:
            continue
        sign = 0 if abs(change) < 0.2 else (1 if change > 0 else -1)
        if sign == 0:
            continue
        total += 1
        if sign == comp_sign:
            matches += 1
    if total == 0:
        return 50.0
    return _clamp((matches / total) * 100.0, 0.0, 100.0)


def _volatility_stability_score(composite_returns: pd.Series) -> float:
    if composite_returns.empty:
        return 50.0
    daily_std_pct = float(composite_returns.tail(60).std(ddof=0) * 100.0)
    score = 100.0 - (daily_std_pct / 3.0) * 100.0
    return _clamp(score, 0.0, 100.0)


def _correlation_stability_score(group_returns: Dict[str, pd.Series]) -> float:
    if len(group_returns) < 2:
        return 50.0
    frame = pd.DataFrame(group_returns).dropna().tail(60)
    if frame.shape[0] < 12:
        return 50.0
    corr = frame.corr().values
    upper = corr[np.triu_indices_from(corr, k=1)]
    if upper.size == 0:
        return 50.0
    avg_corr = float(np.mean(upper))
    dispersion = float(np.std(upper))
    score = ((avg_corr + 1.0) / 2.0) * 100.0 - dispersion * 25.0
    return _clamp(score, 0.0, 100.0)


def _breadth_score(symbol_data: Dict[str, Dict[str, Any]]) -> float:
    points: List[float] = []
    for payload in symbol_data.values():
        c20 = payload["changes"].get("20d")
        c60 = payload["changes"].get("60d")
        if c20 is None and c60 is None:
            continue
        score = 0.0
        if c20 is not None:
            score += 50.0 if c20 > 0 else 0.0
        if c60 is not None:
            score += 50.0 if c60 > 0 else 0.0
        points.append(score)
    if not points:
        return 50.0
    return _clamp(float(mean(points)), 0.0, 100.0)


def _momentum_consistency_score(symbol_data: Dict[str, Dict[str, Any]]) -> float:
    per_symbol: List[float] = []
    for payload in symbol_data.values():
        signs: List[int] = []
        for key in ["5d", "20d", "60d", "120d"]:
            value = payload["changes"].get(key)
            if value is None:
                continue
            signs.append(1 if value > 0 else -1 if value < 0 else 0)
        if len(signs) < 2:
            continue
        agreement = max(signs.count(-1), signs.count(0), signs.count(1)) / len(signs)
        per_symbol.append(agreement * 100.0)
    if not per_symbol:
        return 50.0
    return _clamp(float(mean(per_symbol)), 0.0, 100.0)


def _cross_sector_divergence_penalty(groups: Dict[str, Dict[str, Any]]) -> float:
    changes = [group["changes"].get("20d") for group in groups.values() if group["changes"].get("20d") is not None]
    if len(changes) < 2:
        return 0.0
    dispersion = float(np.std(changes))
    opposed = any(c > 0 for c in changes) and any(c < 0 for c in changes)
    penalty = dispersion * 1.1 + (6.0 if opposed else 0.0)
    return _clamp(penalty, 0.0, 25.0)


def calculate_stability_score(
    groups: Dict[str, Dict[str, Any]],
    symbol_data: Dict[str, Dict[str, Any]],
    composite_returns: pd.Series,
    correlation_score: float,
) -> Dict[str, float]:
    composite_change_20d = None
    if not composite_returns.empty:
        composite_index = (1.0 + composite_returns).cumprod()
        if len(composite_index) > 20:
            composite_change_20d = ((composite_index.iloc[-1] / composite_index.iloc[-21]) - 1.0) * 100.0

    trend_agreement = _trend_agreement_score(groups, composite_change_20d)
    volatility_stability = _volatility_stability_score(composite_returns)
    breadth = _breadth_score(symbol_data)
    momentum_consistency = _momentum_consistency_score(symbol_data)
    divergence_penalty = _cross_sector_divergence_penalty(groups)

    score = (
        0.25 * trend_agreement
        + 0.20 * volatility_stability
        + 0.20 * correlation_score
        + 0.20 * breadth
        + 0.15 * momentum_consistency
        - divergence_penalty
    )

    return {
        "trend_agreement": round(trend_agreement, 2),
        "volatility_stability": round(volatility_stability, 2),
        "correlation_stability": round(correlation_score, 2),
        "breadth": round(breadth, 2),
        "momentum_consistency": round(momentum_consistency, 2),
        "divergence_penalty": round(divergence_penalty, 2),
        "stability_score": round(_clamp(score, 0.0, 100.0), 2),
    }


def classify_agriculture_regime(
    stability_score: float,
    composite_change_20d: Optional[float],
    volatility_stability: float,
    breadth: float,
    correlation_stability: float,
) -> str:
    change = composite_change_20d if composite_change_20d is not None else 0.0

    if volatility_stability < 28.0 and correlation_stability < 35.0 and abs(change) > 2.5:
        return "Shock Risk"

    if abs(change) < 1.0:
        return "Rotation / Mixed"

    if change > 0:
        if stability_score >= 65.0 and breadth >= 55.0 and volatility_stability >= 50.0:
            return "Stable Expansion"
        return "Unstable Expansion"

    if stability_score >= 65.0 and breadth <= 45.0 and volatility_stability >= 50.0:
        return "Stable Contraction"
    return "Unstable Contraction"


def _calc_change_from_returns(returns: pd.Series, lookback: int) -> Optional[float]:
    if len(returns) < lookback:
        return None
    index = (1.0 + returns).cumprod()
    if len(index) <= lookback:
        return None
    return ((index.iloc[-1] / index.iloc[-(lookback + 1)]) - 1.0) * 100.0


def _fetch_macro_returns(days: int) -> Tuple[Dict[str, pd.Series], List[str]]:
    client = YahooClient()
    start = (datetime.utcnow() - timedelta(days=days + 260)).strftime("%Y-%m-%d")
    end = (datetime.utcnow() + timedelta(days=1)).strftime("%Y-%m-%d")

    returns: Dict[str, pd.Series] = {}
    missing: List[str] = []

    for key, tickers in MACRO_SERIES.items():
        resolved = None
        for ticker in tickers:
            try:
                rows = client.fetch_series(ticker=ticker, start_date=start, end_date=end, interval="1d")
                series = _series_from_rows(rows)
                if len(series) >= 20:
                    resolved = _series_daily_returns(series)
                    break
            except Exception:
                continue
        if resolved is None or resolved.empty:
            missing.append(key)
            continue
        returns[key] = resolved

    energy_parts = [returns.get("crude_oil"), returns.get("natural_gas"), returns.get("heating_oil")]
    available_parts = [s for s in energy_parts if s is not None and not s.empty]
    if available_parts:
        returns["energy_composite"] = pd.concat(available_parts, axis=1).mean(axis=1).dropna()
    else:
        missing.append("energy_composite")

    return returns, missing


def _macro_pressure(macro_returns: Dict[str, pd.Series], special_signals: Dict[str, Any]) -> Dict[str, Any]:
    def change_key(key: str, lookback: int = 20) -> Optional[float]:
        series = macro_returns.get(key)
        if series is None or series.empty:
            return None
        return _calc_change_from_returns(series, lookback)

    crude_20 = change_key("crude_oil")
    gas_20 = change_key("natural_gas")
    heating_20 = change_key("heating_oil")
    dxy_20 = change_key("dxy")
    tnx_20 = change_key("ten_year_yield")

    def pressure_text(name: str, value: Optional[float], positive_pressure: bool = True) -> Dict[str, Any]:
        if value is None:
            return {"name": name, "status": "insufficient data", "change_20d": None}
        pressure = value > 0 if positive_pressure else value < 0
        return {
            "name": name,
            "status": "pressuring" if pressure else "supportive",
            "change_20d": round(value, 2),
        }

    energy_blend = None
    energy_inputs = [v for v in [crude_20, gas_20, heating_20] if v is not None]
    if energy_inputs:
        energy_blend = float(mean(energy_inputs))

    return {
        "energy_prices": pressure_text("Energy Prices", energy_blend, positive_pressure=True),
        "dollar_strength": pressure_text("Dollar Index", dxy_20, positive_pressure=True),
        "interest_rates": pressure_text("10Y Yield", tnx_20, positive_pressure=True),
        "biofuel_proxy": {
            "name": "Soybean Oil vs Grains",
            "status": special_signals["soybean_oil_vs_grains"]["interpretation"],
            "spread_20d": special_signals["soybean_oil_vs_grains"]["spread_20d"],
        },
        "weather_stress": {
            "name": "Weather-sensitive stress",
            "status": "not included in v1 price-only model",
            "change_20d": None,
        },
        "input_costs": {
            "name": "Fertilizer / Inputs",
            "status": "included where symbols are supported",
            "change_20d": None,
        },
    }


def _special_signals(symbol_data: Dict[str, Dict[str, Any]], groups: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    zl_change = symbol_data.get("ZL", {}).get("changes", {}).get("20d")
    grains_changes = [
        symbol_data.get(code, {}).get("changes", {}).get("20d")
        for code in ["ZS", "ZC", "ZW", "KE"]
    ]
    grains_valid = [float(v) for v in grains_changes if v is not None]
    grains_avg = float(mean(grains_valid)) if grains_valid else None

    spread_20d = None
    if zl_change is not None and grains_avg is not None:
        spread_20d = float(zl_change - grains_avg)

    if spread_20d is None:
        spread_text = "insufficient data"
    elif spread_20d > 1.5:
        spread_text = "positive and rising: energy/biofuel pressure may be supporting agriculture"
    elif spread_20d < -1.5:
        spread_text = "negative and falling: grain weakness may be broadening"
    else:
        spread_text = "mixed / divergent: soybean oil and grains are not in a clean trend agreement"

    grains_group = groups.get("grains_oilseeds")
    livestock_group = groups.get("livestock")
    grains_strength = grains_group["changes"].get("20d") if grains_group else None
    livestock_strength = livestock_group["changes"].get("20d") if livestock_group else None

    feed_spread = None
    if grains_strength is not None and livestock_strength is not None:
        feed_spread = float(grains_strength - livestock_strength)

    if feed_spread is None:
        feed_text = "insufficient data"
    elif feed_spread > 1.0:
        feed_text = "grains rising faster than livestock: potential margin pressure"
    elif feed_spread < -1.0:
        feed_text = "livestock outperforming grains: feed-cost pressure appears absorbed"
    else:
        feed_text = "both markets are moving in a similar range"

    return {
        "soybean_oil_vs_grains": {
            "spread_20d": round(spread_20d, 2) if spread_20d is not None else None,
            "soybean_oil_20d": round(float(zl_change), 2) if zl_change is not None else None,
            "avg_grains_20d": round(grains_avg, 2) if grains_avg is not None else None,
            "interpretation": spread_text,
        },
        "livestock_feed_margin_pressure": {
            "spread_20d": round(feed_spread, 2) if feed_spread is not None else None,
            "grains_20d": round(float(grains_strength), 2) if grains_strength is not None else None,
            "livestock_20d": round(float(livestock_strength), 2) if livestock_strength is not None else None,
            "interpretation": feed_text,
        },
    }


def generate_agriculture_summary(
    regime: str,
    stability_score: float,
    groups: Dict[str, Dict[str, Any]],
    strongest: List[Dict[str, Any]],
    weakest: List[Dict[str, Any]],
    correlation_score: float,
) -> str:
    top_group = None
    if groups:
        top_group = max(groups.values(), key=lambda g: g["group_composite"])

    weakest_group = None
    if groups:
        weakest_group = min(groups.values(), key=lambda g: g["group_composite"])

    strongest_text = ", ".join(item["code"] for item in strongest[:3]) if strongest else "n/a"
    weakest_text = ", ".join(item["code"] for item in weakest[:3]) if weakest else "n/a"
    lead_text = top_group["label"] if top_group else "available groups"
    lag_text = weakest_group["label"] if weakest_group else "available groups"

    return (
        f"Agriculture is in {regime}. Stability is {stability_score:.1f}/100, "
        f"with correlation stability near {correlation_score:.1f}. "
        f"Leadership is centered in {lead_text} while {lag_text} is lagging. "
        f"Strongest symbols: {strongest_text}. Weakest symbols: {weakest_text}."
    )


def _build_component_history(
    series_map: Dict[str, pd.Series],
    group_returns: Dict[str, pd.Series],
    composite_returns: pd.Series,
    days: int,
) -> List[Dict[str, Any]]:
    if composite_returns.empty:
        return []

    prices = pd.DataFrame(series_map).sort_index().ffill().dropna(how="all")
    if prices.empty:
        return []

    composite_index = (1.0 + composite_returns).cumprod()
    comp20 = (composite_index / composite_index.shift(20) - 1.0) * 100.0
    comp_vol = composite_returns.rolling(60).std(ddof=0) * 100.0

    group20: Dict[str, pd.Series] = {}
    for group, returns in group_returns.items():
        group_index = (1.0 + returns).cumprod()
        group20[group] = (group_index / group_index.shift(20) - 1.0) * 100.0

    ch5 = (prices / prices.shift(5) - 1.0) * 100.0
    ch20 = (prices / prices.shift(20) - 1.0) * 100.0
    ch60 = (prices / prices.shift(60) - 1.0) * 100.0
    ch120 = (prices / prices.shift(120) - 1.0) * 100.0

    group_frame = pd.DataFrame(group_returns).dropna(how="all")

    points: List[Dict[str, Any]] = []
    for timestamp in composite_returns.index:
        vol = _safe_float(comp_vol.get(timestamp))
        vol_score = _clamp(100.0 - ((vol or 0.0) / 3.0) * 100.0, 0.0, 100.0) if vol is not None else 50.0

        comp20_value = _safe_float(comp20.get(timestamp))
        comp_sign = 0 if comp20_value is None or abs(comp20_value) < 0.2 else (1 if comp20_value > 0 else -1)

        trend_total = 0
        trend_match = 0
        group_changes_today: List[float] = []
        if comp_sign != 0:
            for series in group20.values():
                gv = _safe_float(series.get(timestamp))
                if gv is None:
                    continue
                group_changes_today.append(gv)
                gsign = 0 if abs(gv) < 0.2 else (1 if gv > 0 else -1)
                if gsign == 0:
                    continue
                trend_total += 1
                if gsign == comp_sign:
                    trend_match += 1
            trend_score = _clamp((trend_match / trend_total) * 100.0, 0.0, 100.0) if trend_total else 50.0
        else:
            trend_score = 55.0
            for series in group20.values():
                gv = _safe_float(series.get(timestamp))
                if gv is not None:
                    group_changes_today.append(gv)

        window = group_frame.loc[:timestamp].tail(60)
        if window.shape[1] >= 2 and window.shape[0] >= 12:
            corr = window.corr().values
            upper = corr[np.triu_indices_from(corr, k=1)]
            if upper.size > 0:
                avg_corr = float(np.mean(upper))
                dispersion = float(np.std(upper))
                corr_score = _clamp(((avg_corr + 1.0) / 2.0) * 100.0 - dispersion * 25.0, 0.0, 100.0)
            else:
                corr_score = 50.0
        else:
            corr_score = 50.0

        def sign_score(value: Optional[float]) -> Optional[float]:
            if value is None:
                return None
            return 50.0 if value > 0 else 0.0

        breadth_values: List[float] = []
        for code in prices.columns:
            v20 = _safe_float(ch20[code].get(timestamp)) if code in ch20.columns else None
            v60 = _safe_float(ch60[code].get(timestamp)) if code in ch60.columns else None
            if v20 is None and v60 is None:
                continue
            s = 0.0
            if v20 is not None:
                s += sign_score(v20) or 0.0
            if v60 is not None:
                s += sign_score(v60) or 0.0
            breadth_values.append(s)
        breadth_score = _clamp(float(mean(breadth_values)), 0.0, 100.0) if breadth_values else 50.0

        momentum_values: List[float] = []
        for code in prices.columns:
            values = [
                _safe_float(ch5[code].get(timestamp)) if code in ch5.columns else None,
                _safe_float(ch20[code].get(timestamp)) if code in ch20.columns else None,
                _safe_float(ch60[code].get(timestamp)) if code in ch60.columns else None,
                _safe_float(ch120[code].get(timestamp)) if code in ch120.columns else None,
            ]
            signs: List[int] = []
            for value in values:
                if value is None:
                    continue
                signs.append(1 if value > 0 else -1 if value < 0 else 0)
            if len(signs) < 2:
                continue
            agreement = max(signs.count(-1), signs.count(0), signs.count(1)) / len(signs)
            momentum_values.append(agreement * 100.0)
        momentum_score = _clamp(float(mean(momentum_values)), 0.0, 100.0) if momentum_values else 50.0

        if len(group_changes_today) >= 2:
            dispersion = float(np.std(group_changes_today))
            opposed = any(v > 0 for v in group_changes_today) and any(v < 0 for v in group_changes_today)
            divergence_penalty = _clamp(dispersion * 1.1 + (6.0 if opposed else 0.0), 0.0, 25.0)
        else:
            divergence_penalty = 0.0

        stability_score = _clamp(
            0.25 * trend_score
            + 0.20 * vol_score
            + 0.20 * corr_score
            + 0.20 * breadth_score
            + 0.15 * momentum_score
            - divergence_penalty,
            0.0,
            100.0,
        )

        points.append(
            {
                "date": timestamp.strftime("%Y-%m-%d"),
                "trend_agreement": round(trend_score, 2),
                "volatility_stability": round(vol_score, 2),
                "correlation_stability": round(corr_score, 2),
                "breadth": round(breadth_score, 2),
                "momentum_consistency": round(momentum_score, 2),
                "divergence_penalty": round(divergence_penalty, 2),
                "stability_score": round(stability_score, 2),
            }
        )

    if len(points) > days:
        return points[-days:]
    return points


def calculate_composite_index(days: int = 365) -> Dict[str, Any]:
    with _CACHE_LOCK:
        cached = _CACHE.get(days)
        if cached and (datetime.utcnow() - cached["timestamp"]).total_seconds() <= _CACHE_TTL_SECONDS:
            return cached["payload"]

    series_map, availability, missing_symbols = fetch_agriculture_data(days)

    if not series_map:
        raise AgricultureUnavailable("No usable agriculture prices")

    symbol_data: Dict[str, Dict[str, Any]] = {}
    for instrument in AGRICULTURE_SYMBOLS:
        series = series_map.get(instrument.code)
        if series is None:
            continue
        changes = calculate_percent_changes(series)
        symbol_data[instrument.code] = {
            "code": instrument.code,
            "name": instrument.name,
            "group": instrument.group,
            "ticker": next((item["ticker"] for item in availability if item["code"] == instrument.code), None),
            "changes": changes,
            "momentum_score": normalize_series(changes),
            "volatility": _series_volatility(series),
        }

    group_members: Dict[str, List[str]] = {group: [] for group in GROUP_WEIGHTS.keys()}
    for code, payload in symbol_data.items():
        group_members[payload["group"]].append(code)

    effective_weights = _effective_group_weights(group_members)
    groups = calculate_sector_scores(symbol_data, series_map, effective_weights)

    group_returns = _group_return_series(groups, symbol_data, series_map)
    symbol_returns = {code: _series_daily_returns(series) for code, series in series_map.items()}
    composite_returns = _composite_return_series(group_returns, effective_weights)

    macro_returns, missing_macro = _fetch_macro_returns(days)
    correlations = calculate_correlation_matrix(group_returns, symbol_returns, composite_returns, macro_returns)

    correlation_score = _correlation_stability_score(group_returns)
    stability_components = calculate_stability_score(groups, symbol_data, composite_returns, correlation_score)
    stability_score = stability_components["stability_score"]

    composite_changes: Dict[str, Optional[float]] = {}
    for lookback in LOOKBACK_WINDOWS:
        composite_changes[f"{lookback}d"] = _calc_change_from_returns(composite_returns, lookback)

    regime = classify_agriculture_regime(
        stability_score=stability_score,
        composite_change_20d=composite_changes.get("20d"),
        volatility_stability=stability_components["volatility_stability"],
        breadth=stability_components["breadth"],
        correlation_stability=stability_components["correlation_stability"],
    )

    for group in groups.values():
        corr = None
        series = group_returns.get(group["group"])
        if series is not None and not composite_returns.empty:
            joined = pd.concat([series, composite_returns], axis=1).dropna().tail(120)
            if len(joined) >= 20:
                corr_val = _safe_float(joined.iloc[:, 0].corr(joined.iloc[:, 1]))
                corr = round(corr_val, 3) if corr_val is not None else None
        group["correlation_to_composite"] = corr
        trend_component = group["breadth_score"] if group["breadth_score"] is not None else 50.0
        group["stability_contribution"] = round((group["effective_weight"] / 100.0) * trend_component, 2)

    sorted_symbols = sorted(symbol_data.values(), key=lambda payload: payload["momentum_score"], reverse=True)
    strongest = [
        {
            "code": payload["code"],
            "name": payload["name"],
            "group": payload["group"],
            "score": round(float(payload["momentum_score"]), 2),
        }
        for payload in sorted_symbols[:3]
    ]
    weakest = [
        {
            "code": payload["code"],
            "name": payload["name"],
            "group": payload["group"],
            "score": round(float(payload["momentum_score"]), 2),
        }
        for payload in sorted_symbols[-3:]
    ]

    special = _special_signals(symbol_data, groups)
    macro_pressure = _macro_pressure(macro_returns, special)

    component_history = _build_component_history(
        series_map=series_map,
        group_returns=group_returns,
        composite_returns=composite_returns,
        days=days,
    )

    index_history: List[Dict[str, Any]] = []
    if not composite_returns.empty:
        index_series = (1.0 + composite_returns).cumprod()
        index_series = index_series.tail(days)
        if not index_series.empty:
            index_series = (index_series / index_series.iloc[0]) * 100.0
        for timestamp, value in index_series.items():
            index_history.append({"date": timestamp.strftime("%Y-%m-%d"), "value": round(float(value), 2)})

    summary = generate_agriculture_summary(
        regime=regime,
        stability_score=stability_score,
        groups=groups,
        strongest=strongest,
        weakest=weakest,
        correlation_score=stability_components["correlation_stability"],
    )

    payload = {
        "as_of": datetime.utcnow().isoformat(),
        "regime_label": regime,
        "stability_score": stability_score,
        "stability_components": stability_components,
        "component_history": component_history,
        "summary": summary,
        "composite": {
            "group_weights": {group: round(weight, 2) for group, weight in effective_weights.items()},
            "changes": {
                key: (round(value, 2) if value is not None else None)
                for key, value in composite_changes.items()
            },
            "history": index_history,
            "volatility": round(float(composite_returns.tail(60).std(ddof=0) * 100.0), 3)
            if not composite_returns.empty
            else None,
        },
        "groups": sorted(groups.values(), key=lambda item: item["effective_weight"], reverse=True),
        "correlations": correlations,
        "macro_pressure": macro_pressure,
        "special_signals": special,
        "strongest_markets": strongest,
        "weakest_markets": weakest,
        "availability": {
            "symbols": availability,
            "missing_symbols": missing_symbols,
            "missing_macro_series": missing_macro,
            "available_group_count": len(groups),
            "total_configured_symbols": len(AGRICULTURE_SYMBOLS),
            "available_symbol_count": len(symbol_data),
        },
        "warnings": [
            "This is a macro diagnostic and not a trading signal.",
            "Unsupported symbols are skipped and group weights are automatically redistributed.",
        ],
    }

    with _CACHE_LOCK:
        _CACHE[days] = {"timestamp": datetime.utcnow(), "payload": payload}

    return payload


_LONG_VIEW_SYMBOLS: Dict[str, Tuple[str, str]] = {
    "ZS": ("ZS=F", "grains"),
    "ZC": ("ZC=F", "grains"),
    "ZW": ("ZW=F", "grains"),
    "ZL": ("ZL=F", "grains"),
    "ZM": ("ZM=F", "grains"),
    "LE": ("LE=F", "livestock"),
    "HE": ("HE=F", "livestock"),
    "KC": ("KC=F", "softs"),
    "CC": ("CC=F", "softs"),
    "SB": ("SB=F", "softs"),
    "CT": ("CT=F", "softs"),
}
_LONG_VIEW_GROUP_WEIGHTS: Dict[str, float] = {
    "grains": 0.50,
    "livestock": 0.25,
    "softs": 0.25,
}
_LONG_VIEW_CACHE: Dict[str, Any] = {}
_LONG_VIEW_CACHE_LOCK = Lock()


def build_agriculture_long_view(years: int = 30) -> List[Dict[str, Any]]:
    """Monthly agriculture stability history for long-horizon views.

    Uses a vectorized, simplified stability model on monthly data — suitable
    for identifying multi-year regime parallels.  Not directly comparable to
    the daily stability score but shares the same conceptual structure.
    """
    with _LONG_VIEW_CACHE_LOCK:
        cached = _LONG_VIEW_CACHE.get("data")
        if cached and (datetime.utcnow() - cached["timestamp"]).total_seconds() <= 3600:
            return cached["payload"]

    start = (datetime.utcnow() - timedelta(days=years * 365 + 90)).strftime("%Y-%m-%d")
    end = (datetime.utcnow() + timedelta(days=1)).strftime("%Y-%m-%d")

    client = YahooClient()
    series_map: Dict[str, pd.Series] = {}
    symbol_groups: Dict[str, str] = {}

    for code, (ticker, grp) in _LONG_VIEW_SYMBOLS.items():
        try:
            rows = client.fetch_series(ticker=ticker, start_date=start, end_date=end, interval="1mo")
            s = pd.Series(
                {pd.Timestamp(r["date"]): r["value"] for r in rows if r.get("value") is not None}
            ).sort_index()
            if len(s) >= 24:
                series_map[code] = s
                symbol_groups[code] = grp
        except Exception:
            pass

    if not series_map:
        return []

    df = pd.DataFrame(series_map).sort_index().ffill().dropna(how="all")
    returns = df.pct_change().dropna(how="all")

    # Group return series (equal-weight within group)
    group_returns: Dict[str, pd.Series] = {}
    for grp in _LONG_VIEW_GROUP_WEIGHTS:
        members = [c for c in returns.columns if symbol_groups.get(c) == grp]
        if members:
            group_returns[grp] = returns[members].mean(axis=1)

    # Composite monthly return (group-weighted)
    composite_ret = pd.Series(0.0, index=returns.index, dtype=float)
    total_w = 0.0
    for grp, w in _LONG_VIEW_GROUP_WEIGHTS.items():
        gs = group_returns.get(grp)
        if gs is not None and not gs.empty:
            composite_ret = composite_ret.add(gs * w, fill_value=0.0)
            total_w += w
    if total_w > 0:
        composite_ret = composite_ret / total_w

    composite_idx = (1.0 + composite_ret).cumprod() * 100.0
    comp12 = (composite_idx / composite_idx.shift(12) - 1.0) * 100.0

    # Volatility score: 12-month rolling std; ~5% monthly std → score 0
    vol_12m = composite_ret.rolling(12).std(ddof=0)
    vol_score = (100.0 - (vol_12m / 0.05) * 100.0).clip(0.0, 100.0).fillna(50.0)

    # Breadth: fraction of symbols positive this month
    breadth = (returns > 0).mean(axis=1) * 100.0

    # Trend agreement: fraction of groups aligned with composite 12m direction
    group_12m: Dict[str, pd.Series] = {}
    for grp, gs in group_returns.items():
        g_idx = (1.0 + gs).cumprod()
        group_12m[grp] = (g_idx / g_idx.shift(12) - 1.0) * 100.0

    comp_sign = comp12.apply(lambda v: 0 if pd.isna(v) or abs(v) < 0.5 else (1 if v > 0 else -1))

    trend_frames: List[pd.Series] = []
    for grp, g12 in group_12m.items():
        g_sign = g12.apply(lambda v: 0 if pd.isna(v) or abs(v) < 0.5 else (1 if v > 0 else -1))
        trend_frames.append((g_sign == comp_sign).where(comp_sign != 0).astype(float))

    if trend_frames:
        trend_agreement = pd.concat(trend_frames, axis=1).mean(axis=1) * 100.0
        trend_agreement = trend_agreement.where(comp_sign != 0, other=55.0).fillna(55.0).clip(0.0, 100.0)
    else:
        trend_agreement = pd.Series(55.0, index=returns.index)

    stability = (
        0.35 * trend_agreement
        + 0.35 * vol_score
        + 0.30 * breadth
    ).clip(0.0, 100.0)

    result: List[Dict[str, Any]] = []
    for ts in composite_ret.index:
        stab = stability.get(ts)
        comp = composite_idx.get(ts)
        if stab is None or pd.isna(stab) or comp is None or pd.isna(comp):
            continue
        result.append({
            "date": ts.strftime("%Y-%m-%d"),
            "stability_score": round(float(stab), 2),
            "composite_value": round(float(comp), 2),
        })

    with _LONG_VIEW_CACHE_LOCK:
        _LONG_VIEW_CACHE["data"] = {"timestamp": datetime.utcnow(), "payload": result}

    return result
