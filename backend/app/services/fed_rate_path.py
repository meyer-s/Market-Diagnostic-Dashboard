"""Reference fixings and daily snapshots for the Fed Rate Path research page."""

import csv
from datetime import date, datetime, time, timedelta, timezone
from email.utils import parsedate_to_datetime
import io
import math
import os
import re
from urllib.parse import urljoin, urlparse
from xml.etree import ElementTree
from zoneinfo import ZoneInfo

import httpx
from lxml import html

from app.services.endpoint_response_cache import (
    async_response_refresh_lock,
    load_response_snapshot,
    store_response_snapshot,
)

EFFR_URL = "https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json"
FED_ORIGIN = "https://www.federalreserve.gov"
FED_MONETARY_RSS = FED_ORIGIN + "/feeds/press_monetary.xml"
REFERENCE_KEY = "fed-rate-reference:v1"
DECISION_KEY = "fed-rate-decision:v1"
MARKET_KEY = "fed-rate-market:v1"
MAX_SOURCE_BYTES = 600_000
HISTORY_DAYS = 740
CENTRAL = ZoneInfo("America/Chicago")
EASTERN = ZoneInfo("America/New_York")
SETTLEMENT_CUTOFF = time(14, 15)
STATEMENT_PATH = re.compile(r"/newsevents/pressreleases/monetary\d{8}[a-z]\.htm")
NOTE_PATH = re.compile(r"/newsevents/pressreleases/monetary\d{8}[a-z]\d+\.htm")
RATE_TOKEN = r"\d+(?:\.\d+)?(?:[- ]\d+/\d+)?"
NOTE_RANGE = re.compile(
    rf"federal funds rate in a target range of ({RATE_TOKEN})\s+(?:to|–|−)\s+({RATE_TOKEN})\s*(?:percent|%)",
    re.IGNORECASE,
)


async def get_reference():
    """Share a bounded two-year NY Fed reference series across web workers."""
    saved = load_response_snapshot(REFERENCE_KEY)
    if saved and saved.is_fresh(3600):
        return saved.payload

    async with async_response_refresh_lock(REFERENCE_KEY):
        saved = load_response_snapshot(REFERENCE_KEY)
        if saved and saved.is_fresh(3600):
            return saved.payload
        today = datetime.now(CENTRAL).date()
        try:
            async with httpx.AsyncClient(timeout=10) as client:
                response = await client.get(EFFR_URL, params={
                    "type": "rate",
                    "startDate": (today - timedelta(days=HISTORY_DAYS + 31)).isoformat(),
                    "endDate": today.isoformat(),
                })
                response.raise_for_status()
            fixes = []
            for row in response.json()["refRates"]:
                if row.get("type") != "EFFR" or row.get("targetRateTo") is None:
                    continue
                fixes.append({
                    "date": date.fromisoformat(row["effectiveDate"]).isoformat(),
                    "effr": float(row["percentRate"]),
                    "low": float(row["targetRateFrom"]),
                    "high": float(row["targetRateTo"]),
                })
            if not fixes or any(not all(math.isfinite(row[key]) for key in ("effr", "low", "high")) for row in fixes):
                raise ValueError("Invalid NY Fed fixings")
        except (httpx.HTTPError, ValueError, TypeError, KeyError):
            return saved.payload if saved else []
        fixes.sort(key=lambda row: row["date"])
        store_response_snapshot(REFERENCE_KEY, fixes)
        return fixes


def latest_statement(content: bytes, now: datetime):
    statements = []
    for item in ElementTree.fromstring(content).iterfind("channel/item"):
        if "issues fomc statement" not in item.findtext("title", "").casefold():
            continue
        link = urlparse(item.findtext("link", "").strip())
        if (link.scheme, link.netloc) != ("https", "www.federalreserve.gov") or not STATEMENT_PATH.fullmatch(link.path):
            continue
        released = parsedate_to_datetime(item.findtext("pubDate", ""))
        if released <= now:
            statements.append((released, link.geturl()))
    return max(statements, default=None)


def parse_decision_note(content: str, released: datetime, source: str):
    document = html.fromstring(content)
    text = " ".join(document.text_content().split()).replace("−", "-").replace("‑", "-")
    target = NOTE_RANGE.search(text)
    if not target:
        raise ValueError("FOMC note has no target range")

    def to_rate(value: str) -> float:
        whole, separator, fraction = value.replace("-", " ").partition(" ")
        if not separator:
            return float(whole)
        numerator, denominator = fraction.split("/")
        return float(whole) + int(numerator) / int(denominator)

    low, high = map(to_rate, target.groups())
    if not 0 <= low < high <= 25:
        raise ValueError("Invalid FOMC target range")
    effective = re.search(r"Effective (\w+ \d{1,2}, \d{4}), the Federal Open Market Committee directs", text)
    announcement = released.astimezone(EASTERN).date()
    return {
        "date": announcement.isoformat(), "released_at": released.isoformat(), "low": low, "high": high,
        "effective_date": datetime.strptime(effective[1], "%B %d, %Y").date().isoformat() if effective else None,
        "source": source,
    }


