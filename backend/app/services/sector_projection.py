"""
Sector Projection Service (Option B)

This service implements a transparent, rules-based scoring system for evaluating sector ETF
performance across multiple time horizons. Unlike black-box machine learning approaches,
every score component is calculable and interpretable by analysts.

Key Features:
- Multi-horizon analysis: 3-month, 6-month, and 12-month projections
- Four weighted scoring components: Trend (45%), Relative Strength (30%), Risk (20%), Regime (5%)
- Regime-aware adjustments: Favors defensive sectors in RED markets, cyclical in GREEN
- Transparent peer scoring: rank and robust magnitude blended on a 0-100 scale
- Classification system: Winner (top 3), Neutral (middle 5), Loser (bottom 3)

Designed for extensibility - Option A machine learning overlay can be added in future.
"""
import numpy as np
import pandas as pd
from datetime import datetime, timedelta
from typing import List, Dict, Any, Optional, Tuple
from app.services.ingestion.yahoo_client import YahooClient
from app.models.sector_projection import SectorProjectionRun, SectorProjectionValue
import logging

# =============================================================================
# CONFIGURATION CONSTANTS
# =============================================================================

# 11 SPDR Sector Select ETFs covering all GICS sectors
SECTOR_ETFS = [
    {"symbol": "XLE", "name": "Energy"},
    {"symbol": "XLF", "name": "Financials"},
    {"symbol": "XLK", "name": "Technology"},
    {"symbol": "XLY", "name": "Consumer Discretionary"},
    {"symbol": "XLP", "name": "Consumer Staples"},
    {"symbol": "XLV", "name": "Health Care"},
    {"symbol": "XLI", "name": "Industrials"},
    {"symbol": "XLU", "name": "Utilities"},
    {"symbol": "XLB", "name": "Materials"},
    {"symbol": "XLRE", "name": "Real Estate"},
    {"symbol": "XLC", "name": "Communication Services"},
]
# Benchmark for relative strength calculations
BENCHMARK = {"symbol": "SPY", "name": "S&P 500"}

# Time horizons mapped to trading days (assuming ~252 trading days per year)
HORIZONS = {
    "T": 0,    # Today (uses T_WINDOW_DAYS for calculation)
    "3m": 63,
    "6m": 126,
    "12m": 252,
}
T_WINDOW_DAYS = 21

# Model versioning for tracking projection methodology changes
MODEL_VERSION = "option_b_v2"

# A rank-only score cannot move while a sector remains first (or last), even
# when its return, relative strength, or risk changes materially. Preserve the
# cross-sectional ranking signal while allowing the distance from peers to
# affect the score.
PEER_RANK_WEIGHT = 0.55
PEER_MAGNITUDE_WEIGHT = 0.45
ROBUST_Z_TANH_SCALE = 2.5

# Score component weights - sum to 1.0 for final scoring
# These weights reflect relative importance of each factor in sector evaluation
WEIGHTS = {
    "trend": 0.45,
    "rel_strength": 0.30,
    "risk": 0.20,
    "regime": 0.05,
}

EXPECTED_SECTOR_SYMBOLS = {etf["symbol"] for etf in SECTOR_ETFS}
BLOCKING_DATA_WARNING_TYPES = {
    "empty_sector_projection_run",
    "missing_sector_projections",
    "partial_sector_metrics",
    "invalid_sector_metrics",
}
QUALITY_STATUS_BLOCKED = "blocked"
QUALITY_STATUS_WARNING = "warning"
QUALITY_STATUS_VALID = "valid"

# =============================================================================
# CORE PROJECTION COMPUTATION
# =============================================================================

logger = logging.getLogger(__name__)


def _continuous_peer_score(series: pd.Series, *, invert: bool = False) -> pd.Series:
    """Blend peer order with robust distance from the peer median.

    The ordinal component preserves the sector ordering analysts expect. The
    magnitude component uses a median/MAD z-score passed through tanh, which
    keeps outliers bounded without pinning every best/worst sector to 100/0.
    """
    values = pd.to_numeric(series, errors="coerce").replace([np.inf, -np.inf], np.nan)
    if not values.notna().any():
        return pd.Series(50.0, index=series.index, dtype=float)

    values = values.fillna(float(values.median()))
    if len(values) <= 1:
        ordinal = pd.Series(50.0, index=values.index, dtype=float)
    else:
        ordinal = 100.0 * (values.rank(method="average") - 1.0) / (len(values) - 1.0)

    median = float(values.median())
    mad = float((values - median).abs().median())
    scale = 1.4826 * mad
    if not np.isfinite(scale) or scale <= 1e-12:
        scale = float(values.std(ddof=0))

    if not np.isfinite(scale) or scale <= 1e-12:
        magnitude = pd.Series(50.0, index=values.index, dtype=float)
    else:
        robust_z = (values - median) / scale
        magnitude = 50.0 + 50.0 * np.tanh(robust_z / ROBUST_Z_TANH_SCALE)

    if invert:
        ordinal = 100.0 - ordinal
        magnitude = 100.0 - magnitude

    return (
        PEER_RANK_WEIGHT * ordinal
        + PEER_MAGNITUDE_WEIGHT * magnitude
    ).clip(0.0, 100.0).fillna(50.0)


