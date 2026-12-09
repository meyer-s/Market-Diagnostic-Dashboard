from datetime import date
from types import SimpleNamespace

import pytest

from fastapi.testclient import TestClient
from fastapi import FastAPI

from app.api.fed_rate_path import router
from app.services import fed_rate_path


def test_market_import_checks_dates_source_and_duplicate_rows():
    csv = "date,instrument,close\n2026-12-08,2026-12,95.9375\n2026-12-09,GC,4140"
    assert fed_rate_path.read_market_csv(csv, date(2026, 12, 8)) == [
        {"date": "2026-12-08", "instrument": "2026-12", "close": 95.9375},
    ]
    with pytest.raises(ValueError, match="row 4"):
        fed_rate_path.read_market_csv(csv + "\n2026-12-08,2026-12,95.9375", date(2026, 12, 9))


def test_unconfigured_public_route_returns_reference_without_prices(monkeypatch):
    monkeypatch.delenv("FED_RATE_PATH_MARKET_CSV_URL", raising=False)
    saved = SimpleNamespace(
        payload=[{"date": "2026-12-08", "effr": 3.89, "low": 3.75, "high": 4}],
        is_fresh=lambda ttl: True,
    )
    monkeypatch.setattr(fed_rate_path, "load_response_snapshot", lambda _key: saved)
    app = FastAPI()
    app.include_router(router)
    response = TestClient(app).get("/fed-rate-path")
    assert response.status_code == 200
    assert response.json() == {"reference": saved.payload, "configured": False, "rows": []}
