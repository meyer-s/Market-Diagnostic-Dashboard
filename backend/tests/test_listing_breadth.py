from collections import Counter
from contextlib import nullcontext
from datetime import datetime, timezone
from types import SimpleNamespace

import pandas as pd
import pytest

from app.services import listing_breadth as b

NOW = datetime(2026, 12, 30, 23, 30, tzinfo=timezone.utc)


def test_select_current_common_lines_and_exclude_other_venues_and_structures():
    other = """ACT Symbol|Security Name|Exchange|ETF|Test Issue
ABC|Example Common Stock|N|N|N
AA|Example Ordinary Shares|A|N|N
ARC|Arca Common Shares|P|N|N
TEST|Example Common Stock|A|N|Y
PREF|Preferred Common Stock|N|N|N
FUND|Example Common Stock|N|Y|N
WT|Warrants for Common Stock|N|N|N
X.A|Special Common Stock|N|N|N
"""
    nasdaq = "Symbol|Security Name|ETF|Test Issue\nTECH|Example Common Shares|N|N\n"
    result = b.directory({"otherlisted": other, "nasdaqlisted": nasdaq})
    assert {k: list(v) for k, v in result.items()} == {"N": ["ABC"], "Q": ["TECH"], "A": ["AA"]}
    with pytest.raises(ValueError):
        b.directory({"otherlisted": other})
    with pytest.raises(ValueError):
        b.directory({"otherlisted": other + "AA|Other Common Stock|A|N|N\n", "nasdaqlisted": nasdaq})
    names = {str(n): str(n) for n in range(300)}
    assert len(b.select_members(names)) == 256
    assert b.select_members(names) == b.select_members(dict(reversed(names.items())))


@pytest.mark.parametrize("override", [
    {"Volume": False}, {"Volume": 0}, {"Volume": 2.5}, {"Close": float("nan")},
    {"High": float("inf")}, {"Low": -1}, {"High": 5}, {"Open": 11}, {"Close": None},
])
def test_invalid_bar_excluded(override):
    assert b.bar(dict({"Open": 8, "Low": 5, "High": 10, "Close": 6, "Volume": 400}, **override)) is None


def test_direction_is_adjacent_close_and_volume_is_counted_once():
    state, counts = {}, Counter()
    for index, close in enumerate([2, 3, 3, 1]):
        b.advance(state, index, (close, 4, 1, 10 + index), counts)
    b.advance(state, 5, (4, 4, 1, 99999), counts)
    assert counts == Counter(up=1, down=1, flat=1, up_volume=11, down_volume=13, flat_volume=12)


def test_strict_intraday_records_roll_off_and_restart_after_a_missing_session():
    state, counts = {}, Counter()
    b.advance(state, 0, (5, 8, 1, 100), counts)
    for i in range(1, 252):
        b.advance(state, i, (5, 6, 3, 100), counts)
    assert counts["range_count"] == 0
    b.advance(state, 252, (5, 7, 2, 100), counts)
    assert (counts["range_count"], counts["highs"], counts["lows"]) == (1, 0, 0)
    b.advance(state, 253, (5, 8, 1, 100), counts)
    b.advance(state, 254, (5, 8, 1, 100), counts)
    b.advance(state, 256, (5, 10, .5, 100), counts)
    b.advance(state, 257, (5, 11, .4, 100), counts)
    assert (counts["range_count"], counts["highs"], counts["lows"]) == (3, 1, 1)


def test_insufficient_comparisons_hide_day_and_short_ranges_hide_only_records():
    totals = Counter(up=59, range_count=49)
    assert b.summarize("day", totals, 100) is None
    totals["flat"] = 1
    assert b.summarize("day", totals, 100)["highs"] is None
    totals["range_count"] = 50
    assert b.summarize("day", totals, 100)["lows"] == 0
    assert b.summarize("day", Counter(up=160, range_count=100), 256)["lows"] is None


