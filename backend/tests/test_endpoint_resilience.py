from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timedelta

import pytest

from app.api import indicators, market_internals
from app.services import muni_data, real_estate_index
from app.services.endpoint_response_cache import ResponseSnapshot


@pytest.fixture(autouse=True)
def _avoid_external_refresh_locks(monkeypatch):
    @asynccontextmanager
    async def no_op_async_lock(_cache_key: str):
        yield

    monkeypatch.setattr(
        indicators,
        "async_response_refresh_lock",
        no_op_async_lock,
    )
    monkeypatch.setattr(
        muni_data,
        "async_response_refresh_lock",
        no_op_async_lock,
    )


def _snapshot(cache_key: str, payload, age_seconds: int = 7200) -> ResponseSnapshot:
    cached_at = datetime.utcnow() - timedelta(seconds=age_seconds)
    return ResponseSnapshot(
        cache_key=cache_key,
        payload=payload,
        cached_at=cached_at,
        age_seconds=float(age_seconds),
    )


def test_market_internals_cold_reads_never_fetch_or_reuse_alias_cache(monkeypatch):
    from app.services import collector_status, exchange_breadth, exchange_directory, exchange_reports, listing_breadth

    reads = []

    def missing(key):
        reads.append(key)
        return None

    for module in (collector_status, exchange_directory, exchange_reports, exchange_breadth, listing_breadth):
        monkeypatch.setattr(module, "load_response_snapshot", missing)
        monkeypatch.setattr(module, "store_response_snapshot", lambda *_: pytest.fail("Read attempted a write"))
    monkeypatch.setattr(exchange_reports, "_download", lambda *_: pytest.fail("Read attempted a download"))
    monkeypatch.setattr(exchange_directory, "_download", lambda *_: pytest.fail("Read attempted a download"))
    monkeypatch.setattr(listing_breadth.yf, "Ticker", lambda *_: pytest.fail("Read attempted a quote"))
    for days in (30, 90, 180, 365):
        payload = market_internals.get_market_internals_overview(days)
        assert payload["history"] == []
        assert payload["composite"]["volume_advancing"] is None
        assert payload["data_quality"]["status"] == "partial"
        assert not payload["data_quality"]["cacheable"]
        assert market_internals.get_reported_history(days)["breadth"] == []
    assert set(reads) == {collector_status.REGISTRATION, collector_status.SCHEDULED, collector_status.BACKFILL,
                          exchange_reports.KEY, exchange_directory.KEY, exchange_breadth.KEY,
                          *(listing_breadth.snapshot_key(k) for k in "ANQ")}


def test_analyst_components_use_stored_vix_when_yahoo_is_rate_limited(
    monkeypatch,
) -> None:
    from app.services.ingestion import fred_client, yahoo_client

    start = datetime.utcnow().date() - timedelta(days=1000)
    dates = [(start + timedelta(days=index)).isoformat() for index in range(1000)]

    class FakeYahooClient:
        def fetch_series(self, symbol: str, start_date: str):
            if symbol == "^VIX":
                raise RuntimeError("429 rate limited")
            return []

    class FakeFredClient:
        async def fetch_series(self, series_id: str, start_date: str):
            base = {
                "BAMLH0A0HYM2": 3.0,
                "DGS10": 4.0,
                "BAMLC0A4CBBB": 5.0,
            }[series_id]
            return [
                {"date": date, "value": base + index * 0.001}
                for index, date in enumerate(dates)
            ]

    stored_vix = [
        {"date": date, "value": 15.0 + index * 0.005}
        for index, date in enumerate(dates)
    ]
    monkeypatch.setattr(yahoo_client, "YahooClient", FakeYahooClient)
    monkeypatch.setattr(fred_client, "FredClient", FakeFredClient)
    monkeypatch.setattr(
        indicators,
        "_stored_indicator_raw_series",
        lambda code, _start: stored_vix if code == "VIX" else [],
    )

    result = asyncio.run(
        indicators._build_analyst_anxiety_components(days=365)
    )

    assert result
    assert result[-1]["vix"]["source"] == "stored_indicator_history"
    assert result[-1]["data_quality"]["status"] == "partial"
    assert result[-1]["data_quality"]["reason"] == "live_vix_provider_unavailable"


