"""Read only checked daily exchange snapshots. No quote aliases or on-demand downloads."""
from datetime import datetime, timezone

from fastapi import APIRouter, Query

from app.services.collector_status import view as collector_view
from app.services.exchange_breadth import history_view
from app.services.exchange_directory import directory_history
from app.services.exchange_reports import reported_history
from app.services.listing_breadth import sample_view
from app.services.price_coverage import include_coverage

router = APIRouter()
EXCHANGES = {"nyse": ("nyse", "NYSE"), "amex": ("american", "NYSE American"), "nsdq": ("nasdaq", "Nasdaq")}
METRICS = ("advancing", "declining", "volume_advancing", "volume_declining", "new_highs", "new_lows")
MIN_DATES = 20


def _make_snapshot(
    adv: int,
    dec: int,
    vol_adv: float,
    vol_dec: float,
    highs: int,
    lows: int,
    participation_pct: float,
) -> dict[str, object]:
    breadth_total = max(adv + dec, 1)
    vol_total = max(vol_adv + vol_dec, 1.0)
    hl_total = max(highs + lows, 1)
    return {
        "advancing": adv,
        "declining": dec,
        "advancing_pct": adv / breadth_total * 100.0,
        "declining_pct": dec / breadth_total * 100.0,
        "ad_rate": float(adv - dec),
        "volume_advancing": vol_adv,
        "volume_declining": vol_dec,
        "volume_advancing_pct": vol_adv / vol_total * 100.0,
        "volume_declining_pct": vol_dec / vol_total * 100.0,
        "new_highs": highs,
        "new_lows": lows,
        "new_highs_pct": highs / hl_total * 100.0,
        "new_lows_pct": lows / hl_total * 100.0,
        "participation_pct": participation_pct,
    }


def _daily(value):
    if not value or any(value.get(k) is None for k in METRICS):
        return None
    n = value["listed"]
    moving = value["advancing"] + value["declining"]
    return dict(universe_size=n, **_make_snapshot(*(value[k] for k in METRICS), 100 * moving / n))


def _bucket(label, history, latest, size, source):
    if len(history) >= MIN_DATES and history[-1]["date"] == latest:
        return dict(history[-1], label=label, history=history, source=source)
    fields = dict.fromkeys(_make_snapshot(0, 0, 0, 0, 0, 0, 0))
    return dict(fields, date=None, label=label, source="unavailable", universe_size=size, history=[],
                unavailable_reason="incomplete_exchange_history")


def overview(data):
    """Require 20 shared completed sessions including the latest for a composite."""
    latest = data["sessions"][-1]
    series = {key: [] for key in EXCHANGES}
    combined = []
    for row in data["breadth"]:
        values = []
        for key, (market, _) in EXCHANGES.items():
            value = row.get(market)
            point = _daily(value)
            if point:
                series[key].append(dict(date=row["date"], **point))
                values.append(value)
        if len(values) == len(EXCHANGES):
            totals = {k: sum(entry[k] for entry in values) for k in (*METRICS, "listed")}
            combined.append(dict(date=row["date"], **_daily(totals)))
    directory = next((r for r in data["directory"] if r["date"] == latest), {})
    buckets = {}
    for key, (market, label) in EXCHANGES.items():
        size = directory.get(market, {}).get("issues")
        buckets[key] = _bucket(label, series[key], latest, size, "exchange-universe-full")
    count = sum(bool(item["history"]) for item in buckets.values())
    size = sum(item["universe_size"] for item in buckets.values()) if directory else None
    composite = _bucket("Combined", combined, latest, size, "combined")
    complete = bool(composite["history"])
    quality = {
        "status": "complete" if complete else "partial",
        "latest_completed_session": latest,
        "stale": False,
        "exchange_history_coverage": count,
        "exchange_history_total": len(EXCHANGES),
        "representative_exchange_coverage": count,
        "representative_exchange_total": len(EXCHANGES),
        "representative": complete,
        "cacheable": complete,
        "provider_request_shape": "verified_snapshots_only",
    }
    return dict(as_of=datetime.now(timezone.utc).isoformat(), days=data["window_days"], exchanges=buckets,
                history=composite["history"], composite=composite, data_quality=quality)


def _reports(days):
    data = reported_history(days)
    data["directory"] = directory_history(data["sessions"])
    data["breadth"] = history_view(data)
    return data


@router.get("/market-internals/reported-history")
def get_reported_history(days: int = Query(90, ge=30, le=365)):
    data = _reports(days)
    include_coverage(data)
    data["collector"] = collector_view()
    data["samples"] = sample_view(days)["markets"]
    return data


@router.get("/market-internals/overview")
def get_market_internals_overview(days: int = Query(90, ge=30, le=365)):
    return overview(_reports(days))
