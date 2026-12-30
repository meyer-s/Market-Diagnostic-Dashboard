from datetime import date, datetime, timezone
from types import SimpleNamespace

import pytest

from app.api import fed_rate_path, stock_projection
from app.api.precious_metals import _dollar_current
from app.services import endpoint_response_cache as cache
from app.services.metals_money import parse_months
from app.utils.system_scoring import compute_weighted_composite


def sample():
    columns = "REF_AREA,FREQ,MEASURE,UNIT_MEASURE,ADJUSTMENT,METHODOLOGY,TIME_PERIOD,OBS_VALUE,OBS_STATUS,UNIT_MULT"
    rows = [f"{country},M,MABM,XDC,Y,N,{year}-10,{value},A,6"
            for year in [2025, 2026]
            for country, value in [("JPN", 1400000000), ("GBR", 3000000), ("EA20", 17000000)]]
    return "\n".join([columns, *rows])


def test_same_month_and_units_required_for_year_over_year_panel():
    weeks = {date(2026, 10, 26): 23000, date(2025, 10, 27): 21000, date(2026, 11, 2): 26000}
    today = date(2026, 12, 30)
    result = parse_months(sample(), weeks, today)
    assert result["current"]["as_of"] == "2026-10-31"
    assert result["current"]["value"] == pytest.approx(23 + 10 + 3 * 1.27 + 17 * 1.1)
    assert result["yoy"] == pytest.approx(200 / result["previous"]["value"])
    for broken in [sample().replace("XDC", "IX"), sample().replace(",A,6", ",A,3"),
                   sample().replace("EA20", "OTHER"), sample().replace("2025-10", "2025-09")]:
        assert parse_months(broken, weeks, today) is None
    assert parse_months(sample(), weeks, date(2027, 1, 2)) is None


def test_dollar_matches_latest_published_week_through_holiday():
    now = datetime(2026, 12, 30, tzinfo=timezone.utc)
    assert _dollar_current(datetime(2026, 12, 24), now)
    assert not _dollar_current(datetime(2026, 12, 18), now)
    assert not _dollar_current(datetime(2026, 12, 24), datetime(2027, 1, 4, 21, 15, tzinfo=timezone.utc))


def test_missing_quote_time_is_never_usable(monkeypatch):
    stored = {}
    monkeypatch.setattr(cache, "store_response_snapshot", lambda key, obj: stored.update(obj))
    stock_projection._save_gld_quality({"mispricing_usable": True, "quality_reasons": ["quote_observation_unavailable"]})
    assert stored["status"] == "unusable" and stored["missing_time"]
    monkeypatch.setattr(cache, "load_response_snapshot", lambda key: SimpleNamespace(is_fresh=lambda age: False))
    assert stock_projection.gld_options_quality() == {"status": "unknown"}


def test_no_rate_path_without_market_rows(monkeypatch):
    monkeypatch.setattr(fed_rate_path, "get_market_prices", lambda clock: {"configured": True, "rows": []})
    assert not fed_rate_path.fed_rate_path_availability()["available"]


def test_incomplete_market_downgrades_confidence_without_changing_score():
    day = datetime(2026, 12, 30)
    result = compute_weighted_composite({"ENERGY_STABILITY": 32}, {"ENERGY_STABILITY": 1},
                                        timestamps_by_code={"ENERGY_STABILITY": day}, as_of=day,
                                        partial_codes=["ENERGY_STABILITY"])
    assert result["confidence"] == "MEDIUM" and result["composite_score"] == 32
