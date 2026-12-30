"""The overview consumes validated observations only, with no proxy symbols."""
from datetime import datetime, timezone

import pytest

from app.api import market_internals as api
from app.services.exchange_reports import completed_sessions


def data():
    sessions = completed_sessions(datetime(2026, 12, 30, 17, tzinfo=timezone.utc), 90)[-40:]
    row = dict(advancing=90, declining=50, volume_advancing=4000, volume_declining=1000,
               new_highs=10, new_lows=0, listed=160)
    return dict(window_days=90, sessions=sessions,
                directory=[dict(date=sessions[-1], **{k: {"issues": 160} for k, _ in api.EXCHANGES.values()})],
                breadth=[dict(date=d, **{k: row.copy() for k, _ in api.EXCHANGES.values()}) for d in sessions])


def test_all_six_measurements_for_twenty_shared_dates_including_latest():
    payload = data()
    payload["breadth"] = payload["breadth"][-20:]
    view = api.overview(payload)
    assert view["data_quality"]["representative"]
    assert len(view["history"]) == 20
    assert view["composite"]["advancing"] == 270
    assert view["composite"]["new_lows"] == 0
    assert view["composite"]["participation_pct"] == 87.5
    assert view["composite"]["volume_advancing_pct"] == 80
    assert view["composite"]["volume_declining"] == 3000
    assert view["composite"]["date"] == "2026-12-29"
    assert view["composite"]["universe_size"] == 480


@pytest.mark.parametrize("key,market", [(k, v[0]) for k, v in api.EXCHANGES.items()])
@pytest.mark.parametrize("metric", api.METRICS)
def test_one_missing_latest_measurement_blocks_that_exchange_and_composite(key, market, metric):
    payload = data()
    payload["breadth"][-1][market][metric] = None
    view = api.overview(payload)
    assert view["data_quality"]["exchange_history_coverage"] == 2
    assert view["data_quality"]["status"] == "partial"
    assert not view["history"] and not view["data_quality"]["cacheable"]
    for bucket in (view["exchanges"][key], view["composite"]):
        assert all(bucket[k] is None for k in api.METRICS)
        assert bucket["source"] == "unavailable" and bucket["participation_pct"] is None


def test_twenty_dates_per_market_but_only_one_shared_session():
    payload = data()
    for i, day in enumerate(payload["breadth"][:-1]):
        del day["american" if i < 20 else "nyse"]
    view = api.overview(payload)
    assert view["data_quality"]["exchange_history_coverage"] == 3
    assert view["composite"]["source"] == "unavailable"
    assert not view["history"] and not view["data_quality"]["representative"]


def test_old_results_cannot_masquerade_as_latest_observation():
    payload = data()
    payload["breadth"].pop()
    payload["directory"].clear()
    view = api.overview(payload)
    assert view["composite"]["universe_size"] is None
    assert not view["history"] and not view["data_quality"]["exchange_history_coverage"]
