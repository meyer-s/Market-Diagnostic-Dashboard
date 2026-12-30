"""Keep published editorial judgements separate from dated model readings."""
from datetime import date, datetime

from app.services.model_history import model_history
from app.utils.db_helpers import get_db_session

_PREFIX = "market-diagnostic-"
_AI_TAG = "ai-view:"
_STATES = {"RED", "YELLOW", "GREEN"}


def recap_day(slug):
    if slug.startswith(_PREFIX):
        try:
            return date.fromisoformat(slug[len(_PREFIX):])
        except ValueError:
            pass
    return None


def dated_readings(days):
    valid = {day for day in days if day and 0 <= (datetime.utcnow().date() - day).days <= 1095}
    if not valid:
        return {}
    with get_db_session() as db:
        rows = model_history(db, max(1, (datetime.utcnow().date() - min(valid)).days))
    return {row["timestamp"][:10]: row for row in rows
            if row["state"] in _STATES and date.fromisoformat(row["timestamp"][:10]) in valid}


def publication_labels(reading, ai, tags):
    # Reserve only our own provenance tags. Keep the existing DB enum compatible.
    clean = [t for t in tags if not t.startswith(_AI_TAG)]
    return (reading["state"] if reading else ai), [*clean, _AI_TAG + ai]


def label_recaps(posts):
    days = [recap_day(post.slug) for post in posts]
    readings = dated_readings(days)
    for post, day in zip(posts, days):
        if not day:
            continue
        tags = post.tags
        ai = next((t[len(_AI_TAG):] for t in tags if t.startswith(_AI_TAG)), None)
        original = post.status
        post.tags = [t for t in tags if not t.startswith(_AI_TAG)]
        post.model_date = day.isoformat()
        post.model_state = readings.get(post.model_date, {}).get("state")
        post.editorial_state = ai if ai in _STATES else original
        post.editorial_source = "AI" if ai in _STATES else "Original"
    return posts
