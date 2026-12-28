"""Regression checks using disposable fixtures only."""
from contextlib import nullcontext
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api import news
from app.models.news_article import NewsArticle
from app.services import agriculture_report_desk as ag, energy_index as energy


def test_archive_filters_and_orders_before_paging(monkeypatch):
    engine = create_engine("sqlite://")
    NewsArticle.__table__.create(engine)
    now = datetime.utcnow()
    with Session(engine) as db:
        monkeypatch.setattr(news, "get_db_session", lambda: nullcontext(db))
        monkeypatch.setattr(news, "list_news_tickers", lambda _: [SimpleNamespace(symbol=s) for s in ("A", "B", "C")])
        for i in range(223):
            db.add(NewsArticle(id=i+1, symbol="B" if i < 2 else "A", title=str(i), guid=str(i),
                               published_at=now - timedelta(minutes=225-i)))
        db.add(NewsArticle(id=300, symbol="A", published_at=now + timedelta(hours=1)))
        db.add(NewsArticle(id=301, symbol="A", published_at=now - timedelta(days=8)))
        db.flush()
        page = news.news_archive(sort="oldest")
        assert page["total"] == 223 and page["articles"][0]["id"] == 1
        assert page["symbols"] == ["A", "B"] and page["configured"] == 3
        assert [r["id"] for r in news.news_archive(symbol="b")["articles"]] == [2, 1]
        overflow = news.news_archive(page=999)
        assert overflow["requested_page"] == 999 and overflow["page"] == 19
        assert news.news_archive(symbol="C")["total"] == 0
        with pytest.raises(news.HTTPException):
            news.news_archive(hours=0)


def test_published_cftc_dates_and_cutoff():
    report = next(row for row in ag.REPORT_CATALOG if row["id"] == "cot")
    assert "Twice weekly" in report["cadence"]
    assert "survey" in report["description"]
    for stamp, expected in [
        ("2026-12-28T16:00", "2026-12-30"), ("2026-12-30T15:31", "2027-01-04"),
        ("2027-01-04T15:31", "2027-01-06"), ("2027-06-18T10:00", "2027-06-21"),
        ("2028-01-01T00:00", None),
    ]:
        at = datetime.fromisoformat(stamp).replace(tzinfo=ag.EASTERN)
        event = next((x for x in ag.build_release_calendar(at) if x["report_id"] == "cot"), None)
        assert (event["date"] if event else None) == expected


def test_energy_partial_year_does_not_replace_complete_fallback(monkeypatch):
    monkeypatch.setattr(energy, "_MIX_CACHE", {})
    monkeypatch.setattr(energy, "_fetch_eia_generation_mix", lambda **_: {"coal": [{"year": 2026, "value": 1}]})
    data = energy.fetch_generation_mix()
    assert data["latest_year"] == 2025 and data["fallback_used"]
    assert sum(data["latest_by_fuel"].values()) == 734928 + 19245 + 1811004 + 785304 + 241303 + 461577 + 393343 + 15628
    assert data["summary"]["fossil_pct"] == round(2565177 / sum(data["latest_by_fuel"].values()) * 100, 1)
    assert all(r["year"] == 2025 for rows in data["series"].values() for r in rows)


def test_energy_complete_year_is_retained(monkeypatch):
    monkeypatch.setattr(energy, "_MIX_CACHE", {})
    rows = {fuel: [{"year": 2026, "value": 4}] for fuel in energy.GENERATION_MIX_FALLBACK}
    monkeypatch.setattr(energy, "_fetch_eia_generation_mix", lambda **_: rows)
    data = energy.fetch_generation_mix()
    assert not data["fallback_used"] and set(data["latest_pct"].values()) == {12.5}


def test_breadth_base_is_not_a_rebased_ratio():
    from app.services.indicator_metadata import get_indicator_metadata

    text = get_indicator_metadata("BREADTH_HEALTH")["typical_range"]
    assert "adjusted ETF prices directly" in text and "near 1.0" not in text


def test_consumer_method_includes_both_terms():
    from app.services.indicator_metadata import get_indicator_metadata

    scoring = get_indicator_metadata("CONSUMER_HEALTH")["scoring"]
    assert "85%" in scoring and "15%" in scoring and "XLY/XLP" in scoring


def test_energy_gas_summary_identifies_the_conventional_series():
    note = energy._regime_summary(45, None, None, 3.14, None, None)
    assert "conventional regular gasoline" in note and "$3.14" in note
