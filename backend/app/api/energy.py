from app.services.system_overview_inputs import page_view
from fastapi import APIRouter, HTTPException, Query

from app.services.energy_index import calculate_energy_index, fetch_generation_mix

router = APIRouter(prefix="/energy")


@router.get("/overview")
def get_energy_overview(
    days: int = Query(365, ge=90, le=1095),
    include_stability_history: bool = False,
):
    data = page_view("ENERGY_STABILITY", days, calculate_energy_index)
    if data["stability_score"] is None:
        raise HTTPException(status_code=503, detail="No usable energy prices. " + " ".join(data["warnings"]))
    overview = {
        "as_of": data["as_of"],
        "snapshot_source": data["snapshot_source"],
        "regime_label": data["regime_label"],
        "composite_score": data["composite_score"],
        "stability_score": data["stability_score"],
        "summary": data["summary"],
        "groups": data["groups"],
        "symbols": data["symbols"],
        "availability": data["availability"],
        "warnings": data["warnings"],
    }
    if include_stability_history:
        overview["stability_history"] = data["stability_history"]
    return overview


@router.get("/history")
def get_energy_history(days: int = Query(365, ge=90, le=1095)):
    data = page_view("ENERGY_STABILITY", days, calculate_energy_index)
    return {
        "as_of": data["as_of"],
        "composite_history": data["composite_history"],
        "stability_history": data["stability_history"],
        "radar_history": data["radar_history"],
        "alt_comparison": data["alt_comparison"],
        "biofuel_comparison": data["biofuel_comparison"],
        "alt_symbols": data["alt_symbols"],
    }


@router.get("/prices")
def get_energy_prices(days: int = Query(365, ge=90, le=1095)):
    data = page_view("ENERGY_STABILITY", days, calculate_energy_index)
    return {
        "as_of": data["as_of"],
        "fred_prices": data["fred_prices"],
    }


@router.get("/mix")
def get_generation_mix():
    """US electricity generation mix by fuel type (from FRED/EIA)."""
    return fetch_generation_mix()
