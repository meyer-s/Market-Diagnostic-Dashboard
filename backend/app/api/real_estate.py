from app.services.system_overview_inputs import page_view
from fastapi import APIRouter, Query

from app.services.real_estate_index import (
    calculate_commercial_real_estate,
    calculate_real_estate_index,
    get_cached_real_estate_index,
    get_real_estate_context_payload,
)


router = APIRouter(prefix="/real-estate")


@router.get("/overview")
def get_real_estate_overview(
    days: int = Query(365, ge=90, le=1095),
    prefer_cached: bool = Query(False),
    include_stability_history: bool = False,
):
    def cold_start(days):
        cached = get_cached_real_estate_index(days=days) if prefer_cached is True else None
        return cached if cached is not None else calculate_real_estate_index(days=days)

    data = page_view("REAL_ESTATE_STABILITY", days, cold_start)
    overview = {
        "as_of": data["as_of"],
        "snapshot_source": data["snapshot_source"],
        "regime_label": data["regime_label"],
        "composite_score": data["composite_score"],
        "stability_score": data["stability_score"],
        "summary": data["summary"],
        "groups": data["groups"],
        "symbols": data["symbols"],
        "factors": data["factors"],
        "metrics": data["metrics"],
        "availability": data["availability"],
        "warnings": data["warnings"],
        "data_quality": data.get("data_quality"),
    }
    if include_stability_history:
        overview["stability_history"] = data.get("stability_history", [])
    return overview


@router.get("/history")
def get_real_estate_history(days: int = Query(365, ge=90, le=1095)):
    data = page_view("REAL_ESTATE_STABILITY", days, calculate_real_estate_index)
    return {
        "as_of": data["as_of"],
        "composite_history": data["composite_history"],
        "stability_history": data["stability_history"],
        "factor_history": data["factor_history"],
        "data_quality": data.get("data_quality"),
    }


@router.get("/transmission")
def get_real_estate_transmission(days: int = Query(365, ge=90, le=1095)):
    data = page_view("REAL_ESTATE_STABILITY", days, calculate_real_estate_index)
    return {
        "as_of": data["as_of"],
        "data_quality": data.get("data_quality"),
        **data["transmission"],
    }


@router.get("/context")
def get_real_estate_context(days: int = Query(1095, ge=365, le=10950)):
    return get_real_estate_context_payload(days=days)


@router.get("/commercial")
def get_commercial_real_estate(days: int = Query(365, ge=90, le=1095)):
    return calculate_commercial_real_estate(days=days)