def test_no_partial_trading_day_and_no_future_sessions():
    assert b.history_sessions(NOW.replace(hour=19))[-1] == "2026-12-29"
    assert b.history_sessions(NOW)[-1] == "2026-12-30"


def test_rebuild_excludes_wrong_identity_and_duplicate_data_and_preserves_published_rows(monkeypatch):
    sessions = b.completed_sessions(NOW, 60)
    names = {str(i): f"Company {i}" for i in range(60)}
    prior = dict(selected="2026-12-15", last=sessions[-3], eligible=500, members=names,
                 history=[dict(date=sessions[-3], up=999)])
    calls = []

    def ticker(s):
        calls.append(s)
        metadata = dict(symbol=s if s != "0" else "other", exchangeName="NYQ" if s != "1" else "ASE",
                        instrumentType="EQUITY", currency="USD", exchangeTimezoneName="America/New_York")
        frame = pd.DataFrame(dict(Open=10, High=11, Low=9, Close=10, Volume=1 + max(3, int(s))),
                             index=pd.DatetimeIndex(sessions, tz=b.ET))
        return SimpleNamespace(history=lambda **kw: frame, _price_history=SimpleNamespace(_history_metadata=metadata))

    monkeypatch.setattr(b, "history_sessions", lambda _: sessions)
    monkeypatch.setattr(b.yf, "Ticker", ticker)
    monkeypatch.setattr(b.time, "sleep", lambda _: None)
    fresh = b.collect("N", prior, {**names, "4": "Different company"}, NOW)
    assert "4" not in calls
    assert fresh["history"][0] == prior["history"][0]
    assert [r["date"] for r in fresh["history"]] == sessions[-3:]
    assert fresh["history"][-1]["flat"] == 55
    assert fresh["history"][-1]["highs"] is None
    assert fresh["selected"] == prior["selected"]
    assert fresh["eligible"] == 500
    with pytest.raises(ValueError):
        b.collect("N", prior, {}, NOW)


def test_sample_api_only_shares_aggregates_and_uses_completed_sessions(monkeypatch):
    sessions = b.completed_sessions(NOW, 90)
    saved = dict(selected="2026-12-15", eligible=90, members={"PRIVATE": "name"},
                 history=[dict(date="2025-01-01"), dict(date=sessions[-2]), dict(date="2026-12-31")])
    monkeypatch.setattr(b, "load_response_snapshot", lambda k: SimpleNamespace(payload=saved)
                        if k == b.snapshot_key("A") else None)
    view = b.sample_view(90, NOW)
    assert view["markets"] == {"A": dict(selected="2026-12-15", eligible=90, size=1, lag=1,
                                          history=[dict(date=sessions[-2])])}


def test_scheduler_skips_current_and_unseeded_markets_and_stops_on_rate_limit(monkeypatch):
    monkeypatch.setattr(b, "datetime", SimpleNamespace(now=lambda _: NOW))
    monkeypatch.setattr(b, "scheduler_job_lock", lambda _: nullcontext(True))
    monkeypatch.setattr(b, "_listings", lambda: {m: {} for m in b.MARKETS})
    monkeypatch.setattr("app.services.exchange_breadth.pending", lambda *_: False)
    saved = {b.snapshot_key(m): SimpleNamespace(payload={"last": day})
             for m, day in [("N", "2026-12-30"), ("Q", "2026-12-29")]}
    monkeypatch.setattr(b, "load_response_snapshot", saved.get)
    writes, calls = [], []

    def limit(market, *args):
        calls.append(market)
        raise b.yf.exceptions.YFRateLimitError()

    monkeypatch.setattr(b, "collect", limit)
    monkeypatch.setattr(b, "store_response_snapshot", lambda *args: writes.append(args))
    b.refresh_listing_breadth()
    assert calls == ["Q"] and not writes
    saved.clear()
    b.refresh_listing_breadth(bootstrap=True)
    assert calls == ["Q", "N"] and not writes
