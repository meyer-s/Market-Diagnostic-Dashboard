"""Dated futures bars and the separate Manitoba weekly canola reference."""
import io
import logging
import re
from datetime import date, datetime, timezone
from math import isfinite
from zoneinfo import ZoneInfo

import pandas as pd
import requests
from pypdf import PdfReader

from app.services.ingestion.yahoo_client import symbol_history

log = logging.getLogger(__name__)
_MB = "https://www.gov.mb.ca"
_CROPS = "/agriculture/markets-and-statistics/crop-statistics/"
_INDEX = _MB + _CROPS + "grains-oilseeds-market-prices-current-year.html"
_CT = ZoneInfo("America/Chicago")
_MONTHS = "FGHJKMNQUVXZ"
_CONTRACTS = {
    "SYP": ("CME", "Southern Yellow Pine (Fastmark", 50, 3000),
    "CU": ("NYM", "Chicago Ethanol (Platts)", 0.10, 15),
}


def delivery(code: str, today: date) -> str:
    """Choose a single delivery. Switch pine before the midmonth expiry."""
    if code not in _CONTRACTS:
        raise ValueError("Unsupported contract")
    for offset in range(3):
        year, zero = divmod(today.month - 1 + offset, 12)
        if code == "SYP" and (zero % 2 or (not offset and today.day > 10)):
            continue
        if code == "CU" and not offset:  # next full monthly delivery
            continue
        return f"{code}{_MONTHS[zero]}{(today.year + year) % 100:02}.{_CONTRACTS[code][0]}"
    raise ValueError("Missing delivery")


def daily_bars(frame, code, ticker, now):
    """One last observed price per exchange date. Never infer an official settlement."""
    if frame.empty:
        return []
    if (not isinstance(frame.index, pd.DatetimeIndex) or frame.index.tz is None
            or frame.index.has_duplicates or not frame.index.is_monotonic_increasing
            or frame.index[-1] > now):
        raise ValueError("Ambiguous bar times")
    _, _, floor, ceiling = _CONTRACTS[code]
    result = {}
    for stamp, row in frame.iterrows():
        local = stamp.tz_convert(_CT)
        if local.weekday() >= 5 or not 8 <= local.hour <= 15:
            # Do not assign an overnight print to the wrong trade date.
            if code == "CU":
                continue
            raise ValueError("Unexpected lumber trading hour")
        low, high, price, opening, volume = (float(row[k]) for k in ("Low", "High", "Close", "Open", "Volume"))
        if (not floor <= low <= price <= high <= ceiling or not low <= opening <= high
                or not isfinite(volume) or volume < 0):
            raise ValueError("Invalid futures bar")
        day = local.date().isoformat()
        result[day] = dict(date=day, value=price, ticker=ticker,
                           bar_start=stamp.tz_convert("UTC").isoformat().replace("+00:00", "Z"),
                           bar_volume=volume)
    return list(result.values())


def contract_history(code, today):
    ticker = delivery(code, today)
    try:
        frame = symbol_history(ticker, auto_adjust=False, interval="1h", period="1y", timeout=7,
                               contract_identity=_CONTRACTS[code][:2])
        return daily_bars(frame, code, ticker, datetime.now(timezone.utc))
    except Exception as exc:
        log.warning("Dated bars unavailable for %s (%s)", ticker, type(exc).__name__)
        return []


def parse_canola(cover, table, day):
    """Read only the ICE Par Region row in CAD per tonne, never a cash or port price."""
    if datetime.strptime(cover.strip().splitlines()[0], "%B %d, %Y").date() != day:
        raise ValueError("Manitoba date mismatch")
    lines = [" ".join(line.split()) for line in table.splitlines() if line.strip()]
    if (lines[:2] != ["CLOSING FUTURES PRICES Current Wk Current Wk Weekly Change Year Ago",
                      "ICE (C$/bushel) (C$/tonne) (C$/tonne) (C$/tonne)"]):
        raise ValueError("Unknown Manitoba price columns")
    end = next(i for i, line in enumerate(lines) if line.startswith("US CLOSING FUTURES PRICES"))
    prefix = "Canola 1 Canada NCC Par Region "
    matches = [line[len(prefix):] for line in lines[2:end] if line.startswith(prefix)]
    if len(matches) != 1:
        raise ValueError("Missing or duplicate canola quote")
    bushel, tonne, _, _ = matches[0].split()
    value = float(tonne.replace(",", ""))
    # The two reported units should agree within rounding (50 lb per bushel).
    if not 50 < value < 5000 or not abs(float(bushel) * 44.09245 - value) < 0.5:
        raise ValueError("Inconsistent canola units")
    return value


def _manitoba(today):
    index = requests.get(_INDEX, timeout=(3, 6))
    index.raise_for_status()
    pattern = re.escape(_CROPS) + r"pubs/grains-(\d{4}-\d{2}-\d{2})\.pdf"
    dates = [date.fromisoformat(s) for s in re.findall(pattern, index.text)]
    day = max(d for d in dates if 0 <= (today - d).days <= 14)
    url = f"{_MB}{_CROPS}pubs/grains-{day}.pdf"
    report = requests.get(url, timeout=(3, 6))
    report.raise_for_status()
    if len(report.content) > 2_000_000 or not report.content.startswith(b"%PDF-"):
        raise ValueError("Unexpected report format")
    pdf = PdfReader(io.BytesIO(report.content))
    price = parse_canola(pdf.pages[0].extract_text(), pdf.pages[1].extract_text(), day)
    return dict(date=day.isoformat(), price=price, url=url)


def usable_reference(code, item, today):
    try:
        if not item or not 0 <= (today - date.fromisoformat(item["date"])).days <= 14:
            return None
        if code == "ENERGY_STABILITY" and item["ticker"] != delivery("CU", today):
            return None
        if not 0 < item["price"] < float("inf"):
            return None
        return item
    except (ValueError, KeyError, TypeError):
        return None


def price_reference(code, today):
    """Supplemental readings are never eligible for scores or coverage counts."""
    try:
        if code == "AGRICULTURE_STABILITY":
            return _manitoba(today)
        if code == "ENERGY_STABILITY":
            rows = contract_history("CU", today)
            if rows and 0 <= (today - date.fromisoformat(rows[-1]["date"])).days <= 14:
                last = rows[-1]
                return dict(date=last["date"], price=round(last["value"], 5), ticker=last["ticker"],
                            bar_start=last["bar_start"], points=len(rows))
    except Exception as exc:
        log.warning("Supplemental price unavailable for %s (%s)", code, type(exc).__name__)
    return None
