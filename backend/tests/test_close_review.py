from datetime import date, datetime
from types import SimpleNamespace

import pandas as pd
import pytest

from app.services import close_review as review


class Clock(datetime):
    @classmethod
    def now(cls, tz=None):
        return cls(2026, 12, 28, 8, tzinfo=tz)


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    monkeypatch.setattr(review, "datetime", Clock)


def test_cboe_dates_duplicates_and_missing_prices():
    header = "DATE,OPEN,HIGH,LOW,CLOSE\n"
    row = "12/24/2026,12,15,11,13\n"
    days = (date(2026, 12, 1), date(2026, 12, 28))
    assert review._vix(header + row + row.replace("24", "28"), *days) == {"2026-12-24": [13]}
    for text in ("html", header + row * 2, header + row.replace("13", "NaN"),
                 header + row.replace("13", "16")):
        with pytest.raises(ValueError):
            review._vix(text, *days)


def test_check_tracks_stored_value_and_carry_forward_without_rewriting_it():
    payload = {"VIX": {"days": {"2026-12-24": [13.0]}},
               "BREADTH_HEALTH": {"days": {"2026-12-24": [0.31, 0.32]}}}
    db = SimpleNamespace(get=lambda *args: SimpleNamespace(payload=payload))
    check = review.CloseReview(db)
    obs = SimpleNamespace(timestamp=Clock(2026, 12, 24), raw_value=13.006, score=77)
    instruments = [SimpleNamespace(id=1, code="VIX")]
    assert check.concerns(instruments, {1: obs}) == {"VIX": "differs"}
    assert (obs.raw_value, obs.score) == (13.006, 77)
    obs.raw_value = 13.005
    assert check.concerns(instruments, {1: obs}) == {}
    assert check.status("SPY", obs) == "unchecked"
    assert check.status("OTHER", obs) is None
    for ratio in [0.31, 0.320001]:
        obs.raw_value = ratio
        assert check.status("BREADTH_HEALTH", obs) == "matched"
    obs.timestamp = Clock(2026, 3, 19)
    assert check.status("BREADTH_HEALTH", obs) == "unchecked"
    obs.timestamp = Clock(2026, 12, 28)
    assert check.status("SPY", obs) == "pending"
    obs.timestamp = Clock(2026, 12, 29)
    assert check.status("VIX", obs) == "unchecked"


def test_scheduled_refresh_holiday_outage_and_retry(monkeypatch):
    saved = SimpleNamespace(payload={"VIX": {"days": {"2026-12-23": [12]}}})
    monkeypatch.setattr(review, "load_response_snapshot", lambda key: saved)
    monkeypatch.setattr(review, "store_response_snapshot", lambda key, value: setattr(saved, "payload", value))
    requests = []

    def cboe(*args):
        requests.append("VIX")
        if len(requests) == 1:
            raise TimeoutError
        return {"VIX": {"2026-12-24": [13]}}

    def etfs(*args):
        requests.append("ETFs")
        return {code: {"2026-12-24": [1]} for code in ("SPY", "BREADTH_HEALTH")}

    monkeypatch.setattr(review, "_fetch_vix", cboe)
    monkeypatch.setattr(review, "_etfs", etfs)
    assert review.refresh_close_review()["VIX"] == 1
    assert review.refresh_close_review()["VIX"] == 2
    assert review.refresh_close_review()["VIX"] == 2
    assert requests == ["VIX", "ETFs", "VIX"]


def test_ema_needs_contiguous_warmup_and_ratio_needs_two_distinct_prices(monkeypatch):
    dates = pd.bdate_range(end="2026-12-24", periods=320)
    monkeypatch.setattr(review, "_sessions", lambda year: (dates.date, []))
    spy = pd.DataFrame({"Close": 100.0, "Adj Close": 99.0}, index=dates)
    rsp = pd.DataFrame({"Close": 31.0, "Adj Close": 30.0}, index=dates)
    monkeypatch.setattr(review, "symbol_history", lambda ticker, **kw: spy if ticker == "SPY" else rsp)
    args = date(2026, 12, 1), date(2026, 12, 28)
    result = review._etfs(*args)
    assert result["SPY"]["2026-12-24"] == [0.0]
    assert result["BREADTH_HEALTH"]["2026-12-24"] == [0.31, 30 / 99]
    spy.drop(dates[-3], inplace=True)
    assert max(review._etfs(*args)["SPY"]) == dates[-4].date().isoformat()
    rsp["Close"] = 100.0
    with pytest.raises(ValueError, match="Duplicate ETF"):
        review._etfs(*args)