def test_analyst_component_failure_reuses_stale_list_contract(monkeypatch) -> None:
    prior = [{"date": "2026-07-28", "vix": {"value": 18.0}}]
    snapshot = _snapshot(
        "indicator-components:analyst-confidence:365",
        prior,
        age_seconds=20_000,
    )
    monkeypatch.setattr(indicators, "load_response_snapshot", lambda _key: snapshot)

    async def failed_builder(_days):
        raise RuntimeError("providers unavailable")

    monkeypatch.setattr(
        indicators,
        "_build_analyst_anxiety_components",
        failed_builder,
    )

    result = asyncio.run(indicators.get_analyst_anxiety_components(days=365))

    assert isinstance(result, list)
    assert result[0]["vix"]["value"] == 18.0
    assert result[0]["data_quality"]["status"] == "stale"
    assert result[0]["data_quality"]["reason"] == "analyst_component_refresh_failed"


def test_analyst_empty_cold_response_is_not_persisted(monkeypatch) -> None:
    stored = []
    monkeypatch.setattr(indicators, "load_response_snapshot", lambda _key: None)

    async def empty_builder(_days):
        return []

    monkeypatch.setattr(
        indicators,
        "_build_analyst_anxiety_components",
        empty_builder,
    )
    monkeypatch.setattr(
        indicators,
        "store_response_snapshot",
        lambda *args, **kwargs: stored.append((args, kwargs)),
    )

    result = asyncio.run(indicators.get_analyst_anxiety_components(days=365))

    assert result == []
    assert stored == []


def test_analyst_equal_quality_partial_refresh_advances_snapshot(
    monkeypatch,
) -> None:
    prior = [
        {
            "date": "2026-07-27",
            "data_quality": {"status": "partial"},
            "vix": {"value": 18.0, "source": "stored_indicator_history"},
            "hy_oas": {"value": 3.0},
            "composite": {"stability_score": 55.0},
        }
    ]
    refreshed = [
        {
            "date": "2026-07-28",
            "data_quality": {"status": "partial"},
            "vix": {"value": 17.5, "source": "stored_indicator_history"},
            "hy_oas": {"value": 2.9},
            "composite": {"stability_score": 58.0},
        }
    ]
    snapshot = _snapshot(
        "indicator-components:analyst-confidence:365",
        prior,
        age_seconds=20_000,
    )
    stored = []
    monkeypatch.setattr(indicators, "load_response_snapshot", lambda _key: snapshot)

    async def refreshed_builder(_days):
        return refreshed

    monkeypatch.setattr(
        indicators,
        "_build_analyst_anxiety_components",
        refreshed_builder,
    )
    monkeypatch.setattr(
        indicators,
        "store_response_snapshot",
        lambda key, payload: stored.append((key, payload)),
    )

    result = asyncio.run(indicators.get_analyst_anxiety_components(days=365))

    assert result == refreshed
    assert stored == [
        ("indicator-components:analyst-confidence:365", refreshed)
    ]


def test_analyst_lower_quality_refresh_retains_materially_better_snapshot(
    monkeypatch,
) -> None:
    prior = [
        {
            "date": "2026-07-27",
            "data_quality": {"status": "complete"},
            "vix": {"value": 18.0, "source": "yahoo_live"},
            "hy_oas": {"value": 3.0},
            "move": {"value": 95.0},
            "erp_proxy": {"spread": 1.0},
            "composite": {"stability_score": 55.0},
        }
    ]
    degraded = [
        {
            "date": "2026-07-28",
            "data_quality": {"status": "partial"},
            "vix": {"value": 17.5, "source": "stored_indicator_history"},
            "hy_oas": {"value": 2.9},
            "composite": {"stability_score": 58.0},
        }
    ]
    snapshot = _snapshot(
        "indicator-components:analyst-confidence:365",
        prior,
        age_seconds=20_000,
    )
    monkeypatch.setattr(indicators, "load_response_snapshot", lambda _key: snapshot)

    async def degraded_builder(_days):
        return degraded

    monkeypatch.setattr(
        indicators,
        "_build_analyst_anxiety_components",
        degraded_builder,
    )
    monkeypatch.setattr(
        indicators,
        "store_response_snapshot",
        lambda *_args, **_kwargs: pytest.fail(
            "lower-quality Analyst evidence must not overwrite the prior"
        ),
    )

    result = asyncio.run(indicators.get_analyst_anxiety_components(days=365))

    assert result[0]["date"] == "2026-07-27"
    assert result[0]["data_quality"]["status"] == "stale"
    assert (
        result[0]["data_quality"]["reason"]
        == "analyst_component_refresh_lower_quality"
    )


