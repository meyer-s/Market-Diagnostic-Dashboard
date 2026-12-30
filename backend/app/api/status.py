from datetime import datetime

from app.services.close_review import CloseReview
from app.services.model_history import model_history
from app.services.system_overview_inputs import incomplete_page_inputs

from fastapi import APIRouter, Query
from sqlalchemy import func

from app.models.indicator import Indicator
from app.models.indicator_value import IndicatorValue
from app.services.indicator_specs import iter_indicator_specs
from app.utils.db_helpers import get_db_session
from app.utils.response_helpers import format_indicator_status
from app.utils.system_scoring import compute_weighted_composite

router = APIRouter()


def _state_from_score(score: float) -> str:
    if score >= 70:
        return "GREEN"
    if score >= 40:
        return "YELLOW"
    return "RED"

@router.get("/system")
def get_system_status():
    with get_db_session() as db:
        indicators = db.query(Indicator).all()
        specs = {spec.code: spec for spec in iter_indicator_specs()}

        subq = (
            db.query(
                IndicatorValue.indicator_id,
                func.max(IndicatorValue.timestamp).label("max_ts"),
            )
            .group_by(IndicatorValue.indicator_id)
            .subquery()
        )
        values = (
            db.query(IndicatorValue)
            .join(
                subq,
                (IndicatorValue.indicator_id == subq.c.indicator_id)
                & (IndicatorValue.timestamp == subq.c.max_ts),
            )
            .all()
        )

        latest = {value.indicator_id: value for value in values}
        scores_by_code = {}
        weights_by_code = {ind.code: ind.weight or 0.0 for ind in indicators}
        timestamps_by_code = {}
        red_count = 0
        yellow_count = 0
        total_count = 0

        for indicator in indicators:
            value = latest.get(indicator.id)
            if not value or value.score is None:
                continue
            scores_by_code[indicator.code] = value.score
            timestamps_by_code[indicator.code] = value.timestamp
            total_count += 1
            if value.state == "RED":
                red_count += 1
            elif value.state == "YELLOW":
                yellow_count += 1

        partial = incomplete_page_inputs(db, timestamps_by_code)
        composite_result = compute_weighted_composite(
            scores_by_code,
            weights_by_code,
            timestamps_by_code=timestamps_by_code,
            partial_codes=partial,
            freshness_horizons_by_code={code: spec.freshness_horizon_days for code, spec in specs.items()},
            core_codes=[code for code, spec in specs.items() if spec.is_core],
        )
        composite_score = composite_result["composite_score"]
        return {
            "timestamp": datetime.utcnow().isoformat(),
            "state": composite_result["state"],
            "composite_score": round(composite_score, 1) if composite_score is not None else None,
            "freshness": composite_result["freshness"],
            "red_count": red_count,
            "yellow_count": yellow_count,
            "green_count": max(0, total_count - red_count - yellow_count),
            "total_count": total_count,
            "confidence": composite_result["confidence"],
            "coverage_ratio": composite_result["coverage_ratio"],
            "core_coverage_ratio": composite_result["core_coverage_ratio"],
            "missing_codes": composite_result["missing_codes"],
            "stale_codes": composite_result["stale_codes"],
            "weights_used": composite_result["weights_used"],
            "partial_codes": partial,
            "close_review": CloseReview(db).concerns(indicators, latest),
            "observations": {code: stamp.isoformat() + "Z" for code, stamp in timestamps_by_code.items()},
            "input_states": {ind.code: latest[ind.id].state for ind in indicators if ind.code in scores_by_code},
            "contributions": {code: round(scores_by_code[code] * weight, 2)
                              for code, weight in composite_result["weights_used"].items()},
            "expected_codes": composite_result["expected_codes"],
            "included_codes": composite_result["included_codes"],
        }

@router.get("/system/history")
def get_system_history(days: int = Query(365, ge=1, le=1095)):
    """
    Return time-series history of composite system scores.
    
    Calculates scores dynamically from indicator history to support arbitrary date ranges.
    This approach eliminates the limitation of the SystemStatus table which only contains
    recent ETL update records. By aggregating indicator values by day and computing
    weighted composite scores, we can provide historical data for any requested period.
    
    Args:
        days: Number of days of history to return (default: 365)
    
    Returns:
        List of daily system status records with composite score, state, and indicator counts
    """
    with get_db_session() as db:
        return model_history(db, days)


@router.get("/indicators")
def get_indicator_status():
    with get_db_session() as db:
        indicators = db.query(Indicator).all()

        # Subquery: latest timestamp per indicator_id
        subq = (
            db.query(
                IndicatorValue.indicator_id,
                func.max(IndicatorValue.timestamp).label("max_ts"),
            )
            .group_by(IndicatorValue.indicator_id)
            .subquery()
        )
        values = (
            db.query(IndicatorValue)
            .join(
                subq,
                (IndicatorValue.indicator_id == subq.c.indicator_id)
                & (IndicatorValue.timestamp == subq.c.max_ts),
            )
            .all()
        )

        latest = {v.indicator_id: v for v in values}
        return [
            format_indicator_status(ind, latest.get(ind.id))
            for ind in indicators
        ]
