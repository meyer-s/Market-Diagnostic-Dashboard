"""Fiscal observations for US listings. Keep filing dates, units and share bases separate."""
from datetime import date, timedelta
from functools import lru_cache
import json
import math
import os
from pathlib import Path
from threading import Lock
from time import monotonic, sleep

import requests

# Snapshot of https://www.sec.gov/files/company_tickers.json (2026-12-28).
# Check current ownership against submissions before using a CIK for a listing.
_TICKERS = json.loads(Path(__file__).with_name("sec_tickers.json").read_text())
_RELEASES = json.loads(Path(__file__).with_name("issuer_eps.json").read_text())
_FIELDS = {
    "eps": ("EarningsPerShareDiluted",),
    "revenue": ("Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax",
                "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet"),
    "income": ("NetIncomeLoss",),
    "equity": ("StockholdersEquity",),
}
_request_lock = Lock()
_last_request = 0.0


def _get(path):
    global _last_request
    with _request_lock:
        sleep(max(0, _last_request + 0.55 - monotonic()))
        _last_request = monotonic()
    response = requests.get(
        "https://data.sec.gov/" + path, timeout=(2, 5),
        headers={"User-Agent": os.environ.get(
            "SEC_USER_AGENT", "MarketDiagnosticDashboard/1.0 (Steven J Meyer LLC https://marketdiagnostictool.com)"
        )},
    )
    response.raise_for_status()
    return response.json()


def _days(start, end):
    return (date.fromisoformat(end) - date.fromisoformat(start)).days


def _periods(rows, metric):
    """Use latest accession per period. Subtraction is valid for additive flows only."""
    points = {}
    for r in sorted(rows, key=lambda x: (x["filed"], x["accn"])):
        points[(r.get("start"), r["end"])] = r
    output = {}
    for (start, end), row in points.items():
        length = _days(start, end) + 1 if start else 0
        item = dict(date=end, value=row["val"], filed=row["filed"], accession=row["accn"])
        if metric == "equity":
            output[end, False] = item
        if 350 <= length <= 378:
            output[end, True] = item
        if 75 <= length <= 105:
            output[end, False] = item
        if metric not in {"revenue", "income"} or not 160 <= length <= 378:
            continue
        previous = [v for (begin, finish), v in points.items()
                    if begin == start and 75 <= _days(finish, end) <= 105]
        if len(previous) == 1 and (end, False) not in output:
            prior = previous[0]
            output[end, False] = dict(item, value=row["val"] - prior["val"],
                                      prior_accession=prior["accn"])
    return output


def extract_facts(payload, cutoff):
    result = {}
    earliest = (date.fromisoformat(cutoff) - timedelta(days=7 * 366)).isoformat()
    gaap = payload["facts"].get("us-gaap", {})
    for metric, tags in _FIELDS.items():
        unit = "USD/shares" if metric == "eps" else "USD"
        for tag in tags:
            eligible = [r for r in gaap.get(tag, {}).get("units", {}).get(unit, [])
                        if r["form"] in {"10-Q", "10-K", "10-Q/A", "10-K/A"}
                        and earliest <= r["end"] <= r["filed"] <= cutoff and math.isfinite(r["val"])]
            for (end, annual), point in _periods(eligible, metric).items():
                key = metric + ("_annual" if annual else "")
                result.setdefault(key, {}).setdefault(end, dict(point, tag=tag))
    return {key: sorted(values.values(), key=lambda p: p["date"]) for key, values in result.items()}


@lru_cache(maxsize=96)
def _filings(symbol, cik, day, hour):
    try:
        identity = _get(f"submissions/CIK{cik:010d}.json")
        if symbol not in identity.get("tickers", []):
            return {}
        facts = _get(f"api/xbrl/companyfacts/CIK{cik:010d}.json")
        if int(facts["cik"]) != cik:
            return {}
        return extract_facts(facts, day)
    except (requests.RequestException, ValueError, KeyError, TypeError):
        return {}


def statements(symbol, now, *, domestic, last_split=None):
    symbol = symbol.replace(".", "-").upper()
    cik = _TICKERS.get(symbol)
    if not cik:
        return {}
    day = now.date().isoformat()
    data = dict(_filings(symbol, cik, day, now.hour)) if domestic else {}
    # A fiscal Q4 EPS cannot be recovered by subtracting nine-month EPS from
    # annual EPS. Supply explicitly published quarters, including USD per ADR.
    # Dated facts never override a subsequently filed or restated observation.
    for key in ("eps", "eps_annual"):
        data[key] = [r for r in data.get(key, []) if not last_split or r["filed"] >= last_split]
    for r in _RELEASES:
        if (r["cik"] != cik or symbol not in r["listings"] or r["published"] > day
                or (last_split and r["published"] < last_split)):
            continue
        if any(abs(_days(x["date"], r["end"])) <= 10 for x in data["eps"]):
            continue
        data["eps"].append(dict(date=r["end"], value=r["usd_diluted"], filed=r["published"],
                                source=r["source"], shares_per_adr=r.get("shares_per_adr")))
    data["eps"].sort(key=lambda p: p["date"])
    return data


def merge_periods(provider, reported, limit):
    """SEC fiscal dates can be days away from a vendor's calendar month end."""
    retained = [p for p in provider if not any(abs(_days(p["date"], r["date"])) <= 10 for r in reported)]
    return sorted(retained + reported, key=lambda p: p["date"])[-limit:]


def quote_date(info, key):
    value = info.get(key)
    try:
        return (date(1970, 1, 1) + timedelta(seconds=int(value))).isoformat() if value else None
    except (ValueError, TypeError, OverflowError):
        return None


def current_period(end, latest, today):
    # A quarterly release may trail the period end by up to two months.
    return bool(end and -1 <= _days(end, today) <= 155 and (
        not latest or _days(end, latest) <= 10
    ))
