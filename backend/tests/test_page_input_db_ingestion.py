import asyncio
from datetime import datetime

import pytest
from app.models.endpoint_response_snapshot import EndpointResponseSnapshot
from app.services import system_overview_inputs as inputs

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.db import Base
from app.models.indicator import Indicator
from app.models.indicator_value import IndicatorValue
from app.services.ingestion import etl_runner


def _build_test_session(monkeypatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    testing_session_local = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)
    monkeypatch.setattr(etl_runner, "SessionLocal", testing_session_local)
    return testing_session_local


def _insert_indicator(session_factory, code: str):
    db = session_factory()
    db.add(
        Indicator(
            code=code,
            name=code.replace("_", " ").title(),
            source="DERIVED",
            source_symbol=f"{code}_OVERVIEW",
            category="market_page",
            direction=-1,
            lookback_days_for_z=365,
            threshold_green_max=40,
            threshold_yellow_max=70,
            weight=1.0,
        )
    )
    db.commit()
    db.close()


def test_ingest_page_input_persists_latest_point(monkeypatch):
    session_factory = _build_test_session(monkeypatch)
    _insert_indicator(session_factory, "AGRICULTURE_STABILITY")

    monkeypatch.setattr(inputs, "assess_freshness", lambda *args: {"stale": False})
    monkeypatch.setattr(inputs, "calculate_composite_index", lambda days: {
        "as_of": "2026-05-13T15:30:00", "stability_score": 66.0,
        "availability": {"available_count": 4},
        "component_history": [
            {"date": f"2026-05-{day}", "stability_score": score}
            for day, score in enumerate([58, 62], 12)
        ],
    })

    runner = etl_runner.ETLRunner()
    result = asyncio.run(runner.ingest_indicator("AGRICULTURE_STABILITY"))

    db = session_factory()
    indicator = db.query(Indicator).filter(Indicator.code == "AGRICULTURE_STABILITY").first()
    values = db.query(IndicatorValue).filter(IndicatorValue.indicator_id == indicator.id).all()

    saved = db.query(EndpointResponseSnapshot).one()
    assert saved.payload["stability_score"] == result["score"] == 66.0
    assert saved.cached_at == values[0].timestamp
    assert saved.payload["as_of"] == "2026-05-13T15:30:00Z"
    assert indicator.last_score == 66.0
    assert indicator.last_state == "YELLOW"
    assert [value.score for value in values] == [66.0]
    assert values[0].normalized_value == 66.0
    db.close()


def test_ingest_page_input_backfills_history(monkeypatch):
    session_factory = _build_test_session(monkeypatch)
    _insert_indicator(session_factory, "REAL_ESTATE_STABILITY")

    monkeypatch.setattr(inputs, "assess_freshness", lambda *args: {"stale": False})
    monkeypatch.setattr(inputs, "calculate_real_estate_index", lambda days: {
        "as_of": "2026-05-13T16:00:00", "stability_score": 63.0,
        "availability": {"available_count": 4},
        "stability_history": [
            {"date": f"2026-05-{day}", "value": score}
            for day, score in enumerate([52, 55, 60], 11)
        ],
    })

    runner = etl_runner.ETLRunner()
    result = asyncio.run(runner.ingest_indicator("REAL_ESTATE_STABILITY", backfill_days=3))

    db = session_factory()
    indicator = db.query(Indicator).filter(Indicator.code == "REAL_ESTATE_STABILITY").first()
    values = (
        db.query(IndicatorValue)
        .filter(IndicatorValue.indicator_id == indicator.id)
        .order_by(IndicatorValue.timestamp.asc())
        .all()
    )

    assert result["backfilled"] == 3
    assert indicator.last_score == 63.0
    assert [value.score for value in values] == [52.0, 55.0, 60.0, 63.0]
    db.close()


def test_bad_feed_does_not_publish_a_neutral_point(monkeypatch):
    factory = _build_test_session(monkeypatch)
    _insert_indicator(factory, "ENERGY_STABILITY")
    monkeypatch.setattr(inputs, "calculate_energy_index", lambda days: {
        "as_of": datetime.utcnow().isoformat(), "stability_score": 50,
        "availability": {"available_count": 0},
    })
    with pytest.raises(ValueError, match="No usable"):
        asyncio.run(etl_runner.ETLRunner().ingest_indicator("ENERGY_STABILITY"))
    with factory() as db:
        assert db.query(EndpointResponseSnapshot).count() == db.query(IndicatorValue).count() == 0


@pytest.mark.parametrize("code", inputs.get_page_input_codes())
def test_view_only_slices_charts(monkeypatch, code):
    stamp = datetime.utcnow()
    saved = EndpointResponseSnapshot(cached_at=stamp, payload={
        "as_of": stamp.isoformat(), "stability_score": 56,
        "stability_history": [{"date": str(i), "value": i} for i in range(365)],
    })
    monkeypatch.setattr(inputs, "load_response_snapshot", lambda key: saved)
    for days in (90, 180, 365):
        result = inputs.page_view(code, days, lambda days: pytest.fail("unexpected price refresh"))
        assert result["as_of"] == stamp.isoformat() and result["stability_score"] == 56
        assert result["stability_history"] == saved.payload["stability_history"][-days:]
        assert len(result["stability_history"]) == days
