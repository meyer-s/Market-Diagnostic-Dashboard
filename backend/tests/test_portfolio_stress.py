from datetime import datetime, timedelta, timezone
import json

import numpy as np
import pandas as pd
import pytest

from app.services import portfolio_stress as model

NOW = datetime(2026, 11, 24, 22, tzinfo=timezone.utc)


def row(key, value, days=1, status=None):
    result = model.observation(key, key, value, (NOW.date()-timedelta(days=days)).isoformat(), "fixture", "https://fred.stlouisfed.org/series/TEST", NOW, 75)
    if status:
        result["status"] = status
    return result


def test_year_over_year_requires_the_same_month_not_the_thirteenth_row():
    rows = [{"date": "2025-10-01", "value": 100}, {"date": "2026-10-01", "value": 103}, {"date": "2026-09-01", "value": 102}]
    value, period = model.monthly_yoy(rows)
    assert value == pytest.approx(3)
    assert period == "2026-10-01"
    assert model.monthly_yoy(rows[1:])[0] is None


def test_missing_year_ago_month_uses_the_latest_comparable_print_with_its_actual_date():
    rows = [{"date": "2025-09-01", "value": 100}, {"date": "2026-09-01", "value": 103}, {"date": "2026-10-01", "value": 104}]
    value, period = model.monthly_yoy(rows)
    assert value == pytest.approx(3)
    assert period == "2026-09-01"


@pytest.mark.parametrize("value,period", [(float("nan"), "2026-11-01"), (3, None), (3, "2027-01-01"), (3, "not a date")])
def test_missing_nonfinite_or_future_observations_never_become_current(value, period):
    result = model.observation("test", "test", value, period, "fixture", "", NOW, 75)
    assert result["status"] == "unavailable"
    assert result["value"] is None


def test_stale_and_retrieval_dates_remain_distinct():
    result = row("test", 3, days=90)
    assert result["status"] == "stale"
    assert result["as_of"] != result["retrieved_at"][:10]
    assert result["age_days"] == 90


def test_only_current_inputs_enter_the_model_and_forecast_precedence_is_explicit():
    inputs = model.build_inputs([row("MICH", 4), row("EXPINF10YR", 2.3), row("T5YIE", 2.5), row("BND_distribution", 4.8), row("GOVT_distribution", 3.8), row("IEF_distribution", 5, status="stale"), row("VOO_distribution", None)])
    assert inputs["inflation_near"]["source_id"] == "MICH"
    assert inputs["inflation_long"]["value"] == pytest.approx(.023)
    assert inputs["asset_yields"]["BND"]["value"] == pytest.approx(.048)
    assert inputs["asset_yields"]["GOVT"]["value"] == pytest.approx(.038)
    assert "IEF" not in inputs["asset_yields"]
    assert "VOO" not in inputs["asset_yields"]


def test_fallbacks_identify_market_breakeven_and_actual_cpi_as_proxies():
    inputs = model.build_inputs([row("T5YIE", 2.8), row("BLS_CPI", 3.2), row("EXPINF10YR", None)])
    assert inputs["inflation_near"]["source_id"] == "BLS_CPI"
    assert inputs["inflation_long"]["source_id"] == "T5YIE"


def test_distribution_yield_requires_a_full_year_and_excludes_future_distributions():
    dates = pd.date_range("2024-11-01", "2026-11-25", freq="D", tz="America/New_York")
    frame = pd.DataFrame({"Close": 100., "Dividends": 0.}, index=dates)
    frame.loc[pd.Timestamp("2026-11-01", tz="America/New_York"), "Dividends"] = 4.
    frame.loc[pd.Timestamp("2026-11-25", tz="America/New_York"), "Dividends"] = 100.
    value, period = model.distribution_from_history(frame, NOW)
    assert value == pytest.approx(4)
    assert period == "2026-11-24"
    assert model.distribution_from_history(frame.tail(50), NOW)[0] is None
    frame.loc[frame.index[-5], "Close"] = np.inf
    # The latest valid close must itself be finite; no invented fallback close.
    frame.loc[pd.Timestamp("2026-11-24", tz="America/New_York"), "Close"] = np.inf
    assert model.distribution_from_history(frame, NOW)[0] is None


def test_partial_provider_outage_returns_safe_dated_coverage(monkeypatch):
    from contextlib import contextmanager
    @contextmanager
    def lock(*args, **kwargs):
        yield True
    monkeypatch.setattr(model, "load_response_snapshot", lambda _: None)
    monkeypatch.setattr(model, "response_refresh_lock", lock)
    monkeypatch.setattr(model, "store_response_snapshot", lambda *args: None)
    monkeypatch.setattr(model, "_fred", lambda key, now: row(key, 2))
    monkeypatch.setattr(model, "_bls", lambda now: row("BLS_CPI", 3))
    monkeypatch.setattr(model, "_price", lambda ticker, now: row(f"{ticker}_price", 100))
    def broken(ticker, now):
        raise RuntimeError("https://example.test/?api_key=SECRET")
    monkeypatch.setattr(model, "_fund", broken)
    result = model.get_portfolio_assumptions()
    assert result["status"] == "partial"
    assert len(result["observations"]) == 23
    assert result["inputs"]["asset_yields"] == {}
    assert "SECRET" not in json.dumps(result)
    assert all(row["status"] == "unavailable" for row in result["observations"] if row["id"].endswith("distribution"))


def test_custom_ticker_lookup_uses_symbol_metadata_and_observed_income(monkeypatch):
    symbol = "TEST"
    dates = pd.date_range("2024-11-01", "2026-11-24", freq="D")
    frame = pd.DataFrame({"Close": 100., "Dividends": 0.}, index=dates)
    frame.loc[dates[-12], "Dividends"] = 3.5
    class FixedClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return NOW.astimezone(tz)

    monkeypatch.setattr(model, "datetime", FixedClock)
    meta = {"symbol": symbol, "instrumentType": "ETF", "currency": "USD"}

    class Fund:
        def history(self, **kwargs):
            return frame

        def get_history_metadata(self):
            return meta

    monkeypatch.setattr(model.yf, "Ticker", lambda _: Fund())
    lookup = model.lookup_ticker.__wrapped__
    result = lookup(symbol, 0)
    assert result["available"] and result["income"]["value"] == pytest.approx(3.5)
    for key, value in (("currency", "EUR"), ("instrumentType", "FUTURE"), ("symbol", "MISMATCH")):
        with monkeypatch.context() as patch:
            patch.setitem(meta, key, value)
            assert not lookup(symbol, 0)["available"]
