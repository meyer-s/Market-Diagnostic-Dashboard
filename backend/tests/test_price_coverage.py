"""Disjoint price coverage can grow over time without changing stock samples."""
from copy import deepcopy
from datetime import datetime, timezone
from types import SimpleNamespace

import pandas as pd
import pytest

from app.services import price_coverage as p
from app.services import listing_breadth as b

NOW = datetime(2026, 12, 30, 2, tzinfo=timezone.utc)
DATES = b.history_sessions(NOW)[-256:]
TODAY = DATES[-1]


def directory(day, **kwargs):
    result = dict(date=day, published=day + "T21:15:00-05:00", funds=["FUND"],
                  N={"SET": "Fixed", "A": "Alpha", "B": "Bravo", "FUND": "Fund", "ABC.D": "Class D"},
                  Q={"Q": "Nasdaq"})
    result.update(kwargs)
    return result


def price(symbol, days=DATES):
    volume = 1 + sum(map(ord, symbol))
    return dict(symbol=symbol, exchange="NMS" if symbol == "Q" else "NYQ",
                type="ETF" if symbol == "FUND" else "EQUITY",
                bars={d: dict(Open=10, High=12, Low=8, Close=11, Volume=volume) for d in days})


def test_rotation_expands_previous_dates_and_never_recounts_a_ticker(monkeypatch):
    monkeypatch.setattr(p, "BATCH", 1)
    state = {}
    selected = []
    for i, day in enumerate(DATES[-4:]):
        p.register(state, directory(day), "N", {"SET"})
        batch = p.next_batch(state)
        assert len(batch) == 1
        selected.extend(batch)
        p.apply_batch(state, {s: price(s) for s in batch}, DATES[:253 + i])
        assert not p.next_batch(state)
        with pytest.raises(ValueError):
            p.apply_batch(state, {}, DATES[:253 + i])
    assert set(selected[:3]) == {"A", "B", "FUND"}
    assert selected[0] == selected[-1]
    assert [r["pairs"] for r in state["dates"].values()] == [3, 3, 2, 1]
    assert [r["ranges"] for r in state["dates"].values()] == [3, 3, 2, 1]
    assert set(p.summary(state)) == {"through", "dates"}


@pytest.mark.parametrize("change", ["name", "fund", "absent"])
def test_changed_or_relisted_identity_cannot_backfill_an_earlier_listing(change):
    state = {}
    first = directory(DATES[-2])
    if change == "name":
        first["N"]["A"] = "Unrelated"
    elif change == "fund":
        first["funds"].append("A")
    else:
        del first["N"]["A"]
    p.register(state, first, "N", {"SET"})
    p.register(state, directory(TODAY), "N", {"SET"})
    p.apply_batch(state, {"A": price("A")}, DATES)
    assert state["dates"][DATES[-2]]["pairs"] == 0
    assert state["dates"][TODAY]["pairs"] == 1


def test_no_alias_wrong_market_changed_sample_replayed_directory_or_missing_bar():
    state = {}
    p.register(state, directory(TODAY), "N", {"SET"})
    for s in ("ABC.D", "SET", "Q"):
        with pytest.raises(ValueError):
            p.apply_batch(state, {s: price(s)}, DATES)
    with pytest.raises(ValueError):
        p.register(state, directory(TODAY), "N", {"SET"})
    with pytest.raises(ValueError):
        p.register(state, directory("2026-12-30"), "N", {"OTHER"})
    with pytest.raises(ValueError):
        p.apply_batch(state, {"FUND": dict(price("FUND"), type="EQUITY"),
                              "A": dict(price("A"), exchange="ASE"), "B": price("B", DATES[:-1])}, DATES)
    with pytest.raises(ValueError):
        p.apply_batch(state, {"A": price("A")}, DATES[:-1])


def test_etf_metadata_and_directory_flag_must_agree(monkeypatch):
    def ticker(s):
        meta = dict(symbol=s, instrumentType="ETF" if s in ("A", "FUND") else "EQUITY",
                    currency="USD", exchangeName="NYQ", exchangeTimezoneName="America/New_York")
        df = pd.DataFrame(dict(Open=10, High=11, Low=9, Close=10, Volume=2),
                          index=pd.DatetimeIndex(DATES, tz=b.ET))
        return SimpleNamespace(history=lambda **kw: df, _price_history=SimpleNamespace(_history_metadata=meta))
    monkeypatch.setattr(b.yf, "Ticker", ticker)
    monkeypatch.setattr(b.time, "sleep", lambda _: None)
    rows = b.daily_histories("N", ["A", "B", "FUND"], funds={"B", "FUND"})
    assert list(rows) == ["FUND"]
    assert rows["FUND"]["type"] == "ETF"
    assert not b.daily_histories("N", ["FUND"])


def snapshots(monkeypatch):
    store = {p.directory.ROSTER_KEY: directory(TODAY)}
    for code in p.CODES:
        store[b.snapshot_key(code)] = dict(last=TODAY, members={"SET": "Fixed"})

    def get(key):
        if key in store:
            return SimpleNamespace(payload=deepcopy(store[key]))
    monkeypatch.setattr(p, "load_response_snapshot", get)
    monkeypatch.setattr(p, "store_response_snapshot", lambda key, payload: store.update({key: deepcopy(payload)}))
    return store


