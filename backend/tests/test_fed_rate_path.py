from datetime import date, datetime, timezone
from types import SimpleNamespace

import pytest

from fastapi.testclient import TestClient
from fastapi import FastAPI

from app.api import fed_rate_path as api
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
    async def latest_decision():
        return {"date": "2026-12-09", "low": 4, "high": 4.25}

    monkeypatch.setattr(api, "get_latest_decision", latest_decision)
    app = FastAPI()
    app.include_router(api.router)
    response = TestClient(app).get("/fed-rate-path")
    assert response.status_code == 200
    payload = response.json()
    assert payload["reference"] == saved.payload
    assert payload["latest_decision"]["high"] == 4.25
    assert "settled_through" in payload["market_clock"]
    assert not payload["configured"]
    assert payload["rows"] == []


def test_clocks_wait_until_after_settlement_and_roll_past_thanksgiving():
    before = datetime.fromisoformat("2026-12-09T14:28:00-05:00")
    after = datetime.fromisoformat("2026-12-09T15:15:00-05:00")
    holiday = datetime.fromisoformat("2026-11-26T17:00:00-05:00")
    assert fed_rate_path.market_clock(before)["settled_through"] == "2026-12-08"
    assert fed_rate_path.market_clock(after)["settled_through"] == "2026-12-09"
    assert fed_rate_path.market_clock(holiday)["settled_through"] == "2026-11-25"
    assert fed_rate_path.is_settlement_session(date(2026, 11, 27))
    holiday_row = "date,instrument,close\n2026-11-26,2026-12,95.9"
    assert not fed_rate_path.read_market_csv(holiday_row, date(2026, 12, 8))


def test_fed_implementation_note_separates_the_announcement_and_effective_date():
    released = datetime(2026, 12, 9, 19, tzinfo=timezone.utc)
    feed = b"""<rss><channel><item>
      <title>Federal Reserve issues FOMC statement</title>
      <link>https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm</link>
      <pubDate>Wed, 9 Dec 2026 19:00:00 GMT</pubDate>
    </item></channel></rss>"""
    assert fed_rate_path.latest_statement(feed, released.replace(hour=18)) is None
    assert fed_rate_path.latest_statement(feed, released)[0] == released
    note = """
      <p>Effective December 10, 2026, the Federal Open Market Committee directs the Desk to:</p>
      <p>Undertake open market operations as necessary to maintain the federal funds rate
         in a target range of 4 to 4-1/4 percent.</p>"""
    decision = fed_rate_path.parse_decision_note(note, released, "https://www.federalreserve.gov/")
    assert (decision["low"], decision["high"]) == (4, 4.25)
    assert (decision["date"], decision["effective_date"]) == ("2026-12-09", "2026-12-10")
