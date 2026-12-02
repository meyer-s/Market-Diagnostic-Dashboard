from datetime import date, timedelta

import numpy as np
import pandas as pd
import pytest

from app.services import metal_score_context as service


def test_sensitivity_estimates_real_yield_and_dollar_responses_from_matched_dates():
    dates = pd.bdate_range(end="2026-12-01", periods=150)
    rng = np.random.default_rng(23)
    rates = pd.Series(rng.normal(0, 0.04, len(dates)).cumsum() + 2, index=dates)
    log_dollar = pd.Series(rng.normal(0, 0.003, len(dates)).cumsum(), index=dates)
    prices = 2000 * np.exp(-0.06 * rates - 1.4 * log_dollar)
    result = service._sensitivity(prices, rates, np.exp(log_dollar), date(2026, 12, 2))
    assert result["as_of"] == "2026-12-01"
    assert result["real_yield_beta_pct_per_100bp"] == pytest.approx(-6)
    assert result["dollar_beta_pct_per_1pct"] == pytest.approx(-1.4)
    assert result["r_squared"] == pytest.approx(1)
    assert service._sensitivity(prices, rates, np.exp(log_dollar), date(2026, 12, 20)) is None


def test_holdings_can_fall_without_estimated_redemptions():
    dates = pd.bdate_range(end="2026-12-01", periods=21)
    holdings = np.linspace(100_000, 99_000, 21)
    frame = pd.DataFrame({
        "holdings": holdings,
        "ounces_per_share": holdings / 1_000_000,
        "net_assets": 180 * 1_000_000,
        "nav_per_share": 180,
    }, index=dates)
    today = date(2026, 12, 2)
    result = service._gld_positioning(frame, today)
    assert result["holdings_change_20_pct"] == pytest.approx(-1)
    assert result["estimated_shares_change_20_pct"] == pytest.approx(0)

    frame.loc[dates[-1], "nav_per_share"] = 160
    assert service._gld_positioning(frame, today)["estimated_shares_change_20_pct"] is None
    assert service._gld_positioning(frame, today + timedelta(days=10))["status"] == "stale"


def test_compression_and_range_crossing_have_separate_meanings():
    dates = pd.bdate_range(end="2026-12-01", periods=61)
    returns = np.r_[np.tile([-0.03, 0.03], 20), np.tile([-0.003, 0.003], 10)]
    prices = pd.Series(2000 * np.exp(np.r_[0, returns].cumsum()), index=dates)
    today = date(2026, 12, 2)
    assert service._price_structure(prices, today)["volatility_state"] == "compressing"
    prices.iloc[-1] = 1.01 * prices.iloc[-21:-1].max()
    assert service._price_structure(prices, today)["range_break"] == "above"


@pytest.mark.parametrize(
    ("shares", "range_break", "state", "expected"),
    [(0.8, "above", "typical", "aligned"), (-0.8, "above", "typical", "mixed"),
     (0, "inside", "compressing", "watch"), (None, "above", None, "awaiting_evidence")],
)
def test_gold_watch_requires_concrete_confirmation(shares, range_break, state, expected):
    macro = {
        "real_yields": {"change_20": -10}, "dollar": {"change_20": -1},
        "growth": {"value": -0.1, "previous": 0.2},
    }
    gld = {"estimated_shares_change_20_pct": shares}
    price = {"range_break": range_break, "volatility_state": state}
    assert service._gold_watch(macro, gld, price) == expected


def test_unavailable_macro_sources_leave_price_context_available(monkeypatch):
    dates = pd.bdate_range(end="2026-12-01", periods=80)
    history = pd.DataFrame({"price": 2000 + np.arange(len(dates))}, index=dates)
    monkeypatch.setattr(service, "_fetch_fred", lambda *args: pd.Series(dtype=float))
    monkeypatch.setattr(service, "_fetch_gld", lambda *args: pd.DataFrame())
    monkeypatch.setattr(service, "fetch_metal_price_history", lambda *args: history)
    result = service._build_context(date(2026, 12, 2))
    assert len(result["metals"]) == 6
    assert result["gold_watch"] == "awaiting_evidence"
    assert result["metals"]["AU"]["price_structure"]["range_break"] == "above"
    assert result["metals"]["AU"]["sensitivity"] is None
