from __future__ import annotations

from contextlib import nullcontext
from types import SimpleNamespace

import pandas as pd
import pytest

from app.api import energy as energy_api
from app.services import energy_index as energy


@pytest.fixture(autouse=True)
def isolated_cache(monkeypatch):
    monkeypatch.setattr(energy, "_CACHE", {})
    monkeypatch.setattr(energy, "ethanol_cash", lambda today: None)
    monkeypatch.setattr(energy, "response_refresh_lock", lambda key: nullcontext())
    monkeypatch.setattr(energy, "load_response_snapshot", lambda key: None)
    monkeypatch.setattr(energy, "store_response_snapshot", lambda *args, **kwargs: None)


def _series(values: list[float], start: str = "2025-01-01") -> pd.Series:
    dates = pd.date_range(start=start, periods=len(values), freq="D")
    return pd.Series(values, index=dates, dtype="float64")


def test_energy_stability_falls_when_large_directional_move_increases_pressure(monkeypatch) -> None:
    calm = _series([100 + 0.05 * i for i in range(220)])
    shock = _series([100 + 0.05 * i for i in range(180)] + [110 + 0.7 * i for i in range(40)])

    def futures_fetch(days: int):
        assert days == energy._QUOTE_WINDOW
        series_map = {
            "CL": shock,
            "BZ": shock * 1.01,
            "NG": shock * 0.7,
            "RB": shock * 0.02,
            "HO": shock * 0.021,
            "EH": calm * 0.015,
            "ZL": calm * 0.4,
        }
        availability = [
            {"code": code, "name": code, "group": "test", "status": "ok", "ticker": code, "points": len(series)}
            for code, series in series_map.items()
        ]
        return series_map, availability, []

    monkeypatch.setattr(energy, "fetch_energy_futures_data", futures_fetch)
    monkeypatch.setattr(energy, "fetch_alt_energy_data", lambda days: {})
    monkeypatch.setattr(energy, "fetch_fred_prices", lambda days: {})

    data = energy.calculate_energy_index(days=365)

    assert data["composite_score"] > 50
    assert data["stability_score"] < 50
    assert data["stability_score"] < data["composite_score"]
    assert data["stability_history"]
    assert data["composite_score"] == data["composite_history"][-1]["value"]
    assert data["stability_score"] == data["stability_history"][-1]["value"]
    assert "stability_history" not in energy_api.get_energy_overview(days=365)
    assert energy_api.get_energy_overview(days=365, include_stability_history=True)["stability_history"] == data["stability_history"]


def _provider_rows(ticker, base, count=140, lag=0):
    end = pd.Timestamp.now(tz="UTC").date() - pd.Timedelta(days=lag)
    dates = pd.date_range(end=end, periods=count)
    return [{"date": str(stamp.date()), "value": base * (1 + i / 10000), "ticker": ticker}
            for i, stamp in enumerate(dates)]


def test_prices_are_validated_before_any_aggregation(monkeypatch):
    monkeypatch.setattr(energy, "ethanol_cash", lambda today: {"price": 1.75})
    prices = {"CL=F": 77, "BZ=F": 77, "HO=F": 84, "NG=F": 3, "RB=F": 2, "ZL=F": 55}
    def fetch(self, ticker, **kwargs):
        if ticker == "EH=F":
            pytest.fail("Retired ethanol history must never be requested")
        rows = _provider_rows(ticker, prices[ticker])
        if ticker == "BZ=F":
            rows[-1]["value"] += 0.06
        if ticker == "ZL=F":
            rows[0]["ticker"] = "ZS=F"
        return rows

    monkeypatch.setattr(energy.YahooClient, "fetch_series", fetch)
    monkeypatch.setattr(energy, "fetch_alt_energy_data", lambda days: {})
    monkeypatch.setattr(energy, "fetch_fred_prices", lambda days: {})
    data = energy.calculate_energy_index(90)
    assert {s["code"] for s in data["symbols"]} == {"NG", "RB"}
    assert {s["code"] for g in data["groups"] for s in g["components"]} == {"NG", "RB"}
    reasons = {s["code"]: s["reason"] for s in data["availability"]["missing_symbols"]}
    assert reasons["CL"] == reasons["BZ"] == "duplicate closing history"
    assert "range" in reasons["HO"] and "delisted" in reasons["EH"] and "ticker" in reasons["ZL"]
    assert data["availability"]["ethanol_cash"]["price"] == 1.75
    assert not any("EH" in row for row in data["biofuel_comparison"])
    assert len(data["warnings"]) == 5
    assert not data["radar_history"]
    assert "HO" not in data["biofuel_comparison"][-1]
    assert data["stability_score"] == data["symbols"][0]["stability_score"]


