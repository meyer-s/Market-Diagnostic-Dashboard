"""Reference fixings and daily snapshots for the Fed Rate Path research page."""

import csv
from datetime import date, datetime, timedelta
import io
import math
import os
import re
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

import httpx

from app.services.endpoint_response_cache import (
    async_response_refresh_lock,
    load_response_snapshot,
    store_response_snapshot,
)

EFFR_URL = "https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json"
REFERENCE_KEY = "fed-rate-reference:v1"
MARKET_KEY = "fed-rate-market:v1"
MAX_SOURCE_BYTES = 600_000
HISTORY_DAYS = 740
CENTRAL = ZoneInfo("America/Chicago")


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
        if oldest <= session <= latest_session:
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
    now = datetime.now(CENTRAL)
    latest = now.date() - timedelta(days=now.hour < 17)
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


def get_market_prices():
    if not os.environ.get("FED_RATE_PATH_MARKET_CSV_URL", "").strip():
        return {"configured": False, "rows": []}
    saved = load_response_snapshot(MARKET_KEY)
    return {"configured": True, "rows": saved.payload if saved else []}
