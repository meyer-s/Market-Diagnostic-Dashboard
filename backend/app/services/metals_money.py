"""Monthly four-economy broad-money proxy. No mixing vintages or index levels."""
import calendar
import csv
from datetime import date, datetime, timedelta
from io import StringIO
import math

import requests

from app.models.endpoint_response_snapshot import EndpointResponseSnapshot
from app.services.endpoint_response_cache import store_response_snapshot

KEY = "metals-money:matched:v2"
OECD = ("https://sdmx.oecd.org/public/rest/v1/data/OECD.SDD.STES,DSD_STES@DF_MONAGG,4.0/"
        "EA20+JPN+GBR.M.MABM.XDC._Z.Y._Z._Z.N")
AREAS = {"EA20": "eurozone_m2", "GBR": "uk_m2", "JPN": "japan_m2"}
SOURCE = "US weekly M2 (FRED) and monthly M3 (OECD EA20, Japan, UK). Fixed approximate FX."
MAX_AGE = 62


def parse_months(text, weekly, today):
    # OECD monetary aggregates, monthly seasonally adjusted national currency.
    # Values are reported in millions. An index series is not interchangeable.
    months = {}
    for row in csv.DictReader(StringIO(text.lstrip("\ufeff"))):
        if (row["REF_AREA"] not in AREAS or row["MEASURE"] != "MABM" or row["UNIT_MEASURE"] != "XDC"
                or row["FREQ"] != "M" or row["ADJUSTMENT"] != "Y" or row["UNIT_MULT"] != "6"
                or row["METHODOLOGY"] != "N" or row["OBS_STATUS"] not in {"A", "P"}):
            continue
        month = row["TIME_PERIOD"]
        name = AREAS[row["REF_AREA"]]
        value = float(row["OBS_VALUE"]) * 1_000_000
        if name in months.setdefault(month, {}) or not math.isfinite(value) or value <= 0:
            raise ValueError("Ambiguous national-currency amount")
        months[month][name] = value

    from app.services.ingestion.aas_data_ingestion import MacroDataIngestion
    verified = {}
    for month, levels in months.items():
        if len(levels) != len(AREAS):
            continue
        start = date.fromisoformat(month + "-01")
        end = start.replace(day=calendar.monthrange(start.year, start.month)[1])
        if end > today:
            continue
        us = max((d for d in weekly if 0 <= (end - d).days < 7), default=None)
        if us is None:
            continue
        raw = {**levels, "us_m2": weekly[us]}
        components = {k: MacroDataIngestion._convert_m2_to_usd_trillions(k, v) for k, v in raw.items()}
        if any(v is None or not 1 < v < 80 for v in components.values()):
            continue
        verified[month] = dict(as_of=end.isoformat(), us_week=us.isoformat(),
                               value=sum(components.values()), components=components)
    if not verified:
        return None
    latest = max(verified)
    current = verified[latest]
    previous = verified.get(str(int(latest[:4]) - 1) + latest[4:])
    if not previous or (today - date.fromisoformat(current["as_of"])).days > MAX_AGE:
        return None
    yoy = (current["value"] / previous["value"] - 1) * 100
    if abs(yoy) > 30:
        return None
    return dict(current=current, previous=previous, yoy=yoy, source=SOURCE)


def refresh_money():
    from app.core.config import settings
    from app.services.ingestion.aas_data_ingestion import MacroDataIngestion
    today = datetime.utcnow().date()
    start = today - timedelta(days=475)
    response = requests.get(OECD, params={"format": "csvfile", "startPeriod": start.strftime("%Y-%m")}, timeout=15)
    response.raise_for_status()
    weekly = MacroDataIngestion(None, settings.FRED_API_KEY)._fetch_fred_series_historical("WM2NS", start, today)
    result = parse_months(response.text, weekly, today)
    if result:
        store_response_snapshot(KEY, result)
    return result


def money_panel(db):
    # Read one version for the whole API request, including the classifier.
    row = db.get(EndpointResponseSnapshot, KEY)
    if not row:
        return None
    data = row.payload
    age = (datetime.utcnow().date() - date.fromisoformat(data["current"]["as_of"])).days
    if 0 <= age <= MAX_AGE:
        return {**data, "loaded_at": row.cached_at.isoformat(), "age_days": age, "status": "fresh",
                "cadence": "monthly, last common month", "max_age_days": MAX_AGE,
                "source_url": OECD + "?format=csvfile", "as_of": data["current"]["as_of"]}
    return None
