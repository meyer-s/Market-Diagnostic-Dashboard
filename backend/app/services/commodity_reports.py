"""Dated futures and separate USDA cash context for thin commodity feeds."""
from __future__ import annotations

import csv
import io
import re
from datetime import date, datetime

import requests
from pypdf import PdfReader

from app.services.endpoint_response_cache import (
    load_response_snapshot, response_refresh_lock, store_response_snapshot,
)

_MIAX = "https://www.miaxglobal.com"
_REPORTS = "/markets/futures/miax-futures/daily-reports"
_PREFIX = "/sites/default/files/mgex/daily-settlement/Public_Daily_Settlement_File_"
_KEY = "settlements:miax-mwe-v1"
_USDA = "https://www.ams.usda.gov/mnreports/ams_3616.pdf"


def dated_contract(code: str, today: date) -> str:
    """Roll before the notice month. Never splice different deliveries together."""
    for year in (today.year, today.year + 1):
        for month, letter in [(3, "H"), (5, "K"), (7, "N"), (9, "U"), (12, "Z")]:
            if 12 * (year - today.year) + month - today.month >= 2:
                return f"MWE{letter}{year % 10}" if code == "MW" else f"CC{letter}{year % 100:02}.NYB"
    raise ValueError("No delivery month")


def parse_settlements(text: str, session: date) -> dict[str, float]:
    """Accept exactly one matching USD/bushel settlement per outright."""
    prices = {}
    for row in csv.DictReader(io.StringIO(text.lstrip("\ufeff"))):
        symbol = row["Instrument"]
        if not re.fullmatch(r"MWE[HKNUZ]\d", symbol):
            continue
        price = float(row["Settle"])
        if (datetime.strptime(row["Trade_Date"], "%m/%d/%y").date() != session
                or symbol in prices or not 1 <= price <= 50):
            raise ValueError("Invalid wheat settlement")
        prices[symbol] = price
    if not prices:
        raise ValueError("Wheat settlements unavailable")
    return prices


def update_wheat(session, archive, today, limit):
    """Read only exchange-listed dates. Bound daily HTTP work, including cold starts."""
    index = session.get(_MIAX + _REPORTS, timeout=(3, 5))
    index.raise_for_status()
    dates = re.findall(re.escape(_PREFIX) + r"(\d{4}-\d{2}-\d{2})\.csv", index.text)
    eligible = sorted({day for day in dates if day <= today.isoformat()}, reverse=True)[:180]
    missing = [day for day in eligible if day not in archive]
    for day in missing[:limit]:
        try:
            report = session.get(_MIAX + _PREFIX + day + ".csv", timeout=(3, 5))
            report.raise_for_status()
            archive[day] = parse_settlements(report.text, date.fromisoformat(day))
        except (ValueError, KeyError, TypeError, csv.Error, requests.RequestException):
            continue
    return {day: archive[day] for day in sorted(archive)[-180:]}


def wheat_history(today: date, *, bootstrap=False):
    """Share the rolling exchange archive between scheduler and API workers."""
    with response_refresh_lock(_KEY):
        cached = load_response_snapshot(_KEY)
        archive = cached.payload if cached else {}
        if bootstrap or not cached or not cached.is_fresh(3600):
            try:
                with requests.Session() as session:
                    archive = update_wheat(session, archive, today, 180 if bootstrap else 4)
                if archive:
                    store_response_snapshot(_KEY, archive)
            except (ValueError, requests.RequestException):
                pass
    ticker = dated_contract("MW", today)
    return [{"date": day, "value": quotes[ticker], "ticker": ticker}
            for day, quotes in sorted(archive.items()) if ticker in quotes]


def parse_ethanol(text: str, today: date):
    """USDA AMS 3616, Iowa FOB truck trade average. Never a futures input."""
    lines = [" ".join(line.split()) for line in text.splitlines() if line.strip()]
    if not lines or lines[0] != "National Weekly Ethanol Report":
        return None
    try:
        report_day = datetime.strptime(lines[1], "%B %d, %Y").date()
        start = lines.index("Fuels")
        end = lines.index("Grain By-Products", start)
        if (not 0 <= (today - report_day).days <= 14
                or lines[start+1:start+11] != ["Ethanol", "Ethanol Plant", "State/Province/Region",
                    "Sale Type", "Price ($ Per Gallon)", "Price Change", "Average", "Year Ago",
                    "Freight", "Delivery"]):
            return None
        matches = []
        for i in range(start + 11, end):
            if lines[i:i+2] != ["Iowa", "Trade"]:
                continue
            stop = lines.index("Current", i, end)
            if stop - i not in (6, 7) or lines[stop - 1] != "FOB - T":
                continue
            bounds = [float(value) for value in lines[i + 2].split("-")]
            price = float(lines[i + 4])
            if (len(bounds) in (1, 2) and 0.10 <= bounds[0] <= price <= bounds[-1] <= 15):
                matches.append(price)
        if len(matches) == 1:
            return {"price": matches[0], "report_date": report_day.isoformat(), "url": _USDA}
    except (IndexError, ValueError):
        pass
    return None


def ethanol_cash(today):
    try:
        response = requests.get(_USDA, timeout=(3, 6))
        response.raise_for_status()
        if response.content.startswith(b"%PDF") and len(response.content) < 2_000_000:
            return parse_ethanol(PdfReader(io.BytesIO(response.content)).pages[0].extract_text(), today)
    except Exception:
        # An unreadable third-party PDF cannot block the futures publication.
        return None
    return None