def test_sample_and_published_counts_untouched_on_retry_and_provider_limit(monkeypatch):
    store = snapshots(monkeypatch)
    calls = []

    def collect(code, symbols, *, funds):
        calls.append(code)
        if calls == ["N", "Q"]:
            raise b.yf.exceptions.YFRateLimitError()
        return {s: price(s) for s in symbols}

    monkeypatch.setattr(b, "daily_histories", collect)
    p.refresh_extra_prices(NOW)
    assert list(store[p.PUBLIC]) == ["nyse"]
    prior = deepcopy(store[p.PUBLIC]["nyse"])
    p.refresh_extra_prices(NOW)
    p.refresh_extra_prices(NOW)
    assert calls == ["N", "Q", "Q"]
    assert store[p.PUBLIC]["nyse"] == prior
    assert store[p.PUBLIC]["nasdaq"]["dates"][TODAY]["pairs"] == 1
    assert store[b.snapshot_key("N")]["members"] == {"SET": "Fixed"}
    assert store[p.KEY + "N"]["pool"]["A"]["through"] == TODAY


def test_no_data_published_on_storage_failure_or_stale_directory(monkeypatch):
    store = snapshots(monkeypatch)
    calls = []
    monkeypatch.setattr(b, "daily_histories", lambda code, ss, **kw: calls.append(code) or {s: price(s) for s in ss})
    monkeypatch.setattr(p, "store_response_snapshot", lambda *a: None)
    store[p.directory.ROSTER_KEY] = directory(DATES[-2])
    p.refresh_extra_prices(NOW)
    assert not calls
    store[p.directory.ROSTER_KEY] = directory(TODAY)
    p.refresh_extra_prices(NOW)
    assert calls == ["N"] and p.PUBLIC not in store


@pytest.mark.parametrize("invalid", [None, "wrong-stamp", "overflow", "missing", "bad-range", "boolean", "future"])
def test_public_coverage_never_fills_unverified_metrics_or_leaks_tickers(monkeypatch, invalid):
    store = snapshots(monkeypatch)
    state = {}
    p.register(state, directory(TODAY), "N", {"SET"})
    p.apply_batch(state, {"A": price("A"), "B": price("B", DATES[-2:])}, DATES)
    store[p.PUBLIC] = {"nyse": p.summary(state)}
    extra = store[p.PUBLIC]["nyse"]["dates"][TODAY]
    if invalid == "wrong-stamp":
        extra["published"] = TODAY
    elif invalid == "overflow":
        extra.update(pairs=5, eligible=5)
    elif invalid == "missing":
        del extra["pairs"]
    elif invalid == "bad-range":
        extra["ranges"] = 3
    elif invalid == "boolean":
        extra["ranges"] = True
    elif invalid == "future":
        store[p.PUBLIC]["nyse"]["through"] = "2026-12-30"
    base = dict(listed=5, pairs=1, ranges=1, new_highs=None, volume_advancing=None)
    data = dict(directory=[directory(TODAY)], breadth=[dict(date=TODAY, nyse=base.copy(), american=base.copy())])
    p.include_coverage(data)
    row = data["breadth"][0]
    assert row["american"] == base
    expected = base if invalid else dict(base, pairs=3, ranges=2, additional_pairs=2, additional_ranges=1,
                                        checked_through=TODAY)
    assert row["nyse"] == expected


def test_late_matching_price_is_added_once_on_the_next_pass():
    state = {}
    for d in DATES[-3:-1]:
        p.register(state, directory(d), "N", {"SET"})
    p.apply_batch(state, {"A": price("A", DATES[:-2]), "B": price("B")}, DATES[:-1])
    assert state["pool"]["A"]["through"] == DATES[-3]
    assert [r["pairs"] for r in state["dates"].values()] == [2, 1]
    p.register(state, directory(TODAY), "N", {"SET"})
    p.apply_batch(state, {"A": price("A"), "B": price("B")}, DATES)
    assert [r["pairs"] for r in state["dates"].values()] == [2, 2, 2]


def test_lost_rotation_state_cannot_regress_published_history(monkeypatch):
    store = snapshots(monkeypatch)
    store[p.PUBLIC] = {market: dict(through=DATES[-2]) for market in ("nyse", "nasdaq")}
    prior = deepcopy(store)
    monkeypatch.setattr(b, "daily_histories", lambda *a, **kw: pytest.fail("Unexpected download"))
    p.refresh_extra_prices(NOW)
    assert store == prior


def test_only_older_bars_leave_rotation_and_all_counts_unchanged():
    state = {}
    for day in DATES[-2:]:
        p.register(state, directory(day), "N", {"SET"})
    before = deepcopy(state)
    with pytest.raises(ValueError):
        p.apply_batch(state, {"A": price("A", DATES[:-1])}, DATES)
    assert state == before
