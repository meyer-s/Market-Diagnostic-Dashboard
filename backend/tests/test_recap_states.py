from datetime import datetime

from app.models.update_post import UpdateStatus
from app.schemas.update_post import UpdatePostListItem
from app.services import recap_states


def post(**fields):
    return UpdatePostListItem(id="1", title="Test", summary="Test", created_at=datetime(2026, 11, 10),
                              slug="market-diagnostic-2026-11-09", **fields)


def test_model_and_original_are_distinct_and_use_slug_date(monkeypatch):
    def readings(days):
        assert days[0].isoformat() == "2026-11-09"
        return {"2026-11-09": {"state": "YELLOW"}}
    monkeypatch.setattr(recap_states, "dated_readings", readings)
    archived = post(status="GREEN")
    state, tags = recap_states.publication_labels({"state": "YELLOW"}, UpdateStatus.RED, ["macro"])
    assert state == "YELLOW"
    published = post(status=state, tags=tags)
    recap_states.label_recaps([archived, published])
    assert archived.status == archived.editorial_state == "GREEN"
    assert archived.model_state == published.model_state == "YELLOW"
    assert published.editorial_state == "RED" and published.tags == ["macro"]


def test_no_model_state_does_not_present_editorial_view_as_model(monkeypatch):
    monkeypatch.setattr(recap_states, "dated_readings", lambda days: {})
    item = recap_states.label_recaps([post(status="GREEN")])[0]
    assert item.model_state is None and item.editorial_state == "GREEN"
    assert recap_states.recap_day("market-review-quarterly-2026-q4") is None