def test_total_failure_never_supplies_a_neutral_score(monkeypatch):
    from fastapi import HTTPException
    from app.services.system_overview_inputs import _get_energy_status, _get_energy_history

    monkeypatch.setattr(energy.YahooClient, "fetch_series", lambda *a, **kw: [])
    monkeypatch.setattr(energy, "fetch_alt_energy_data", lambda days: {})
    monkeypatch.setattr(energy, "fetch_fred_prices", lambda days: {})
    assert _get_energy_status(365) is None
    assert _get_energy_history(365) == []
    with pytest.raises(HTTPException) as error:
        energy_api.get_energy_overview(90)
    assert error.value.status_code == 503
    assert "unavailable" in error.value.detail


def test_cold_requests_share_quotes_across_chart_ranges(monkeypatch):
    import time
    from concurrent.futures import ThreadPoolExecutor
    calls = []

    def fetch(days):
        calls.append(days)
        time.sleep(0.02)
        return {"CL": _series([70 + i * 0.01 for i in range(530)])}, [], []

    monkeypatch.setattr(energy, "fetch_energy_futures_data", fetch)
    monkeypatch.setattr(energy, "fetch_alt_energy_data", lambda days: {})
    monkeypatch.setattr(energy, "fetch_fred_prices", lambda days: {})
    with ThreadPoolExecutor(3) as pool:
        results = list(pool.map(energy.calculate_energy_index, (90, 180, 365)))
    assert calls == [energy._QUOTE_WINDOW]
    assert len({(r["as_of"], r["stability_score"], r["composite_score"]) for r in results}) == 1
    for history in ["stability_history", "composite_history"]:
        assert [len(r[history]) for r in results] == [90, 180, 365]
        assert results[0][history] == results[2][history][-90:]

def test_second_worker_reuses_validated_snapshot(monkeypatch):
    import json

    shared = {}

    def store(key, data, *, cached_at):
        shared[key] = SimpleNamespace(
            payload=json.loads(json.dumps(data, allow_nan=False)), cached_at=cached_at,
            is_fresh=lambda ttl: True,
        )

    monkeypatch.setattr(energy, "store_response_snapshot", store)
    monkeypatch.setattr(energy, "load_response_snapshot", shared.get)
    monkeypatch.setattr(energy, "fetch_energy_futures_data", lambda days: ({"CL": _series([70] * 180)}, [], []))
    monkeypatch.setattr(energy, "fetch_alt_energy_data", lambda days: {})
    monkeypatch.setattr(energy, "fetch_fred_prices", lambda days: {})
    first = energy.calculate_energy_index(90)
    energy._CACHE.clear()
    monkeypatch.setattr(energy, "fetch_energy_futures_data", lambda days: pytest.fail("unexpected new download"))
    second = energy.calculate_energy_index(365)
    for field in ["as_of", "symbols", "stability_score", "composite_score"]:
        assert first[field] == second[field]


@pytest.mark.parametrize("gap", [1, 4, 8])
def test_energy_calendar_gaps_replay_the_headline_at_each_session(gap):
    # The other market keeps trading while soybean oil pauses.
    oil = _series([70.0 + i / 10 for i in range(240)])
    soy = _series([34.0 + (i % 12) * 0.9 + i / 20 for i in range(240)])
    soy = soy.drop(soy.index[148:148 + gap])
    prices = {"CL": oil, "ZL": soy}
    meta = {"CL": {"group": "crude"}, "ZL": {"group": "biofuels"}}
    histories = energy._build_score_histories(prices, meta, energy.GROUP_WEIGHTS, 120)
    assert all(len(points) == 120 for points in histories)
    for pos in [147, 148, 147 + gap, 148 + gap, 166, 199, 237]:
        day = oil.index[pos]
        available = {code: s.loc[:day] for code, s in prices.items()
                     if (day - s.loc[:day].index[-1]).days <= 7}
        reference = energy._build_energy_view(90, day.to_pydatetime(), available, [], [], {}, {})
        for points, key in zip(histories, ("composite_score", "stability_score")):
            row = next(row for row in points if row["date"] == str(day.date()))
            assert row["value"] == reference[key]


def test_sparse_contract_has_no_score_before_minimum_history_and_no_future_prices():
    prices = _series([40.0 + (i % 8) for i in range(180)])
    meta = {"ZL": {"group": "biofuels"}}
    first = energy._build_score_histories({"ZL": prices.iloc[:150]}, meta, energy.GROUP_WEIGHTS, 180)
    revised = prices.copy()
    revised.iloc[150:] *= 2
    second = energy._build_score_histories({"ZL": revised}, meta, energy.GROUP_WEIGHTS, 180)
    for earlier, later in zip(first, second):
        assert earlier[0]["date"] == str(prices.index[29].date())
        assert earlier == later[:len(earlier)]