def test_analyst_singleflight_rechecks_shared_snapshot(monkeypatch) -> None:
    fresh = _snapshot(
        "indicator-components:analyst-confidence:365",
        [{"date": "2026-07-28", "vix": {"value": 18.0}}],
        age_seconds=30,
    )
    snapshots = iter([None, fresh])
    monkeypatch.setattr(
        indicators,
        "load_response_snapshot",
        lambda _key: next(snapshots),
    )

    async def must_not_build(_days):
        pytest.fail("the lock winner's fresh Analyst snapshot must be reused")

    monkeypatch.setattr(
        indicators,
        "_build_analyst_anxiety_components",
        must_not_build,
    )

    result = asyncio.run(indicators.get_analyst_anxiety_components(days=365))

    assert result == fresh.payload


def test_analyst_component_snapshot_older_than_limit_is_not_reused(
    monkeypatch,
) -> None:
    snapshot = _snapshot(
        "indicator-components:analyst-confidence:365",
        [{"date": "2026-07-01", "vix": {"value": 18.0}}],
        age_seconds=8 * 24 * 60 * 60,
    )
    monkeypatch.setattr(indicators, "load_response_snapshot", lambda _key: snapshot)

    async def failed_builder(_days):
        raise RuntimeError("providers unavailable")

    monkeypatch.setattr(
        indicators,
        "_build_analyst_anxiety_components",
        failed_builder,
    )

    with pytest.raises(RuntimeError, match="providers unavailable"):
        asyncio.run(indicators.get_analyst_anxiety_components(days=365))


def test_public_credit_failure_reuses_stale_snapshot(monkeypatch) -> None:
    prior = {
        "composite": {
            "coverage_live": 4,
            "coverage_total": 4,
            "score": 62.0,
        },
        "warnings": [],
    }
    snapshot = _snapshot(
        "indicator-components:public-credit-v2:730",
        prior,
        age_seconds=30_000,
    )
    monkeypatch.setattr(muni_data, "load_response_snapshot", lambda _key: snapshot)

    async def failed_builder(days: int):
        raise RuntimeError(f"failed for {days}")

    monkeypatch.setattr(muni_data, "_build_muni_subsystem", failed_builder)

    result = asyncio.run(muni_data.get_muni_subsystem(days=730))

    assert result["composite"]["score"] == 62.0
    assert result["data_quality"]["status"] == "stale"
    assert result["data_quality"]["reason"] == "public_credit_refresh_failed"


@pytest.mark.parametrize("age_seconds,expected_status", [(30_000, 200), (8 * 24 * 3600, 502)])
def test_municipal_provider_failure_only_reuses_bounded_national_snapshot(monkeypatch, age_seconds, expected_status):
    from fastapi import HTTPException

    national = {"period_start": "2026-11-17", "curve": [{"maturity": "1Y", "yield": 3.1}], "data_quality": {"stale": False}}
    snapshot = _snapshot("yield-curve-comparison-v3:municipal", national, age_seconds=age_seconds)

    def load(key):
        assert key == "yield-curve-comparison-v3:municipal"
        return snapshot

    async def failed(_comparison):
        raise indicators.ComparisonUnavailable("MBIS unavailable")

    monkeypatch.setattr(indicators, "load_response_snapshot", load)
    monkeypatch.setattr(indicators, "fetch_curve_comparison", failed)
    if expected_status == 502:
        with pytest.raises(HTTPException) as raised:
            asyncio.run(indicators.get_yield_curve_comparison("municipal"))
        assert raised.value.status_code == 502
    else:
        result = asyncio.run(indicators.get_yield_curve_comparison("municipal"))
        assert result["curve"] == national["curve"]
        assert result["data_quality"]["stale"]


