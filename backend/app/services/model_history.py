"""Reconstruct daily model readings using observation dates and current weights."""
from collections import defaultdict
from datetime import datetime, timedelta

from app.models.indicator import Indicator
from app.models.indicator_value import IndicatorValue
from app.services.close_review import CloseReview
from app.services.indicator_specs import iter_indicator_specs
from app.services.system_overview_inputs import incomplete_page_inputs
from app.utils.system_scoring import compute_weighted_composite


def model_history(db, days):
    cutoff = datetime.utcnow() - timedelta(days=days)
    specs = {spec.code: spec for spec in iter_indicator_specs()}

    # Get all indicators with their weights
    indicators = db.query(Indicator).all()
    indicator_map = {ind.id: ind for ind in indicators}
    indicator_codes = [ind.code for ind in indicators]

    # Get historical values for all indicators within date range
    values = (
        db.query(IndicatorValue)
        .filter(IndicatorValue.timestamp >= cutoff)
        .order_by(IndicatorValue.timestamp.asc())
        .all()
    )

    # Group values by date (day granularity)
    date_values = defaultdict(list)
    for val in values:
        date_key = val.timestamp.date()
        date_values[date_key].append(val)

    # Seed last known values before cutoff so counts carry forward
    last_seen = {}
    for indicator in indicators:
        last_value = (
            db.query(IndicatorValue)
            .filter(
                IndicatorValue.indicator_id == indicator.id,
                IndicatorValue.timestamp < cutoff,
            )
            .order_by(IndicatorValue.timestamp.desc())
            .first()
        )
        if last_value:
            last_seen[indicator.id] = last_value

    # Calculate composite score for each date
    history = []
    review = CloseReview(db)
    start_date = cutoff.date()
    end_date = datetime.utcnow().date()
    current_date = start_date
    while current_date <= end_date:
        day_values = date_values.get(current_date, [])

        for val in day_values:
            existing = last_seen.get(val.indicator_id)
            if not existing or val.timestamp > existing.timestamp:
                last_seen[val.indicator_id] = val

        if not last_seen:
            current_date += timedelta(days=1)
            continue

        # Calculate weighted composite score using carried-forward values
        red_count = 0
        yellow_count = 0
        scores_by_code = {}
        weights_by_code = {ind.code: ind.weight or 0.0 for ind in indicators}
        timestamps_by_code = {}

        for indicator_id, val in last_seen.items():
            indicator = indicator_map.get(indicator_id)
            if not indicator or val.score is None:
                continue
            scores_by_code[indicator.code] = val.score
            timestamps_by_code[indicator.code] = val.timestamp

            if val.state == "RED":
                red_count += 1
            elif val.state == "YELLOW":
                yellow_count += 1

        total_count = len(scores_by_code)
        green_count = max(0, total_count - red_count - yellow_count)

        partial = incomplete_page_inputs(db, timestamps_by_code) if current_date == end_date else []
        composite_result = compute_weighted_composite(
            scores_by_code,
            weights_by_code,
            timestamps_by_code=timestamps_by_code,
            partial_codes=partial,
            as_of=min(datetime.utcnow(), datetime.combine(current_date, datetime.max.time())),
            freshness_horizons_by_code={code: spec.freshness_horizon_days for code, spec in specs.items()},
            core_codes=[code for code, spec in specs.items() if spec.is_core],
        )
        composite_score = composite_result["composite_score"]
        if composite_score is not None:
            state = composite_result["state"]

            # Use end of day for timestamp
            timestamp = datetime.combine(current_date, datetime.max.time())

            contributions = {
                code: round((scores_by_code.get(code) or 0.0) * composite_result["weights_used"].get(code, 0.0), 2)
                for code in indicator_codes
            }

            history.append({
                "timestamp": timestamp.isoformat(),
                "composite_score": round(composite_score, 1),
                "state": state,
                "red_count": red_count,
                "yellow_count": yellow_count,
                "green_count": green_count,
                "total_count": total_count,
                "contributions": contributions,
                "input_states": {indicator_map[key].code: val.state for key, val in last_seen.items()
                                 if key in indicator_map and val.score is not None},
                "close_review": review.concerns(indicators, last_seen),
                "confidence": composite_result["confidence"],
                "coverage_ratio": composite_result["coverage_ratio"],
                "core_coverage_ratio": composite_result["core_coverage_ratio"],
                "missing_codes": composite_result["missing_codes"],
                "stale_codes": composite_result["stale_codes"],
                "weights_used": composite_result["weights_used"],
            })

        current_date += timedelta(days=1)

    return history
