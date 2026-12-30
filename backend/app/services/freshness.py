"""Age of the model observation, independent of market direction and fetch time."""
from bisect import bisect_right
from datetime import datetime, timezone
from functools import lru_cache
from zoneinfo import ZoneInfo

from app.services.indicator_specs import INDICATOR_SPECS_BY_CODE

ET = ZoneInfo("America/New_York")
# Publication days by release month for the preceding reference month, 08:30 ET.
# https://www.bls.gov/schedule/news_release/empsit.htm
# https://www.bls.gov/schedule/2026/home.htm
# https://www.bea.gov/news/schedule/next-year (Personal Income and Outlays)
_RELEASES = {
    "UNRATE": {
        2026: (9, 11, 6, 3, 8, 5, 2, 7, 4, 2, 6, 4),
        2027: (8, 5, 5, 2, 7, 4, 2, 6, 3, 8, 5, 3),
    },
    "CONSUMER_HEALTH": {2027: (28, 25, 31, 29, 27, 25, 29, 25, 30, 28, 24, 22)},
}
_EQUITIES = {"SPY", "VIX", "BREADTH_HEALTH"}


@lru_cache(maxsize=4)
def _sessions(year):
    import exchange_calendars as xc

    closes = xc.get_calendar("XNYS", start=f"{year-1}-01-01", end=f"{year}-12-31").closes
    return tuple(closes.index.date), tuple(closes.array.to_pydatetime())


def _utc(value):
    return value.astimezone(timezone.utc) if value.tzinfo else value.replace(tzinfo=timezone.utc)


def assess_freshness(code, observed, as_of=None, limit=None):
    now = _utc(as_of or datetime.now(timezone.utc))
    if observed is None or _utc(observed) > now:
        return dict(stale=True, basis="unverified", detail="Missing or future observation time")
    day = _utc(observed).date()
    spec = INDICATOR_SPECS_BY_CODE.get(code)
    if limit is None:
        limit = spec.freshness_horizon_days if spec else None
    if limit is None:
        return dict(stale=True, basis="unverified", detail="No freshness rule configured")
    if code in _RELEASES:
        # The next observation is for month M+1 and is published in M+2.
        offset, month = divmod(day.month + 1, 12)
        year = day.year + offset
        schedule = _RELEASES[code].get(year)
        if schedule:
            release = datetime(year, month + 1, schedule[month], 8, 30, tzinfo=ET)
            # Allow the first post-release ETL (noon Eastern) an hour to finish.
            due = release.replace(hour=13, minute=0)
            stale = now >= due
            label = "Overdue since" if stale else "Next release" if now < release else "Import pending since"
            return dict(stale=stale, basis="release", next_release=release.isoformat(),
                        due_at=due.isoformat(), detail=f"{day:%b %Y} observation. {label} {release:%b %d, %Y} at 8:30 ET")
    age = (now.date() - day).days
    if code in _EQUITIES:
        days, closes = _sessions(now.year)
        count = max(0, bisect_right(closes, now) - bisect_right(days, day))
        return dict(stale=count > limit, basis="sessions",
                    detail=f"{count} completed US sessions since observation (limit {limit})")
    estimated = code in _RELEASES or code == "SENTIMENT_COMPOSITE"
    label = "Estimated limit" if estimated else "Limit"
    return dict(stale=age > limit, basis="estimated" if estimated else "days",
                detail=f"{day:%b %d, %Y} observation. {label} {limit} days ({age} elapsed)")
