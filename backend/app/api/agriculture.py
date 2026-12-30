from app.services.system_overview_inputs import page_view
from fastapi import APIRouter, HTTPException, Query, Response

from app.services.agriculture_index import build_agriculture_long_view, calculate_composite_index
from app.services.agriculture_market_context import build_agriculture_market_context
from app.services.agriculture_report_desk import build_calendar_ics, build_report_desk


router = APIRouter(prefix="/agriculture")


@router.get("/report-desk")
def get_agriculture_report_desk(
    symbol: str = Query("ZC"),
    years: int = Query(2, ge=1, le=150),
    metric: str = Query("ending_stocks"),
):
    try:
        return build_report_desk(symbol=symbol, years=years, selected_metric=metric)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc).strip("'")) from exc


@router.get("/report-desk/calendar.ics")
def get_agriculture_report_calendar():
    return Response(
        content=build_calendar_ics(),
        media_type="text/calendar",
        headers={"Content-Disposition": 'attachment; filename="agriculture-report-calendar.ics"'},
    )


@router.get("/context")
def get_agriculture_context(symbol: str = Query("ZC")):
    try:
        return build_agriculture_market_context(symbol)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc).strip("'")) from exc


@router.get("/overview")
def get_agriculture_overview(days: int = Query(365, ge=90, le=1095)):
    data = page_view("AGRICULTURE_STABILITY", days, calculate_composite_index)
    return {
        "as_of": data["as_of"],
        "snapshot_source": data["snapshot_source"],
        "regime_label": data["regime_label"],
        "stability_score": data["stability_score"],
        "stability_components": data["stability_components"],
        "component_history": data.get("component_history", []),
        "summary": data["summary"],
        "composite": data["composite"],
        "groups": data["groups"],
        "strongest_markets": data["strongest_markets"],
        "weakest_markets": data["weakest_markets"],
        "correlations": data["correlations"],
        "macro_pressure": data["macro_pressure"],
        "special_signals": data["special_signals"],
        "availability": data["availability"],
        "warnings": data["warnings"],
    }


@router.get("/history")
def get_agriculture_history(days: int = Query(365, ge=90, le=1095)):
    data = page_view("AGRICULTURE_STABILITY", days, calculate_composite_index)
    return {
        "as_of": data["as_of"],
        "history": data["composite"].get("history", []),
        "changes": data["composite"].get("changes", {}),
        "volatility": data["composite"].get("volatility"),
    }


@router.get("/sectors")
def get_agriculture_sectors(days: int = Query(365, ge=90, le=1095)):
    data = page_view("AGRICULTURE_STABILITY", days, calculate_composite_index)
    return {
        "as_of": data["as_of"],
        "groups": data["groups"],
        "group_weights": data["composite"].get("group_weights", {}),
        "availability": data["availability"],
    }


@router.get("/correlations")
def get_agriculture_correlations(days: int = Query(365, ge=90, le=1095)):
    data = page_view("AGRICULTURE_STABILITY", days, calculate_composite_index)
    return {
        "as_of": data["as_of"],
        "correlations": data["correlations"],
        "special_signals": data["special_signals"],
    }


@router.get("/long-view")
def get_agriculture_long_view():
    """Monthly stability history for 30-year lookback."""
    history = build_agriculture_long_view(years=30)
    return {"history": history}


@router.get("/macro")
def get_agriculture_macro(days: int = Query(365, ge=90, le=1095)):
    data = page_view("AGRICULTURE_STABILITY", days, calculate_composite_index)
    return {
        "as_of": data["as_of"],
        "macro_pressure": data["macro_pressure"],
        "special_signals": data["special_signals"],
        "availability": {
            "missing_macro_series": data["availability"].get("missing_macro_series", []),
        },
    }
