"""Public daily security evidence and exchange-wide publication rules."""
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from app.services import exchange_breadth as b, listing_breadth as listing

SESSIONS = listing.history_sessions(datetime(2026, 12, 30, 19, tzinfo=timezone.utc))[-253:]
DAY = SESSIONS[-1]
NAMES = {"AAA": "A", "BBB": "B", "CCC": "C"}


def prices():
    def history(s, price, volume):
        bars = {day: dict(Open=10, High=12, Low=8, Close=10, Volume=volume) for day in SESSIONS}
        bars[DAY]["Close"] = price
        return dict(symbol=s, bars=bars, exchange="NYQ")
    values = {s: history(s, p, v) for s, p, v in zip(NAMES, (11, 9, 10), (510, 210, 20))}
    values["AAA"]["bars"][DAY].update(High=13, Low=7)
    return values


def calculate(items, names=NAMES):
    signals = b.signals("N", items, SESSIONS, [DAY])
    return b.audit(NAMES, names, signals[DAY])


def test_direction_uses_whole_shares_and_both_intraday_extremes_can_break_records():
    row = calculate(prices())
    assert row == dict(listed=3, pairs=3, ranges=3, advancing=1, declining=1, volume_advancing=510,
                       volume_declining=210, volume_unchanged=20, new_highs=1, new_lows=1)
    assert b.verified(row, 3, 740) == row
    assert b.verified(row, 4, 740) is None
    bad = b.verified(row, 3, 739)
    assert bad["volume_advancing"] is None and bad["new_lows"] == 1


def test_prior_252_complete_sessions_exclude_today_and_ties():
    items = prices()
    items["AAA"]["bars"][SESSIONS[0]].update(High=13, Low=7)
    result = b.verified(calculate(items), 3, 740)
    assert result["new_highs"] == result["new_lows"] == 0
    del items["AAA"]["bars"][SESSIONS[0]]
    result = b.verified(calculate(items), 3, 740)
    assert result["ranges"] == 2 and result["new_highs"] is result["new_lows"] is None
    assert result["volume_declining"] == 210


@pytest.mark.parametrize("failure", ["alias", "market", "name", "prior", "ticker", "volume", "missing", "duplicate"])
def test_no_projection_from_partial_prices_or_unverified_identifiers(failure):
    items = prices()
    names = NAMES.copy()
    if failure == "alias":
        items["AAA"]["source"] = "OTHER"
    if failure == "market":
        items["AAA"]["exchange"] = "ASE"
    if failure == "name":
        names["AAA"] = "Other issuer"
    if failure == "prior":
        del items["AAA"]["bars"][SESSIONS[-2]]
    if failure == "ticker":
        items["AAA"]["symbol"] = "BBB"
    if failure == "volume":
        items["AAA"]["bars"][DAY]["Volume"] = None
    if failure == "missing":
        del items["AAA"]
    if failure == "duplicate":
        items["AAA"]["bars"] = items["BBB"]["bars"]
    row = calculate(items, names)
    assert set(row) == {"listed", "pairs", "ranges"}
    assert row["listed"] == 3 and row["pairs"] == (1 if failure == "duplicate" else 2)
    row.update(new_highs=0, new_lows=0, advancing=1, declining=1, volume_advancing=510,
               volume_declining=210, volume_unchanged=20)
    assert all(b.verified(row, 3, 740)[k] is None for k in b.DIRECTION + b.RECORDS)


def test_daily_job_honors_session_directory_and_preserves_first_observation(monkeypatch):
    store = {}
    monkeypatch.setattr(b, "load_response_snapshot", store.get)
    monkeypatch.setattr(b, "store_response_snapshot", lambda k, v: store.update({k: SimpleNamespace(payload=v)}))
    b.record("N", NAMES, prices(), SESSIONS)
    store[b.directory.ROSTER_KEY] = SimpleNamespace(payload={"date": SESSIONS[-2], "N": NAMES})
    b.record("N", NAMES, prices(), SESSIONS)
    assert b.KEY not in store
    store[b.directory.ROSTER_KEY].payload["date"] = DAY
    b.record("N", NAMES, prices(), SESSIONS)
    b.record("N", NAMES, {}, SESSIONS)
    directory = dict(date=DAY, **{m: dict(issues=3) for m in b.directory.MARKETS.values()})
    data = dict(directory=[directory], consolidated=[])
    assert b.history_view(data)[0]["nyse"]["volume_declining"] is None
    data["consolidated"] = [dict(date=DAY, nyse=dict(shares=740))]
    row = b.history_view(data)[0]
    assert row == dict(date=DAY, nyse=calculate(prices()))
    assert not b.history_view(dict(directory=[], consolidated=[]))


def test_american_supplement_checks_exact_tickers_and_keeps_all_classes_in_denominator(monkeypatch):
    stored = {}
    roster = {"AAA": "Company", "B$C": "Preferred", "CCC": "C"}
    monkeypatch.setattr(b, "load_response_snapshot", lambda k: SimpleNamespace(payload={"date": DAY, "A": roster})
                        if k == b.directory.ROSTER_KEY else None)
    monkeypatch.setattr(b, "store_response_snapshot", lambda k, v: stored.update(v))
    calls = []
    monkeypatch.setattr(b, "daily_histories", lambda k, symbols: calls.append((k, symbols)) or {})
    b.record("A", {"AAA": "Company"}, {}, SESSIONS)
    assert calls == [("A", ["CCC"])]
    assert stored[DAY]["american"] == {"listed": 3, "pairs": 0, "ranges": 0}


def test_delayed_directory_triggers_only_missing_checks_and_keeps_sample(monkeypatch):
    from contextlib import nullcontext

    now = datetime(2026, 12, 30, 4, 5, tzinfo=timezone.utc)
    store = {listing.snapshot_key("N"): SimpleNamespace(payload=dict(last=DAY, members=NAMES))}
    monkeypatch.setattr(listing, "datetime", SimpleNamespace(now=lambda _: now))
    monkeypatch.setattr(listing, "scheduler_job_lock", lambda _: nullcontext(True))
    monkeypatch.setattr(listing, "load_response_snapshot", store.get)
    monkeypatch.setattr(listing, "store_response_snapshot", lambda *_: pytest.fail("Sample overwritten"))
    monkeypatch.setattr(listing, "_listings", lambda: {"N": NAMES})
    monkeypatch.setattr(listing, "history_sessions", lambda _: SESSIONS)
    monkeypatch.setattr("app.services.price_coverage.refresh_extra_prices", lambda _: None)
    monkeypatch.setattr(b, "load_response_snapshot", store.get)
    monkeypatch.setattr(b, "store_response_snapshot", lambda k, v: store.update({k: SimpleNamespace(payload=v)}))
    calls = []
    monkeypatch.setattr(listing, "daily_histories", lambda k, ss: calls.append(ss) or prices())
    listing.refresh_listing_breadth()
    assert not calls
    store[b.directory.ROSTER_KEY] = SimpleNamespace(payload={"date": DAY, "N": NAMES})
    listing.refresh_listing_breadth()
    listing.refresh_listing_breadth()
    assert calls == [list(NAMES)]
    assert store[b.KEY].payload[DAY]["nyse"] == calculate(prices())
