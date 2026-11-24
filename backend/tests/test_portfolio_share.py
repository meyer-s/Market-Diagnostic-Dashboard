import base64
import json

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.models.portfolio_scenario import PortfolioScenario
from app.services import portfolio_share


def test_shared_snapshot_is_durable_and_retries_are_idempotent(monkeypatch, tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path}/scenario.db")
    PortfolioScenario.__table__.create(engine)
    monkeypatch.setattr(portfolio_share, "SessionLocal", sessionmaker(bind=engine))
    scenario = dict(version=1, captured="2026-11-24T19:00:00Z", retrieved=None, hidden=[],
                    settings=dict(selected="custom", initial=100, regimeKey="none", liveInputs=None),
                    resultCheck="ab12cd34")
    payload = base64.urlsafe_b64encode(json.dumps(scenario).encode()).decode().rstrip("=")
    share_id = portfolio_share.save_scenario(payload)
    assert len(share_id) == 16
    engine.dispose()
    assert portfolio_share.save_scenario(payload) == share_id
    assert portfolio_share.load_scenario(share_id) == payload
    assert portfolio_share.load_scenario("missing") is None
    with pytest.raises(ValueError):
        portfolio_share.save_scenario("e30")
