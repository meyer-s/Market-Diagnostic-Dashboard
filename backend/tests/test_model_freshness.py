from datetime import datetime

import pytest

from app.services.freshness import assess_freshness
from app.services.ingestion.etl_runner import _consumer_dates
from app.utils.system_scoring import compute_weighted_composite


@pytest.mark.parametrize("code,day", [("UNRATE", 8), ("CONSUMER_HEALTH", 28)])
def test_monthly_observation_expires_after_release_and_midday_import(code, day):
    observed = datetime(2026, 11, 1)
    check = assess_freshness(code, observed, datetime(2026, 12, 30))
    assert check["next_release"] == f"2027-01-{day:02d}T08:30:00-05:00"
    assert not check["stale"]
    assert not assess_freshness(code, observed, datetime(2027, 1, day, 17, 59))["stale"]
    assert assess_freshness(code, observed, datetime(2027, 1, day, 18))["stale"]


def test_summer_release_uses_eastern_daylight_time():
    assert assess_freshness("UNRATE", datetime(2027, 5, 1), datetime(2027, 7, 2, 17))["stale"]


@pytest.mark.parametrize("code", ["SPY", "VIX", "BREADTH_HEALTH"])
def test_only_completed_sessions_count(code):
    observed = datetime(2026, 12, 23)
    for moment, stale in [(datetime(2026, 12, 24, 17, 59), False),
                          (datetime(2026, 12, 24, 18), True)]:
        assert assess_freshness(code, observed, moment, 0)["stale"] == stale
    assert not assess_freshness(code, observed, datetime(2026, 12, 27))["stale"]
    assert not assess_freshness(code, observed, datetime(2026, 12, 29, 20, 59))["stale"]
    assert assess_freshness(code, observed, datetime(2026, 12, 29, 21))["stale"]


@pytest.mark.parametrize("score,state", [(12, "RED"), (50, "YELLOW"), (78, "GREEN")])
def test_confidence_measures_data_not_direction(score, state):
    date = datetime(2026, 12, 23)
    result = compute_weighted_composite({"VIX": score}, {"VIX": 1},
                                        timestamps_by_code={"VIX": date}, as_of=date, core_codes=["VIX"])
    assert (result["confidence"], result["state"]) == ("HIGH", state)


def test_unavailable_inputs_remain_in_denominator():
    day = datetime(2026, 12, 30)
    args = dict(timestamps_by_code={"VIX": day}, as_of=day)
    for scores in [{"VIX": 80}, {"VIX": 80, "SPY": None}]:
        result = compute_weighted_composite(scores, {"VIX": 1, "SPY": 1}, **args, core_codes=["VIX", "SPY"])
        assert result["missing_codes"] == ["SPY"]
        assert result["coverage_ratio"] == result["core_coverage_ratio"] == 0.5
        assert result["state"] == "UNKNOWN" and result["confidence"] == "LOW"
        assert compute_weighted_composite(scores, {"VIX": 1, "SPY": 1}, **args,
                                          core_codes=["VIX"])["confidence"] == "MEDIUM"
    assert compute_weighted_composite({}, {"VIX": 1}, **args)["composite_score"] is None


def test_invalid_time_and_unknown_calendar_fallback():
    day = datetime(2028, 2, 23)
    for stamp in [None, datetime(2028, 2, 24)]:
        assert assess_freshness("VIX", stamp, day)["stale"]
    for code in ("SENTIMENT_COMPOSITE", "UNRATE", "CONSUMER_HEALTH"):
        result = assess_freshness(code, datetime(2028, 1, 1), day)
        assert result["basis"] == "estimated" and not result["stale"]
        assert assess_freshness(code, datetime(2027, 12, 1), datetime(2028, 4, 1))["stale"]


def test_cpi_alone_does_not_advance_consumer_observation_month():
    assert _consumer_dates({1, 2}, {1, 2, 3}, {1, 2}) == [1, 2]
    assert not _consumer_dates({}, {1}, {1})
