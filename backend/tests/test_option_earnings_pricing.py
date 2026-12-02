from datetime import date, datetime
from unittest.mock import Mock

import pandas as pd
import pytest

from app.services import option_earnings_pricing as earnings
from app.services.market_data.provider import OptionChainFrame, UnderlyingQuote


EVENT_DAY = date(2026, 12, 9)
AS_OF = datetime(2026, 12, 2, 12, tzinfo=earnings.EASTERN)


def _event(timing="after_close", status="listed"):
    return {"date": EVENT_DAY.isoformat(), "timing": timing, "status": status}


@pytest.mark.parametrize(
    ("timing", "expiry", "status"),
    [
        ("after_close", EVENT_DAY, "expires_before"),
        ("unknown", EVENT_DAY, "timing_unknown"),
        ("before_open", EVENT_DAY, "covers_event"),
        ("after_close", date(2026, 12, 11), "covers_event"),
    ],
)
def test_position_coverage_does_not_request_market_data(monkeypatch, timing, expiry, status):
    monkeypatch.setattr(earnings, "_upcoming", lambda *_: _event(timing))
    provider = Mock()
    result = earnings.build_position_earnings_pricing("ABC", expiry, provider, as_of=AS_OF)
    assert result["status"] == status
    assert provider.mock_calls == []


def test_estimated_earnings_do_not_get_priced(monkeypatch):
    monkeypatch.setattr(earnings, "_upcoming", lambda *_: _event("unknown", "estimated"))
    provider = Mock()
    result = earnings.build_position_earnings_pricing(
        "ABC", date(2026, 12, 11), provider, as_of=AS_OF, include_pricing=True,
    )
    assert result["pricing"] is None
    assert provider.mock_calls == []


def _chain(expiry, call_bid=2.9, call_ask=3.1, root="ABC"):
    return OptionChainFrame(
        symbol="ABC", expiry=expiry, source="ibkr", quote_source="delayed",
        calls=pd.DataFrame([{"strike": 100, "contractSymbol": root + "261211C00100000", "bid": call_bid, "ask": call_ask, "lastPrice": 3}]),
        puts=pd.DataFrame([{"strike": 100, "contractSymbol": "ABC261211P00100000", "bid": 2.9, "ask": 3.1}]),
    )


def test_prices_the_first_covering_expiry_using_a_paired_straddle(monkeypatch):
    monkeypatch.setattr(earnings, "_upcoming", lambda *_: _event())
    monkeypatch.setattr(earnings, "_history", lambda *_: None)
    provider = Mock()
    provider.option_expirations.return_value = ["2026-12-18", "2026-12-09", "2026-12-11"]
    provider.option_strikes.return_value = [140, 100]
    provider.quote.return_value = UnderlyingQuote(symbol="ABC", last=100)
    provider.option_chain.return_value = _chain("2026-12-11")
    result = earnings.build_position_earnings_pricing(
        "ABC", date(2026, 12, 18), provider, as_of=AS_OF, include_pricing=True,
    )
    provider.option_chain.assert_called_once_with("ABC", "2026-12-11", right="ALL", strikes=[100])
    assert result["position_days_after_earnings"] == 9
    assert result["pricing"]["move_pct"] == pytest.approx(6)
    assert result["pricing"]["bid_pct"] == pytest.approx(5.8)
    assert result["pricing"]["ask_pct"] == pytest.approx(6.2)


@pytest.mark.parametrize(("bid", "ask", "root"), [(0, 3, "ABC"), (4, 3, "ABC"), (2, 4, "ABC"), (2.9, 3.1, "ABC1")])
def test_last_trade_and_adjusted_series_are_not_straddle_inputs(bid, ask, root):
    expiry = date(2026, 12, 11)
    assert earnings._straddle(_chain(expiry.isoformat(), bid, ask, root), "ABC", expiry, 100, AS_OF) is None


def test_historical_move_uses_the_event_session():
    day = date(2026, 11, 27)
    closes = {date(2026, 11, 25): 100, day: 104, date(2026, 11, 30): 98}
    assert earnings._realized_move(closes, sorted(closes), day, "before_open") == pytest.approx(4)
    assert earnings._realized_move(closes, sorted(closes), day, "after_close") == pytest.approx((98 / 104 - 1) * 100)
    assert earnings._realized_move(closes, sorted(closes), day, "unknown") is None



def test_history_falls_back_to_one_consistent_two_session_window(monkeypatch):
    reports = [
        (date(2026, 10, 12), "Sep 2026"),
        (date(2026, 7, 13), "Jun 2026"),
        (date(2026, 4, 13), "Mar 2026"),
    ]
    monkeypatch.setattr(earnings, "_historical_reports", lambda *_: reports)
    monkeypatch.setattr(earnings, "_historical_timing", lambda *_: {reports[0][0]: "before_open"})
    monkeypatch.setattr(earnings, "_listing", lambda *_: None)
    provider = Mock()
    provider.daily_bars.return_value = pd.DataFrame(
        {"Close": [100, 101, 105, 100, 102, 106, 100, 103, 109]},
        index=pd.to_datetime([
            "2026-04-10", "2026-04-13", "2026-04-14",
            "2026-07-10", "2026-07-13", "2026-07-14",
            "2026-10-09", "2026-10-12", "2026-10-13",
        ]),
    )
    result = earnings._history("ABC", provider, AS_OF.date(), 0)
    assert result["basis"] == "two_session_window"
    assert result["median_absolute_move_pct"] == pytest.approx(6)
    assert [item["move_pct"] for item in result["moves"]] == pytest.approx([9, 6, 5])
