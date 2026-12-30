"""Only complete, date-aligned breadth observations can reach exchange charts."""
from datetime import datetime, timezone

import pandas as pd
import pytest

from app.api import market_internals as m


def sample(days=24):
    today = datetime.now(timezone.utc).date()
    dates = pd.bdate_range(end=today, periods=days)
    return pd.DataFrame({
        "^ADVNQ": 450, "^DECLQ": 410, "^UVOLQ": 3030000, "^DVOLQ": 2010000,
        "^NAHGH": 12, "^NALOW": 0,
    }, index=dates)


def bucket(frame):
    return m._build_bucket_from_breadth_symbols("nsdq", "Nasdaq", 90, 1000, frame)


def test_exclude_unrelated_yahoo_symbols_and_block_nyse(monkeypatch):
    batch = []
    monkeypatch.setattr(m, "_download_breadth_close", lambda symbols: batch.extend(symbols))
    monkeypatch.setattr(m, "_fetch_exchange_universe", lambda: {k: [] for k in ("nyse", "amex", "nsdq")})
    monkeypatch.setattr(m, "_cached_by_days", {})
    overview = m._build_market_internals_overview(90, None)
    assert "^ADVNQ" in batch and "^ADVA" in batch
    assert not {"^NYL", "^DVOL", "^ADVN"}.intersection(batch)
    assert overview["exchanges"]["nyse"]["unavailable_reason"] == "unverified_declining_volume"
    assert not overview["history"] and not overview["data_quality"]["cacheable"]
    frame = sample()
    for symbol in ("^ADVN", "^DECL", "^UVOL", "^DVOL", "^NYHGH", "^NYL"):
        frame[symbol] = 42
    assert m._build_bucket_from_breadth_symbols("nyse", "NYSE", 90, 1000, frame) is None


def test_reported_zero_distinguished_from_missing_counts():
    frame = sample()
    frame.loc[frame.index[-2], "^NALOW"] = float("nan")
    actual = bucket(frame)
    assert len(actual["history"]) == 23
    assert actual["new_lows"] == 0 and actual["new_highs"] == 12
    assert actual["participation_pct"] == 86
    assert actual["history"][-2]["date"] == frame.index[-3].date().isoformat()
    assert bucket(frame.drop(columns="^NAHGH")) is None
    assert bucket(frame.iloc[-20:]) is None


@pytest.mark.parametrize("symbol,value", [
    ("^NALOW", float("nan")), ("^NAHGH", -1), ("^DECLQ", 35.1773),
    ("^ADVNQ", 900), ("^DVOLQ", float("inf")),
])
def test_latest_readings_must_be_complete_and_plausible(symbol, value):
    frame = sample()
    frame = frame.astype(float)
    frame.loc[frame.index[-1], symbol] = value
    assert bucket(frame) is None


@pytest.mark.parametrize("offset", [-14, 14])
def test_reject_old_and_future_exchange_counts(offset):
    frame = sample()
    frame.index += pd.Timedelta(days=offset)
    assert bucket(frame) is None


@pytest.mark.parametrize("aligned", [False, True])
def test_combined_latest_requires_one_date_across_all_exchanges(monkeypatch, aligned):
    frame = sample()
    buckets = {k: bucket(frame) for k in ("nyse", "amex", "nsdq")}
    if not aligned:
        buckets["amex"] = bucket(frame.iloc[:-1])
    monkeypatch.setattr(m, "_cached_by_days", {})
    monkeypatch.setattr(m, "_fetch_exchange_universe", lambda: {k: ["x"] * 1000 for k in buckets})
    monkeypatch.setattr(m, "_download_breadth_close", lambda symbols: frame)
    monkeypatch.setattr(m, "_build_bucket_from_breadth_symbols", lambda key, *a, **kw: buckets[key])
    monkeypatch.setattr(m, "store_response_snapshot", lambda *a, **kwargs: None)
    data = m._build_market_internals_overview(90, None)
    assert data["data_quality"]["cacheable"] is aligned
    assert bool(data["history"])
    if aligned:
        assert data["composite"]["date"] == frame.index[-1].date().isoformat()
        assert data["composite"]["advancing"] == 1350
    else:
        assert data["composite"]["source"] == "unavailable"
