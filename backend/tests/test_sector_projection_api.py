from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from threading import Barrier
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from app.api import sector_projection as api
from app.core.db import Base
from app.models.endpoint_response_snapshot import EndpointResponseSnapshot
from app.models.options_alerts import OptionAlertEvent
from app.services import endpoint_response_cache


def _api_database(monkeypatch, url="sqlite:///:memory:"):
    engine = create_engine(url)
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine)
    run = SimpleNamespace(id=42, as_of_date=date(2026, 11, 1), created_at=datetime(2026, 11, 1, 20),
        model_version="test", system_state="RED", config_json={"price_as_of_date": "2026-10-30", "price_observations": {"XLE": "2026-10-30"}})
    monkeypatch.setattr(api, "get_db_session", sessions)
    monkeypatch.setattr(endpoint_response_cache, "get_db_session", sessions)
    monkeypatch.setattr(api, "get_latest_sector_projection_run", lambda db: run)
    return sessions()


def test_latest_api_distinguishes_run_day_from_price_session(monkeypatch):
    db = _api_database(monkeypatch)
    result = api.get_latest_projections()
    assert result["as_of_date"] == "2026-11-01"
    assert result["price_as_of_date"] == "2026-10-30"
    assert result["price_observations"] == {"XLE": "2026-10-30"}
    db.close()


def test_analytics_api_bounds_scanner_evidence_to_selected_run(monkeypatch):
    db = _api_database(monkeypatch)
    db.add_all([
        OptionAlertEvent(symbol="IN_WINDOW", triggered_at=datetime(2026, 11, 1, 23, 59)),
        OptionAlertEvent(symbol="TIE", triggered_at=datetime(2026, 11, 1, 23, 59)),
        OptionAlertEvent(symbol="START", triggered_at=datetime(2026, 9, 17)),
        OptionAlertEvent(symbol="FUTURE", triggered_at=datetime(2026, 11, 2)),
        OptionAlertEvent(symbol="TOO_OLD", triggered_at=datetime(2026, 9, 1)),
    ])
    db.commit()
    monkeypatch.setattr(api, "build_sector_projection_history", lambda *args: {})
    monkeypatch.setattr(api, "build_sector_projection_analytics", lambda **kwargs: {
        "selected_symbols": [event.symbol for event in kwargs["scanner_events"]],
        "as_of_date": kwargs["as_of"].isoformat(),
    })
    statements = []
    event.listen(db.bind, "before_cursor_execute", lambda conn, cursor, sql, *args: statements.append(sql))
    result = api.get_projection_analytics(days=60, scanner_days=45)
    assert result["selected_symbols"] == ["START", "IN_WINDOW", "TIE"]
    query, = [sql for sql in statements if "FROM option_alert_event" in sql and "ORDER BY" in sql]
    columns = query.split("FROM")[0]
    assert columns.count("option_alert_event.") == 4
    for name in ("symbol", "triggered_at", "selected_option_type", "opportunity_score"):
        assert f"option_alert_event.{name} " in columns
    assert result["run_id"] == 42
    assert result["price_as_of_date"] == "2026-10-30"
    db.close()


def test_analytics_snapshot_tracks_run_event_windows_and_ttl(monkeypatch):
    db = _api_database(monkeypatch)
    builds = []

    def history(_db, cutoff):
        builds.append(cutoff)
        return {}

    monkeypatch.setattr(api, "build_sector_projection_history", history)
    first = api.get_projection_analytics(days=365, scanner_days=45)
    assert first["scanner_coverage"]["total_events"] == 0
    db.add(OptionAlertEvent(symbol="AFTER", triggered_at=datetime(2026, 11, 2)))
    db.commit()
    assert api.get_projection_analytics(days=365, scanner_days=45)["run_id"] == 42
    assert len(builds) == 1
    db.add(OptionAlertEvent(symbol="XOM", triggered_at=datetime(2026, 11, 1)))
    db.commit()
    assert api.get_projection_analytics(days=365, scanner_days=45)["scanner_coverage"]["total_events"] == 1
    api.get_projection_analytics(days=365, scanner_days=30)
    api.get_projection_analytics(days=60, scanner_days=45)
    api.get_projection_analytics(days=365, scanner_days=45)
    assert len(builds) == 4
    api.get_latest_sector_projection_run(db).id = 43
    assert api.get_projection_analytics(days=365, scanner_days=45)["run_id"] == 43
    assert len(builds) == 5
    db.query(EndpointResponseSnapshot).update({"cached_at": datetime.utcnow() - timedelta(seconds=301)})
    db.commit()
    api.get_projection_analytics(days=365, scanner_days=45)
    assert len(builds) == 6
    db.close()


def test_concurrent_analytics_misses_share_one_build(monkeypatch, tmp_path):
    db = _api_database(monkeypatch, f"sqlite:///{tmp_path / 'sectors.db'}")
    readers = Barrier(4, timeout=10)
    builds = []

    def simultaneous_miss(key):
        # All readers must see the cold cache before any of them acquires the lock.
        readers.wait()
        return endpoint_response_cache.response_refresh_lock(key)

    def history(_db, cutoff):
        builds.append(cutoff)
        return {}

    monkeypatch.setattr(api, "response_refresh_lock", simultaneous_miss)
    monkeypatch.setattr(api, "build_sector_projection_history", history)
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: api.get_projection_analytics(days=365, scanner_days=45), range(4)))
    assert len(builds) == 1
    assert all(result["run_id"] == 42 for result in results)
    assert db.query(EndpointResponseSnapshot).count() == 1
    db.close()


def test_failed_analytics_build_is_not_cached(monkeypatch):
    db = _api_database(monkeypatch)

    def failed(*args):
        raise RuntimeError("history unavailable")

    with monkeypatch.context() as patch:
        patch.setattr(api, "build_sector_projection_history", failed)
        with pytest.raises(RuntimeError, match="history unavailable"):
            api.get_projection_analytics(days=365, scanner_days=45)
    assert db.query(EndpointResponseSnapshot).count() == 0
    assert api.get_projection_analytics(days=365, scanner_days=45)["run_id"] == 42
    db.close()
