from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

from app.api import agriculture
from app.services import commodity_reports as reports, agriculture_index as ag


DAY = date(2026, 12, 29)
CSV = "Trade_Date,Instrument,Settle\n12/29/26,MWEH7,6.1550\n12/29/26,MWEH8,6.7000\n"
REPORT = """National Weekly Ethanol Report
December  18,  2026
Fuels
Ethanol
Ethanol Plant
State/Province/Region
Sale Type
Price ($ Per Gallon)
Price Change
Average
Year Ago
Freight
Delivery
Iowa
Trade
1.8300-1.8500
UNCH
1.8400
FOB - R
Current
Iowa
Trade
1.5000-1.8900
UNCH
1.7533
1.6550
FOB - T
Current
Grain By-Products"""


def test_dated_contract_roll_and_identity():
    assert reports.dated_contract("CC", DAY) == "CCH27.NYB"
    assert reports.dated_contract("MW", DAY) == "MWEH7"
    assert reports.dated_contract("CC", date(2027, 2, 1)) == "CCK27.NYB"
    assert reports.parse_settlements(CSV, DAY) == {"MWEH7": 6.155, "MWEH8": 6.7}
    for bad in (CSV.replace("12/29", "12/28"), CSV.replace("MWEH8", "MWEH7"),
                CSV.replace("6.1550", "615.50"), CSV.replace("6.1550", "NaN")):
        with pytest.raises(ValueError):
            reports.parse_settlements(bad, DAY)


def test_archive_respects_exchange_dates_and_reuses_settlements():
    calls = []

    class Session:
        def get(self, url, **kwargs):
            calls.append(url)
            self.text = (CSV if url.endswith(".csv") else " ".join(
                reports._PREFIX + f"2026-12-{n}.csv" for n in (30, 29, 28)))
            return self

        def raise_for_status(self):
            pass

    archive = reports.update_wheat(Session(), {"2026-12-28": {"MWEH7": 6.1375}}, DAY, 4)
    assert len(calls) == 2
    assert calls[-1].endswith("2026-12-29.csv")
    assert archive["2026-12-29"]["MWEH7"] == 6.155


def test_cash_is_dated_and_specific_to_truck_trades():
    assert reports.parse_ethanol(REPORT, DAY)["price"] == 1.7533
    for text in (REPORT.replace("FOB - T", "FOB - R"), REPORT.replace("1.7533", "8.72"),
                 REPORT.replace("Gallon", "Barrel"),
                 REPORT.replace("FOB - R", "FOB - T")):
        assert reports.parse_ethanol(text, DAY) is None
    for delta in (4, -13):
        assert reports.parse_ethanol(REPORT, DAY + timedelta(days=delta)) is None


def test_invalid_agricultural_histories_never_score(monkeypatch):
    today = datetime.now(timezone.utc).date()

    def fetch(self, ticker, **kwargs):
        assert ticker not in ("SYP", "RS=F")
        base = {"ZS=F": 70, "ZC=F": 70, "HE=F": 95, "CF": 48}.get(ticker, 0)
        lag = 10 if ticker == "HE=F" else -1 if ticker == "CF" else 0
        rows = [{"date": str(today - timedelta(days=i + lag)), "value": base + i,
                 "ticker": ticker} for i in range(45)]
        if ticker == "ZW=F":
            rows[0]["ticker"] = "OTHER"
        if ticker.startswith("CC") and ticker.endswith(".NYB"):
            for row in rows:
                row["value"] += 5300
        return rows

    monkeypatch.setattr(ag.YahooClient, "fetch_series", fetch)
    monkeypatch.setattr(ag, "wheat_history", lambda today: [])
    monkeypatch.setattr(ag, "contract_history", lambda code, today: [])
    resolved, _, missing = ag.fetch_agriculture_data(365)
    reasons = {r["code"]: r["reason"] for r in missing}
    assert set(resolved) == {"CC"}
    assert reasons["ZS"] == reasons["ZC"] == "Duplicate closing history"
    assert "Wrong contract" in reasons["ZW"]
    assert "old" in reasons["HE"] and "Future" in reasons["FERT_N"]
    assert "ICE" in reasons["RS"]


def test_empty_agriculture_is_unavailable_on_cold_start(monkeypatch):
    monkeypatch.setattr(ag, "_CACHE", {})
    monkeypatch.setattr(ag, "fetch_agriculture_data", lambda days: ({}, [], []))
    monkeypatch.setattr(agriculture, "page_view", lambda code, days, builder: builder(days))
    with pytest.raises(HTTPException) as error:
        agriculture.get_agriculture_overview(365)
    assert error.value.status_code == 503


def test_group_returns_ignore_price_units_and_missing_delivery_dates():
    import pandas as pd

    dates = pd.date_range("2026-12-14", periods=4)
    prices = {"A": pd.Series([1000, 1000, 1100, 1100], index=dates),
              "B": pd.Series([5, 4.5], index=dates[1:3])}
    members = {key: {"group": "grains"} for key in prices}
    for multiplier in (1, 100):
        prices["B"] = prices["B"] * multiplier
        returns = ag._group_return_series({"grains": {}}, members, prices)["grains"]
        # Start and end of B history are flat. In between, +10% and -10% offset.
        assert list(returns) == pytest.approx([0, 0, 0])