def _score_sector_metrics_frame(metrics_frame: pd.DataFrame, system_state: str) -> pd.DataFrame:
    """Score one horizon of sector metrics with the current model."""
    mdf = metrics_frame.copy()
    if mdf.empty:
        return mdf

    numeric_columns = ("return", "sma_dist", "vol", "drawdown", "rel_ret")
    for column in numeric_columns:
        if column not in mdf:
            mdf[column] = 0.0
        mdf[column] = pd.to_numeric(mdf[column], errors="coerce")
    mdf.replace([np.inf, -np.inf], np.nan, inplace=True)
    mdf[list(numeric_columns)] = mdf[list(numeric_columns)].fillna(0.0)

    mdf["score_trend"] = _continuous_peer_score(mdf["return"] + 0.5 * mdf["sma_dist"])
    mdf["score_rel"] = _continuous_peer_score(mdf["rel_ret"])
    mdf["score_risk"] = _continuous_peer_score(
        mdf["vol"] + 0.5 * np.abs(mdf["drawdown"]),
        invert=True,
    )

    regime_adj = np.zeros(len(mdf))
    if str(system_state).upper() == "RED":
        for i, sym in enumerate(mdf.index):
            if mdf.loc[sym, "sector_name"] in ["Utilities", "Consumer Staples", "Health Care"]:
                regime_adj[i] = 5
            elif mdf.loc[sym, "vol"] > mdf["vol"].median():
                regime_adj[i] = -5
    mdf["score_regime"] = 50.0 + regime_adj

    mdf["score_total"] = (
        WEIGHTS["trend"] * mdf["score_trend"]
        + WEIGHTS["rel_strength"] * mdf["score_rel"]
        + WEIGHTS["risk"] * mdf["score_risk"]
        + WEIGHTS["regime"] * mdf["score_regime"]
    ).fillna(50.0).clip(0.0, 100.0)
    mdf["rank"] = mdf["score_total"].rank(ascending=False, method="min", na_option="bottom")
    mdf["rank"] = mdf["rank"].fillna(len(mdf) // 2).astype(int)
    mdf["classification"] = "Neutral"
    mdf.loc[mdf["rank"] <= 3, "classification"] = "Winner"
    mdf.loc[mdf["rank"] > (len(mdf) - 3), "classification"] = "Loser"
    return mdf


def _rescore_stored_projection_values(
    values: List[SectorProjectionValue],
    system_state: str,
) -> Dict[Tuple[str, str], Dict[str, Any]]:
    """Re-score complete saved peer sets from raw metrics for comparable history."""
    by_horizon: Dict[str, List[SectorProjectionValue]] = {}
    for value in values:
        by_horizon.setdefault(value.horizon, []).append(value)

    rescored: Dict[Tuple[str, str], Dict[str, Any]] = {}
    required_metrics = {"return", "sma_dist", "vol", "drawdown", "rel_ret"}
    for horizon, horizon_values in by_horizon.items():
        value_by_symbol = {value.sector_symbol: value for value in horizon_values}
        if set(value_by_symbol) != EXPECTED_SECTOR_SYMBOLS:
            continue

        rows: Dict[str, Dict[str, Any]] = {}
        for symbol, value in value_by_symbol.items():
            metrics = value.metrics_json or {}
            if not required_metrics.issubset(metrics):
                rows = {}
                break
            rows[symbol] = {
                "sector_name": value.sector_name,
                **{key: metrics.get(key) for key in required_metrics},
            }
        if not rows:
            continue

        scored = _score_sector_metrics_frame(pd.DataFrame.from_dict(rows, orient="index"), system_state)
        for symbol, row in scored.iterrows():
            rescored[(symbol, horizon)] = {
                "score_total": float(row["score_total"]),
                "rank": int(row["rank"]),
            }
    return rescored


def _rescore_stored_projection_runs(
    runs: List[SectorProjectionRun],
    values_by_run: Dict[int, List[SectorProjectionValue]],
) -> Dict[Tuple[int, str, str], Dict[str, Any]]:
    """Vectorized historical re-score across all complete run/horizon peer sets.

    Building a pandas frame for every saved run and horizon is prohibitively
    expensive over a one-year history. This produces the same peer-rank and
    robust-magnitude calculation in a single grouped frame.
    """
    required_metrics = ("return", "sma_dist", "vol", "drawdown", "rel_ret")
    records: List[Dict[str, Any]] = []
    for run in runs:
        by_horizon: Dict[str, Dict[str, SectorProjectionValue]] = {}
        for value in values_by_run.get(run.id, []):
            by_horizon.setdefault(value.horizon, {})[value.sector_symbol] = value
        for horizon, value_by_symbol in by_horizon.items():
            if set(value_by_symbol) != EXPECTED_SECTOR_SYMBOLS:
                continue
            horizon_records: List[Dict[str, Any]] = []
            for symbol, value in value_by_symbol.items():
                metrics = value.metrics_json or {}
                if not set(required_metrics).issubset(metrics):
                    horizon_records = []
                    break
                horizon_records.append({
                    "run_id": run.id,
                    "horizon": horizon,
                    "sector_symbol": symbol,
                    "sector_name": value.sector_name,
                    "system_state": run.system_state,
                    **{key: metrics.get(key) for key in required_metrics},
                })
            records.extend(horizon_records)

    if not records:
        return {}

    frame = pd.DataFrame.from_records(records)
    for column in required_metrics:
        frame[column] = pd.to_numeric(frame[column], errors="coerce")
    frame.replace([np.inf, -np.inf], np.nan, inplace=True)
    frame[list(required_metrics)] = frame[list(required_metrics)].fillna(0.0)
    group_keys = [frame["run_id"], frame["horizon"]]

    def grouped_score(signal: pd.Series, *, invert: bool = False) -> pd.Series:
        values = pd.to_numeric(signal, errors="coerce").fillna(0.0)
        grouped = values.groupby(group_keys, sort=False)
        counts = grouped.transform("count")
        ordinal = 100.0 * (grouped.rank(method="average") - 1.0) / (counts - 1.0)

        median = grouped.transform("median")
        absolute_deviation = (values - median).abs()
        mad = absolute_deviation.groupby(group_keys, sort=False).transform("median")
        mean = grouped.transform("mean")
        variance = ((values - mean) ** 2).groupby(group_keys, sort=False).transform("mean")
        fallback_std = np.sqrt(variance)
        scale = (1.4826 * mad).where((1.4826 * mad) > 1e-12, fallback_std)
        valid_scale = scale.where(np.isfinite(scale) & (scale > 1e-12))
        robust_z = (values - median) / valid_scale
        magnitude = 50.0 + 50.0 * np.tanh(robust_z / ROBUST_Z_TANH_SCALE)
        magnitude = magnitude.fillna(50.0)

        if invert:
            ordinal = 100.0 - ordinal
            magnitude = 100.0 - magnitude
        return (
            PEER_RANK_WEIGHT * ordinal
            + PEER_MAGNITUDE_WEIGHT * magnitude
        ).clip(0.0, 100.0).fillna(50.0)

    frame["score_trend"] = grouped_score(frame["return"] + 0.5 * frame["sma_dist"])
    frame["score_rel"] = grouped_score(frame["rel_ret"])
    frame["score_risk"] = grouped_score(
        frame["vol"] + 0.5 * np.abs(frame["drawdown"]),
        invert=True,
    )
    frame["score_regime"] = 50.0
    red = frame["system_state"].astype(str).str.upper().eq("RED")
    defensive = frame["sector_name"].isin(["Utilities", "Consumer Staples", "Health Care"])
    median_vol = frame["vol"].groupby(group_keys, sort=False).transform("median")
    frame.loc[red & defensive, "score_regime"] = 55.0
    frame.loc[red & ~defensive & frame["vol"].gt(median_vol), "score_regime"] = 45.0
    frame["score_total"] = (
        WEIGHTS["trend"] * frame["score_trend"]
        + WEIGHTS["rel_strength"] * frame["score_rel"]
        + WEIGHTS["risk"] * frame["score_risk"]
        + WEIGHTS["regime"] * frame["score_regime"]
    ).fillna(50.0).clip(0.0, 100.0)
    frame["rank"] = frame["score_total"].groupby(group_keys, sort=False).rank(
        ascending=False,
        method="min",
    ).astype(int)

    return {
        (int(row.run_id), str(row.sector_symbol), str(row.horizon)): {
            "score_total": float(row.score_total),
            "rank": int(row.rank),
        }
        for row in frame.itertuples(index=False)
    }


def _warning_type(warning: Dict[str, Any]) -> Optional[str]:
    return warning.get("type") if isinstance(warning, dict) else None


def is_blocking_sector_projection_warning(warning: Dict[str, Any]) -> bool:
    return _warning_type(warning) in BLOCKING_DATA_WARNING_TYPES


def sector_projection_quality_status(warnings: List[Dict[str, Any]]) -> str:
    if any(is_blocking_sector_projection_warning(warning) for warning in warnings):
        return QUALITY_STATUS_BLOCKED
    if warnings:
        return QUALITY_STATUS_WARNING
    return QUALITY_STATUS_VALID


def is_sector_run_excluded_from_latest(run: SectorProjectionRun) -> bool:
    config = run.config_json or {}
    if config.get("excluded_from_latest") is True:
        return True
    warnings = config.get("data_warnings", [])
    return sector_projection_quality_status(warnings) == QUALITY_STATUS_BLOCKED


def get_latest_sector_projection_run(
    db,
    *,
    include_excluded: bool = False,
    search_limit: Optional[int] = None,
) -> Optional[SectorProjectionRun]:
    """Return the latest projection run, optionally skipping quality-blocked runs."""
    query = (
        db.query(SectorProjectionRun)
        .order_by(
            SectorProjectionRun.as_of_date.desc(),
            SectorProjectionRun.created_at.desc(),
            SectorProjectionRun.id.desc(),
        )
    )
    if search_limit is not None:
        query = query.limit(search_limit)
    # Cache hits also need the latest eligible ID. Stream a small batch instead
    # of materializing every historical run and its JSON just to inspect the first.
    for run in query.yield_per(8):
        if include_excluded:
            return run
        if not is_sector_run_excluded_from_latest(run):
            values = db.query(SectorProjectionValue).filter_by(run_id=run.id).all()
            read_warnings = validate_sector_projection_quality(_projection_dicts_from_values(values))
            if sector_projection_quality_status(read_warnings) == QUALITY_STATUS_BLOCKED:
                continue
            return run
    return None


def validate_sector_projection_quality(
    projections: List[Dict[str, Any]],
    *,
    zero_metric_threshold_ratio: float = 0.40,
    zero_metric_threshold_count: int = 3,
) -> List[Dict[str, Any]]:
    """Detect incomplete sector projection runs before they become chart inputs."""
    warnings: List[Dict[str, Any]] = []
    if not projections:
        return [{
            "type": "empty_sector_projection_run",
            "details": [{"message": "No sector projection rows were produced."}],
        }]

    by_horizon: Dict[str, List[Dict[str, Any]]] = {horizon: [] for horizon in HORIZONS}
    for projection in projections:
        horizon = projection.get("horizon")
        if horizon in by_horizon:
            by_horizon[horizon].append(projection)

    missing_details = []
    partial_details = []
    invalid_details = []
    for horizon in HORIZONS:
        rows = by_horizon[horizon]
        present_symbols = {row.get("sector_symbol") for row in rows if row.get("sector_symbol")}
        missing_symbols = sorted(EXPECTED_SECTOR_SYMBOLS - present_symbols)
        if missing_symbols or len(rows) != len(EXPECTED_SECTOR_SYMBOLS) or present_symbols != EXPECTED_SECTOR_SYMBOLS:
            missing_details.append({
                "horizon": horizon,
                "present_count": len(present_symbols),
                "expected_count": len(EXPECTED_SECTOR_SYMBOLS),
                "missing_symbols": missing_symbols,
            })

        affected_symbols = []
        for row in rows:
            metrics = row.get("metrics") or {}
            required_values = {key: metrics.get(key) for key in ("return", "sma_dist", "rel_ret", "vol", "drawdown")}
            required_values.update({key: row.get(key) for key in ("score_total", "score_trend", "score_rel", "score_risk", "score_regime")})
            invalid_fields = [key for key, value in required_values.items() if value is None or not isinstance(value, (int, float, np.floating)) or not np.isfinite(value)]
            if invalid_fields:
                invalid_details.append({"horizon": horizon, "symbol": row.get("sector_symbol"), "fields": invalid_fields})
            core_values = [metrics.get("return"), metrics.get("sma_dist"), metrics.get("rel_ret")]
            missing_or_nonfinite = [
                value is None
                or not isinstance(value, (int, float, np.floating))
                or not np.isfinite(value)
                for value in core_values
            ]
            all_zero = all(
                isinstance(value, (int, float, np.floating))
                and np.isfinite(value)
                and abs(float(value)) <= 1e-12
                for value in core_values
            )
            if any(missing_or_nonfinite) or all_zero:
                affected_symbols.append(row.get("sector_symbol"))

        threshold = max(zero_metric_threshold_count, int(len(EXPECTED_SECTOR_SYMBOLS) * zero_metric_threshold_ratio))
        if len(affected_symbols) > threshold:
            partial_details.append({
                "horizon": horizon,
                "affected_count": len(affected_symbols),
                "expected_count": len(EXPECTED_SECTOR_SYMBOLS),
                "symbols": sorted(symbol for symbol in affected_symbols if symbol),
                "reason": "return, sma_dist, and rel_ret are all zero-filled or missing",
            })

    if missing_details:
        warnings.append({"type": "missing_sector_projections", "details": missing_details})
    if partial_details:
        warnings.append({"type": "partial_sector_metrics", "details": partial_details})
    if invalid_details:
        warnings.append({"type": "invalid_sector_metrics", "details": invalid_details})
    return warnings


def merge_sector_projection_warnings(*warning_groups: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    merged: List[Dict[str, Any]] = []
    seen = set()
    for warnings in warning_groups:
        for warning in warnings or []:
            marker = (warning.get("type"), repr(warning.get("details")))
            if marker in seen:
                continue
            seen.add(marker)
            merged.append(warning)
    return merged


def _previous_run_cache(db, prev_run: Optional[SectorProjectionRun]) -> Optional[Dict[str, Any]]:
    if not prev_run:
        return None
    prev_values = (
        db.query(SectorProjectionValue)
        .filter_by(run_id=prev_run.id)
        .all()
    )
    return {
        "run_id": prev_run.id,
        "as_of_date": str(prev_run.as_of_date),
        "created_at": prev_run.created_at.isoformat(),
        "system_state": prev_run.system_state,
        "model_version": prev_run.model_version,
        "values": [
            {
                "horizon": v.horizon,
                "sector_symbol": v.sector_symbol,
                "sector_name": v.sector_name,
                "score_total": v.score_total,
                "rank": v.rank,
            }
            for v in prev_values
        ],
    }


def _projection_dicts_from_values(values: List[SectorProjectionValue]) -> List[Dict[str, Any]]:
    return [
        {
            "horizon": value.horizon,
            "sector_symbol": value.sector_symbol,
            "sector_name": value.sector_name,
            "score_total": value.score_total,
            "score_trend": value.score_trend,
            "score_rel": value.score_rel,
            "score_risk": value.score_risk,
            "score_regime": value.score_regime,
            "rank": value.rank,
            "metrics": value.metrics_json or {},
        }
        for value in values
    ]


def save_sector_projection_run(
    db,
    projections: List[Dict[str, Any]],
    *,
    system_state: str,
    source_warnings: Optional[List[Dict[str, Any]]] = None,
    as_of_date=None,
    created_at: Optional[datetime] = None,
) -> Tuple[SectorProjectionRun, List[Dict[str, Any]]]:
    """Persist a projection run with quality metadata used by latest/history readers."""
    created_at = created_at or datetime.utcnow()
    as_of_date = as_of_date or created_at.date()
    quality_warnings = validate_sector_projection_quality(projections)
    warnings = merge_sector_projection_warnings(source_warnings or [], quality_warnings)
    quality_status = sector_projection_quality_status(warnings)
    excluded_from_latest = quality_status == QUALITY_STATUS_BLOCKED
    prev_run = get_latest_sector_projection_run(db, include_excluded=False)
    prev_cache = _previous_run_cache(db, prev_run)

    # Keep the run's business-day identity separate from the actual daily
    # observations. Older saved rows have no retained source dates; do not
    # infer them from when the calculation happened.
    price_observations: Dict[str, str] = {}
    observations_complete = bool(projections)
    for projection in projections:
        symbol = projection.get("sector_symbol")
        source_date = projection.get("source_session_date")
        try:
            source_date = datetime.strptime(source_date, "%Y-%m-%d").date().isoformat()
        except (TypeError, ValueError):
            observations_complete = False
            continue
        if not symbol or (symbol in price_observations and price_observations[symbol] != source_date):
            observations_complete = False
            continue
        price_observations[symbol] = source_date
    unique_source_dates = set(price_observations.values())
    price_as_of_date = (
        next(iter(unique_source_dates))
        if observations_complete
        and set(price_observations) == EXPECTED_SECTOR_SYMBOLS
        and len(unique_source_dates) == 1
        else None
    )

    run = SectorProjectionRun(
        as_of_date=as_of_date,
        created_at=created_at,
        system_state=system_state,
        model_version=MODEL_VERSION,
        config_json={
            "weights": WEIGHTS,
            "data_warnings": warnings,
            "quality_status": quality_status,
            "excluded_from_latest": excluded_from_latest,
            "previous_run_cache": prev_cache,
            "price_observations": price_observations,
            "price_as_of_date": price_as_of_date,
        },
    )
    db.add(run)
    db.flush()
    for p in projections:
        db.add(SectorProjectionValue(
            run_id=run.id,
            horizon=p["horizon"],
            sector_symbol=p["sector_symbol"],
            sector_name=p["sector_name"],
            score_total=p["score_total"],
            score_trend=p["score_trend"],
            score_rel=p["score_rel"],
            score_risk=p["score_risk"],
            score_regime=p["score_regime"],
            metrics_json=p["metrics"],
            rank=p["rank"],
        ))
    db.commit()
    return run, warnings


def _history_precedence_key(entry: Dict[str, Any]) -> Tuple[datetime, int]:
    created_at = entry.get("created_at")
    parsed_created_at = datetime.min
    if created_at:
        try:
            parsed_created_at = datetime.fromisoformat(str(created_at))
        except ValueError:
            parsed_created_at = datetime.min
    run_id = entry.get("run_id") or -1
    try:
        run_id = int(run_id)
    except (TypeError, ValueError):
        run_id = -1
    return parsed_created_at, run_id


def build_sector_projection_history(
    db,
    cutoff,
    *,
    include_flagged: bool = False,
) -> Dict[str, Dict[str, List[Dict[str, Any]]]]:
    """Build de-duplicated, chronologically sorted sector projection history."""
    runs = (
        db.query(SectorProjectionRun)
        .filter(SectorProjectionRun.as_of_date >= cutoff)
        .order_by(
            SectorProjectionRun.as_of_date.asc(),
            SectorProjectionRun.created_at.asc(),
            SectorProjectionRun.id.asc(),
        )
        .all()
    )
    # History is consumed by both the raw-history endpoint and the stabilized
    # analytics endpoint. Load all values in one query instead of issuing one
    # query per run; this keeps a year of history cheap enough for page loads.
    values_by_run: Dict[int, List[SectorProjectionValue]] = {}
    if runs:
        all_values = (
            db.query(SectorProjectionValue)
            .filter(SectorProjectionValue.run_id.in_([run.id for run in runs]))
            .all()
        )
        for value in all_values:
            values_by_run.setdefault(value.run_id, []).append(value)
    candidates: Dict[Tuple[str, str, str], Dict[str, Any]] = {}
    rescored_history = _rescore_stored_projection_runs(runs, values_by_run)

    def add_entry(
        *,
        sector_symbol: str,
        horizon: str,
        as_of_date: str,
        created_at: Optional[str],
        run_id: Optional[int],
        score_total: float,
        rank: int,
        data_warnings: Optional[List[Dict[str, Any]]] = None,
        quality_status: Optional[str] = None,
    ) -> None:
        key = (sector_symbol, horizon, as_of_date)
        entry = {
            "as_of_date": as_of_date,
            "created_at": created_at,
            "run_id": run_id,
            "score_total": score_total,
            "rank": rank,
        }
        if data_warnings:
            entry["data_warnings"] = data_warnings
        if quality_status:
            entry["quality_status"] = quality_status
        existing = candidates.get(key)
        if existing is None or _history_precedence_key(entry) >= _history_precedence_key(existing):
            candidates[key] = entry

    for run in runs:
        config = run.config_json or {}
        warnings = config.get("data_warnings", [])
        values = values_by_run.get(run.id, [])
        read_warnings = validate_sector_projection_quality(_projection_dicts_from_values(values))
        warnings = merge_sector_projection_warnings(warnings, read_warnings)
        quality_status = config.get("quality_status") or sector_projection_quality_status(warnings)
        if not include_flagged and (
            is_sector_run_excluded_from_latest(run)
            or sector_projection_quality_status(warnings) == QUALITY_STATUS_BLOCKED
        ):
            continue
        for v in values:
            rescored = rescored_history.get((run.id, v.sector_symbol, v.horizon))
            add_entry(
                sector_symbol=v.sector_symbol,
                horizon=v.horizon,
                as_of_date=str(run.as_of_date),
                created_at=run.created_at.isoformat(),
                run_id=run.id,
                score_total=rescored["score_total"] if rescored else v.score_total,
                rank=rescored["rank"] if rescored else v.rank,
                data_warnings=warnings,
                quality_status=quality_status,
            )

    if runs:
        latest_run = runs[-1]
        if include_flagged or not is_sector_run_excluded_from_latest(latest_run):
            prev_cache = (latest_run.config_json or {}).get("previous_run_cache")
            if prev_cache and prev_cache.get("as_of_date"):
                try:
                    prev_date = datetime.fromisoformat(prev_cache["as_of_date"]).date()
                except ValueError:
                    prev_date = None
                if prev_date and prev_date >= cutoff:
                    for value in prev_cache.get("values", []):
                        add_entry(
                            sector_symbol=value["sector_symbol"],
                            horizon=value["horizon"],
                            as_of_date=prev_cache["as_of_date"],
                            created_at=prev_cache.get("created_at"),
                            run_id=prev_cache.get("run_id"),
                            score_total=value["score_total"],
                            rank=value["rank"],
                        )

    history: Dict[str, Dict[str, List[Dict[str, Any]]]] = {}
    for sector_symbol, horizon, _date_key in sorted(candidates):
        history.setdefault(sector_symbol, {}).setdefault(horizon, []).append(candidates[(sector_symbol, horizon, _date_key)])

    for horizons in history.values():
        for entries in horizons.values():
            entries.sort(key=lambda entry: (
                entry["as_of_date"],
                _history_precedence_key(entry)[0],
                _history_precedence_key(entry)[1],
            ))
    return history

def detect_duplicate_series(
    price_data: Dict[str, pd.DataFrame],
    tail_points: int = 30,
) -> List[Dict[str, Any]]:
    """Return duplicate series signatures for data integrity checks."""
    signatures: Dict[tuple, str] = {}
    duplicates: List[Dict[str, Any]] = []
    for symbol, df in price_data.items():
        if df.empty or "value" not in df.columns:
            continue
        tail = df["value"].tail(tail_points).tolist()
        sig = (len(df), tuple(round(v, 8) for v in tail))
        if sig in signatures:
            duplicates.append({
                "symbol_a": signatures[sig],
                "symbol_b": symbol,
                "points": len(df),
            })
        else:
            signatures[sig] = symbol
    return duplicates

def detect_stale_series(
    price_data: Dict[str, pd.DataFrame],
    max_age_days: int = 2,
) -> List[Dict[str, Any]]:
    """Return series that lag behind the most recent date."""
    latest_dates = {}
    for symbol, df in price_data.items():
        if df.empty or "date" not in df.columns:
            continue
        try:
            latest_dates[symbol] = pd.to_datetime(df["date"]).max()
        except Exception:
            continue

    if not latest_dates:
        return []

    overall_latest = max(latest_dates.values())
    stale = []
    for symbol, date_val in latest_dates.items():
        lag_days = (overall_latest - date_val).days
        if lag_days > max_age_days:
            stale.append({
                "symbol": symbol,
                "latest_date": date_val.date().isoformat(),
                "lag_days": lag_days,
            })
    return stale

def compute_sector_projections(price_data: Dict[str, pd.DataFrame], system_state: str = "YELLOW") -> List[Dict[str, Any]]:
    """
    Compute sector projections for each ETF and horizon.
    
    This is the heart of the transparent scoring system. For each sector and time horizon,
    we calculate four independent scores (Trend, Relative Strength, Risk, Regime), then
    combine them using weighted average to produce a final 0-100 score.
    
    Args:
        price_data: dict of {symbol: pd.DataFrame with 'date' and 'value' columns}
        system_state: Current market regime - RED/YELLOW/GREEN (affects regime score)
    
    Returns:
        list of dicts containing all scores, metrics, and classifications for each sector/horizon
    
    Process Flow:
        1. For each horizon (3m, 6m, 12m):
        2.   Extract price data for lookback period
        3.   Calculate raw metrics (returns, volatility, drawdown, relative strength)
        4.   Normalize metrics with peer rank plus robust peer magnitude
        5.   Apply regime adjustments based on market state
        6.   Compute weighted final score
        7.   Rank sectors and assign Winner/Neutral/Loser classifications
    """
    projections = []
    today = datetime.utcnow().date()

    # A bad/missing close must not turn into a neutral zero-return observation
    # in peer scoring. Reject ambiguous source frames and let the existing
    # missing-sector quality gate retain/exclude the incomplete run.
    valid_frames: Dict[str, pd.DataFrame] = {}
    for symbol in EXPECTED_SECTOR_SYMBOLS | {BENCHMARK["symbol"]}:
        source = price_data.get(symbol)
        if not isinstance(source, pd.DataFrame) or source.empty or not {"date", "value"}.issubset(source.columns):
            continue
        dates = pd.to_datetime(source["date"], errors="coerce", utc=True, format="mixed")
        values = pd.to_numeric(source["value"], errors="coerce")
        sessions = dates.dt.strftime("%Y-%m-%d")
        if dates.isna().any() or values.isna().any() or sessions.duplicated().any() or not (np.isfinite(values) & values.gt(0)).all():
            logger.warning("Invalid sector price observations for %s; excluding the series from scoring.", symbol)
            continue
        valid_frames[symbol] = pd.DataFrame({"date": sessions.to_numpy(), "value": values.to_numpy()}).sort_values("date").reset_index(drop=True)
    if not valid_frames:
        return projections
    peer_session = max(frame["date"].iloc[-1] for frame in valid_frames.values())
    benchmark_frame = valid_frames.get(BENCHMARK["symbol"])
    if benchmark_frame is None or benchmark_frame["date"].iloc[-1] != peer_session:
        return projections
    
    # Process each time horizon independently
    for horizon, lookback in HORIZONS.items():
        effective_lookback = T_WINDOW_DAYS if lookback == 0 else lookback
        # ------------------------------------------------------------------
        # STEP 1: Collect raw metrics for all sectors at this horizon
        # ------------------------------------------------------------------
        metrics = {}  # Will store {symbol: {metric_name: value}}
        
        for etf in SECTOR_ETFS:
            sym = etf["symbol"]
            df = valid_frames.get(sym)
            spy = benchmark_frame
            
            # Data validation
            if df is None or len(df) < effective_lookback + 1 or len(spy) < effective_lookback + 1:
                continue
            if df["date"].iloc[-1] != peer_session:
                continue

            # Every sector uses the same benchmark sessions, including the
            # starting observation. Pairwise intersections could otherwise
            # compare different return periods inside one peer ranking.
            spy = spy.iloc[-(effective_lookback + 1):]
            common_dates = set(spy["date"])
            df = df[df["date"].isin(common_dates)]
            if len(df) != effective_lookback + 1:
                continue
            # ------------------------------------------------------------------
            # STEP 2: Calculate raw financial metrics
            # ------------------------------------------------------------------
            
            # Total return over period
            ret = (df["value"].iloc[-1] / df["value"].iloc[0]) - 1
            spy_ret = (spy["value"].iloc[-1] / spy["value"].iloc[0]) - 1
            
            # Horizon-adaptive SMA: 10 / 63 / 126 / 200 sessions.
            # For T horizon with limited data (21 days), use a shorter SMA window
            if horizon == "T":
                sma_window = min(10, len(df) - 1)  # 10-day SMA, or shorter if less data
            else:
                sma_window = min(200, len(df) - 1)  # 200-day SMA
            sma = df["value"].rolling(sma_window).mean().iloc[-1]
            sma_dist = (df["value"].iloc[-1] / sma) - 1 if sma else 0
            
            # Realized volatility (annualized 20-day)
            vol = df["value"].pct_change(fill_method=None).rolling(20).std().iloc[-1] * np.sqrt(252)
            
            # Maximum drawdown over full period
            roll_max = df["value"].cummax()
            drawdown = (df["value"] / roll_max - 1).min()
            
            # Relative return vs benchmark (alpha)
            rel_ret = ret - spy_ret
            if not all(np.isfinite(value) for value in (ret, sma_dist, vol, drawdown, rel_ret)):
                continue
            metrics[sym] = {
                "sector_name": etf["name"],
                "return": ret,
                "sma_dist": sma_dist,
                "vol": vol,
                "drawdown": drawdown,
                "rel_ret": rel_ret,
            }
        
        # ------------------------------------------------------------------
        # STEP 3: Convert raw metrics to continuous 0-100 peer scores
        # ------------------------------------------------------------------
        
        # Convert metrics dict to DataFrame for vectorized operations
        mdf = pd.DataFrame.from_dict(metrics, orient="index")
        if mdf.empty:
            continue
        
        mdf = _score_sector_metrics_frame(mdf, system_state)
        # Output
        for sym, row in mdf.iterrows():
            projections.append({
                "sector_symbol": sym,
                "sector_name": row["sector_name"],
                "horizon": horizon,
                "score_total": float(row["score_total"]),
                "score_trend": float(row["score_trend"]),
                "score_rel": float(row["score_rel"]),
                "score_risk": float(row["score_risk"]),
                "score_regime": float(row["score_regime"]),
                "rank": int(row["rank"]),
                "classification": row["classification"],
                "metrics": {
                    "return": float(row["return"]),
                    "sma_dist": float(row["sma_dist"]),
                    "vol": float(row["vol"]),
                    "drawdown": float(row["drawdown"]),
                    "rel_ret": float(row["rel_ret"]),
                },
                "as_of_date": str(today),
                "source_session_date": peer_session,
                "model_version": MODEL_VERSION,
            })
    return projections

# --- Data Fetch Helper ---
def fetch_sector_price_history(days: int = 8000) -> Dict[str, pd.DataFrame]:
    """
    Fetch price history for all sector ETFs and SPY. Returns dict of DataFrames.
    """
    client = YahooClient()
    end = datetime.utcnow().date()
    start = end - timedelta(days=days)
    result = {}
    for etf in SECTOR_ETFS + [BENCHMARK]:
        data = client.fetch_series(etf["symbol"], start_date=str(start), end_date=str(end))
        if data:
            df = pd.DataFrame(data)
            result[etf["symbol"]] = df

    duplicates = detect_duplicate_series(result)
    for dup in duplicates:
        logger.warning(
            "Duplicate sector price series detected: %s and %s",
            dup["symbol_a"],
            dup["symbol_b"],
        )

    return result