def test_retired_municipal_offerings_cache_is_not_reused(monkeypatch):
    async def failed(_comparison):
        raise indicators.ComparisonUnavailable("no national benchmark")

    def load(key):
        if key == "yield-curve-comparison-v2:municipal":
            return _snapshot(key, {"period_start": "2026-10-07", "curve": ["old NYC offering"]}, age_seconds=10)
        return None

    from fastapi import HTTPException
    monkeypatch.setattr(indicators, "load_response_snapshot", load)
    monkeypatch.setattr(indicators, "fetch_curve_comparison", failed)
    with pytest.raises(HTTPException) as raised:
        asyncio.run(indicators.get_yield_curve_comparison("municipal"))
    assert raised.value.status_code == 502


def test_municipal_refresh_does_not_regress_publisher_time_on_the_same_day(monkeypatch):
    prior = {"period_start": "2026-11-18", "as_of": "2026-11-18T13:00:00-05:00", "data_quality": {"stale": False}}
    snapshot = _snapshot("yield-curve-comparison-v3:municipal", prior, age_seconds=30_000)

    async def older(_comparison):
        return {**prior, "as_of": "2026-11-18T10:00:00-05:00"}

    monkeypatch.setattr(indicators, "load_response_snapshot", lambda _: snapshot)
    monkeypatch.setattr(indicators, "fetch_curve_comparison", older)
    result = asyncio.run(indicators.get_yield_curve_comparison("municipal"))
    assert result["as_of"] == prior["as_of"]
    assert result["data_quality"]["reason"] == "yield_curve_comparison_period_regressed"


def test_public_credit_singleflight_rechecks_shared_snapshot(monkeypatch) -> None:
    fresh = _snapshot(
        "indicator-components:public-credit-v2:730",
        {
            "composite": {
                "coverage_live": 4,
                "coverage_total": 4,
                "score": 62.0,
            }
        },
        age_seconds=30,
    )
    snapshots = iter([None, fresh])
    monkeypatch.setattr(
        muni_data,
        "load_response_snapshot",
        lambda _key: next(snapshots),
    )

    async def must_not_build(days: int):
        pytest.fail(
            f"the lock winner's fresh public-credit snapshot must be reused: {days}"
        )

    monkeypatch.setattr(muni_data, "_build_muni_subsystem", must_not_build)

    result = asyncio.run(muni_data.get_muni_subsystem(days=730))

    assert result == fresh.payload


def test_real_estate_failure_reuses_stale_snapshot(monkeypatch) -> None:
    prior = {
        "stability_score": 57.0,
        "availability": {
            "available_count": 8,
            "total_configured": 8,
            "missing_macro_series": [],
        },
        "warnings": [],
    }
    snapshot = _snapshot("real-estate:overview:365", prior)
    monkeypatch.setattr(
        real_estate_index,
        "load_response_snapshot",
        lambda _key: snapshot,
    )
    monkeypatch.setattr(
        real_estate_index,
        "_build_real_estate_index",
        lambda days: (_ for _ in ()).throw(RuntimeError(f"failed for {days}")),
    )

    result = real_estate_index.calculate_real_estate_index(days=365)

    assert result["stability_score"] == 57.0
    assert result["data_quality"]["status"] == "stale"
    assert result["data_quality"]["reason"] == "real_estate_overview_refresh_failed"


def test_real_estate_cached_read_returns_weekend_snapshot_without_provider_io(
    monkeypatch,
) -> None:
    prior = {
        "stability_score": 57.0,
        "availability": {
            "available_count": 8,
            "total_configured": 8,
            "missing_macro_series": [],
        },
        "warnings": [],
    }
    snapshot = _snapshot(
        "real-estate:overview:365",
        prior,
        age_seconds=3 * 24 * 60 * 60,
    )
    monkeypatch.setattr(
        real_estate_index,
        "load_response_snapshot",
        lambda _key: snapshot,
    )
    monkeypatch.setattr(
        real_estate_index,
        "_build_real_estate_index",
        lambda days: pytest.fail(f"cached dashboard reads must not refresh providers: {days}"),
    )

    result = real_estate_index.get_cached_real_estate_index(days=365)

    assert result is not None
    assert result["stability_score"] == 57.0
    assert result["data_quality"]["status"] == "stale"
    assert result["data_quality"]["reason"] == "real_estate_overview_cached_snapshot"