async def get_latest_decision():
    saved = load_response_snapshot(DECISION_KEY)
    if saved and saved.is_fresh(60):
        return saved.payload
    async with async_response_refresh_lock(DECISION_KEY):
        saved = load_response_snapshot(DECISION_KEY)
        if saved and saved.is_fresh(60):
            return saved.payload
        try:
            async with httpx.AsyncClient(timeout=6) as client:
                rss = await client.get(FED_MONETARY_RSS)
                rss.raise_for_status()
                latest = latest_statement(rss.content, datetime.now(timezone.utc))
                if not latest:
                    return saved.payload if saved else None
                released, statement_url = latest
                if saved and saved.payload["released_at"] == released.isoformat():
                    store_response_snapshot(DECISION_KEY, saved.payload)
                    return saved.payload
                statement = await client.get(statement_url)
                statement.raise_for_status()
                note_path = next(
                    path for path in html.fromstring(statement.text).xpath("//a/@href")
                    if NOTE_PATH.fullmatch(path)
                )
                note_url = urljoin(FED_ORIGIN, note_path)
                note = await client.get(note_url)
                note.raise_for_status()
                data = parse_decision_note(note.text, released, note_url)
        except (httpx.HTTPError, ValueError, StopIteration, ElementTree.ParseError, ZeroDivisionError):
            return saved.payload if saved else None
        store_response_snapshot(DECISION_KEY, data)
        return data


def settlement_holidays(year: int) -> set[date]:
    """Common full-day GC and ZQ settlement closures. Early closes stay eligible."""
    def weekday_in_month(month: int, weekday: int, week: int) -> date:
        first = date(year, month, 1)
        return first + timedelta(days=(weekday - first.weekday()) % 7 + (week - 1) * 7)

    def observed(day: date) -> date:
        return day + timedelta(days={5: -1, 6: 1}.get(day.weekday(), 0))

    memorial = date(year, 5, 31)
    return {
        observed(date(year, 1, 1)), observed(date(year + 1, 1, 1)),
        weekday_in_month(1, 0, 3), weekday_in_month(2, 0, 3),
        memorial - timedelta(days=memorial.weekday()),
        observed(date(year, 6, 19)), observed(date(year, 7, 4)),
        weekday_in_month(9, 0, 1), weekday_in_month(11, 3, 4), observed(date(year, 12, 25)),
    }


def is_settlement_session(day: date) -> bool:
    return day.weekday() < 5 and day not in settlement_holidays(day.year)


def market_clock(now: datetime | None = None):
    central_now = (now or datetime.now(timezone.utc)).astimezone(CENTRAL)
    through = central_now.date()
    if central_now.time() < SETTLEMENT_CUTOFF:
        through -= timedelta(days=1)
    while not is_settlement_session(through):
        through -= timedelta(days=1)
    closed = {
        day.isoformat()
        for year in range(min(through.year - 2, 2024), through.year + 2)
        for day in settlement_holidays(year)
    }
    return {
        "trade_date": central_now.date().isoformat(),
        "settled_through": through.isoformat(),
        "closed_sessions": sorted(closed),
    }


def read_market_csv(content: str, latest_session: date) -> list[dict]:
    reader = csv.DictReader(io.StringIO(content, newline=""))
    if reader.fieldnames != ["date", "instrument", "close"]:
        raise ValueError("Expected the CSV columns date,instrument,close")
    rows = []
    keys = set()
    oldest = latest_session - timedelta(days=HISTORY_DAYS)
    for number, row in enumerate(reader, start=2):
        session = date.fromisoformat(row["date"])
        instrument = row["instrument"]
        close = float(row["close"])
        key = (session, instrument)
        contract = re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", instrument)
        if (None in row or not math.isfinite(close) or close <= 0 or key in keys
                or (instrument != "GC" and (
                    not contract or instrument < session.isoformat()[:7] or close > 100
                ))):
            raise ValueError(f"Invalid market observation at row {number}")
        keys.add(key)
        if oldest <= session <= latest_session and is_settlement_session(session):
            rows.append({"date": session.isoformat(), "instrument": instrument, "close": close})
    return rows


async def refresh_market_prices():
    """Ingest a settlement CSV from a provider authorized for public display."""
    url = os.environ.get("FED_RATE_PATH_MARKET_CSV_URL", "").strip()
    if not url:
        return 0
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise ValueError("Fed Rate Path feed requires an HTTPS CSV URL")
    data = bytearray()
    async with httpx.AsyncClient(timeout=15) as client:
        async with client.stream("GET", url) as response:
            response.raise_for_status()
            async for chunk in response.aiter_bytes():
                data.extend(chunk)
                if len(data) > MAX_SOURCE_BYTES:
                    raise ValueError("Fed Rate Path CSV exceeds its size limit")
    latest = date.fromisoformat(market_clock()["settled_through"])
    rows = read_market_csv(data.decode("utf-8-sig"), latest)
    if not rows:
        raise ValueError("Fed Rate Path CSV has no completed observations")
    oldest = (latest - timedelta(days=HISTORY_DAYS)).isoformat()
    saved = load_response_snapshot(MARKET_KEY)
    merged = {
        (row["date"], row["instrument"]): row for row in (saved.payload if saved else [])
        if row["date"] >= oldest
    }
    merged.update({(row["date"], row["instrument"]): row for row in rows})
    ordered = [merged[key] for key in sorted(merged)]
    store_response_snapshot(MARKET_KEY, ordered)
    return len(rows)


def get_market_prices(clock):
    if not os.environ.get("FED_RATE_PATH_MARKET_CSV_URL", "").strip():
        return {"configured": False, "rows": []}
    saved = load_response_snapshot(MARKET_KEY)
    closed = set(clock["closed_sessions"])
    rows = [
        row for row in (saved.payload if saved else [])
        if row["date"] <= clock["settled_through"] and row["date"] not in closed
        and date.fromisoformat(row["date"]).weekday() < 5
    ]
    return {"configured": True, "rows": rows}
