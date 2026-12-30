"""A registered schedule, a verified import, and a completed scheduled run are distinct."""
import asyncio
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from app.services import collector_status as status, price_coverage as p, scheduler
from app.services import listing_breadth as listing

EARLY = datetime(2026, 12, 30, 0, 5, tzinfo=timezone.utc)
LATE = EARLY + timedelta(hours=4)
DAY = "2026-12-29"
SESSIONS = listing.history_sessions(EARLY)


def prepare(monkeypatch):
    monkeypatch.setattr(p, "BATCH", 2)
    roster = dict(date=DAY, published=DAY + "T18:32:00-05:00", funds=[],
                  N={s: s for s in "ABCDE"}, Q={s: s for s in "FGHIJ"}, A={"Z": "Z"})
    row = {market: {"issues": len(roster[k])} for k, market in p.directory.MARKETS.items()}
    base = {market: dict(listed=value["issues"], pairs=1, ranges=1) for market, value in row.items()}
    store = {p.directory.KEY: {DAY: dict(row, published=roster["published"])},
             status.breadth.KEY: {DAY: base}, p.directory.ROSTER_KEY: roster}
    for k in "NQA":
        s = next(iter(roster[k]))
        store[listing.snapshot_key(k)] = dict(last=DAY, history=[dict(date=DAY)], members={s: s})

    def get(k):
        return SimpleNamespace(payload=deepcopy(store[k])) if k in store else None

    def put(k, v):
        store[k] = deepcopy(v)

    for target in (p, status):
        monkeypatch.setattr(target, "load_response_snapshot", get)
        monkeypatch.setattr(target, "store_response_snapshot", put)
    calls = []

    def prices(code, symbols, *, funds):
        if symbols:
            calls.append((code, tuple(symbols)))
        return {s: dict(type="EQUITY", symbol=s, exchange="NMS" if code == "Q" else "NYQ",
                        bars={d: dict(Open=10, Close=11, Low=8, High=12, Volume=ord(s))
                              for d in SESSIONS}) for s in symbols}

    monkeypatch.setattr(listing, "daily_histories", prices)
    return store, calls


def test_two_disjoint_passes_refresh_public_same_day_counts_and_ignore_replays(monkeypatch):
    store, calls = prepare(monkeypatch)
    p.refresh_extra_prices(EARLY)
    prior = deepcopy(store)
    p.refresh_extra_prices(EARLY)
    assert store == prior and len(calls) == 2
    assert prior[p.PUBLIC]["nyse"]["dates"][DAY]["pairs"] == 2
    assert not status.verify(DAY, 2)["nyse"]["verified"]
    p.refresh_extra_prices(LATE)
    assert store[p.PUBLIC]["nyse"]["dates"][DAY]["pairs"] == 4
    assert all(m["verified"] for m in status.verify(DAY, 2).values())
    assert len({s for code, query in calls for s in query}) == 8
    p.refresh_extra_prices(LATE)
    assert len(calls) == 4
    assert all(store[k] == prior[k] for k in prior if not k.startswith(p.KEY))


def test_retry_after_missed_first_pass_is_bounded_to_one_batch(monkeypatch):
    store, calls = prepare(monkeypatch)
    for now in (LATE, LATE, EARLY):
        p.refresh_extra_prices(now)
    assert len(calls) == 2 and store[p.KEY + "Q"]["slot"] == 2
    assert status.verify(DAY, 2)["nasdaq"] == {"verified": True, "attempted": 2}


@pytest.mark.parametrize("changed", ["name", "fund", "sample", "stamp"])
def test_late_pass_rejects_drift_in_the_accepted_roster(monkeypatch, changed):
    store, calls = prepare(monkeypatch)
    p.refresh_extra_prices(EARLY)
    roster = store[p.directory.ROSTER_KEY]
    if changed == "name":
        roster["N"]["B"] = "Another issuer"
    elif changed == "fund":
        roster["funds"].append("C")
    elif changed == "sample":
        store[listing.snapshot_key("N")]["members"] = {"C": "C"}
    else:
        roster["published"] = DAY + "T19:30:00-05:00"
    p.refresh_extra_prices(LATE)
    assert store[p.KEY + "N"]["slot"] == 1
    assert sum(k == "N" for k, _ in calls) == 1


def test_saved_public_results_required_for_verification(monkeypatch):
    store, _ = prepare(monkeypatch)
    p.refresh_extra_prices(EARLY)
    status.finish(status.BACKFILL, EARLY, DAY, 1)
    assert "scheduled" not in status.view()
    assert status.view()["backfill"]["status"] == "verified"
    store[p.PUBLIC]["nasdaq"]["dates"][DAY]["pairs"] -= 1
    receipt = status.finish(status.SCHEDULED, EARLY, DAY, 1)
    assert receipt["status"] == "incomplete"
    assert not receipt["markets"]["nasdaq"]["verified"]
    store[status.SCHEDULED]["private"] = store[p.KEY + "N"]
    assert "private" not in status.view()["scheduled"]
    assert "pool" not in str(status.view())


def test_scheduler_uses_local_session_and_records_failure(monkeypatch):
    store, _ = prepare(monkeypatch)
    monkeypatch.setattr(status, "datetime", SimpleNamespace(now=lambda _: EARLY))
    monkeypatch.setattr(listing, "refresh_listing_breadth", lambda: p.refresh_extra_prices(EARLY))
    asyncio.run(scheduler.scheduled_listing_breadth_job())
    assert store[status.SCHEDULED]["status"] == "verified"
    assert store[status.SCHEDULED]["session"] == DAY and store[status.SCHEDULED]["slot"] == 1

    def offline():
        raise RuntimeError("Dependency offline")

    monkeypatch.setattr(status, "datetime", SimpleNamespace(now=lambda _: LATE))
    monkeypatch.setattr(listing, "refresh_listing_breadth", offline)
    with pytest.raises(RuntimeError):
        status.run_scheduled()
    assert store[status.SCHEDULED]["status"] == "failed"
    assert store[status.SCHEDULED]["slot"] == 2


def test_registration_reads_scheduler_triggers_without_claiming_execution(monkeypatch):
    store, _ = prepare(monkeypatch)
    jobs = {}

    def add_job(func, trigger, *, id, **kwargs):
        jobs[id] = SimpleNamespace(next_run_time=trigger.get_next_fire_time(None, EARLY - timedelta(hours=1)),
                                   trigger=trigger, func=func, options=kwargs)

    probe = SimpleNamespace(get_job=jobs.get, add_job=add_job, start=lambda: setattr(probe, "running", True),
                            running=False)
    monkeypatch.setattr(scheduler, "scheduler", probe)
    scheduler.start_scheduler()
    assert status.REGISTRATION in store and status.SCHEDULED not in store
    job = jobs["listing_breadth"]
    assert job.next_run_time == EARLY and job.trigger.get_next_fire_time(EARLY, EARLY) == LATE
    assert job.func == scheduler.scheduled_listing_breadth_job
    assert jobs["exchange_directory"].next_run_time == EARLY - timedelta(minutes=20)
    assert job.options["max_instances"] == 1 and job.options["coalesce"]


def test_elapsed_timer_is_not_a_completion_receipt(monkeypatch):
    store, _ = prepare(monkeypatch)
    store[status.SCHEDULED] = dict(status="running", started_at=(datetime.now(timezone.utc)
                                   - timedelta(hours=3)).isoformat(), slot=1, session=DAY)
    assert status.view()["scheduled"]["status"] == "unconfirmed"
