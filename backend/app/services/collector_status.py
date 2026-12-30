"""Evidence from the scheduler and persisted price snapshots, separate from request time."""
from datetime import datetime, timezone
import logging

from app.services import exchange_breadth as breadth, exchange_directory as directory
from app.services import listing_breadth as listing, price_coverage as prices
from app.services.endpoint_response_cache import load_response_snapshot, store_response_snapshot
from app.services.freshness import ET

log = logging.getLogger(__name__)
REGISTRATION = "listing-collector:v1:registration"
SCHEDULED = "listing-collector:v1:scheduled"
BACKFILL = "listing-collector:v1:backfill"


def register_jobs(scheduler):
    """Record actual APScheduler registration, which alone is not evidence of execution."""
    try:
        directory_job = scheduler.get_job("exchange_directory")
        listing_job = scheduler.get_job("listing_breadth")
        if not scheduler.running or not directory_job or not listing_job:
            return
        record = {
            "registered_at": datetime.now(timezone.utc).isoformat(),
            "directory_due": directory_job.next_run_time.isoformat(),
            "collection_due": listing_job.next_run_time.isoformat(),
        }
        store_response_snapshot(REGISTRATION, record)
    except Exception as exc:
        log.warning("Could not record listing job registration (%s)", type(exc).__name__)


def _read(key):
    saved = load_response_snapshot(key)
    return saved.payload if saved else {}


def verify(day, slot):
    """Check readbacks, including the separate public counts and private rotation state."""
    row = _read(directory.KEY).get(day, {})
    base = _read(breadth.KEY).get(day, {})
    public = _read(prices.PUBLIC)
    results = {}
    for code, market in directory.MARKETS.items():
        sample = _read(listing.snapshot_key(code))
        audit = base.get(market, {})
        listed = row.get(market, {}).get("issues")
        valid = bool(listed and sample.get("last") == day and sample.get("history")
                     and sample["history"][-1].get("date") == day and audit.get("listed") == listed
                     and 0 < audit.get("ranges", 0) <= audit.get("pairs", 0) <= listed)
        result = {"verified": valid}
        if code in prices.CODES:
            state = _read(prices.KEY + code)
            pool = state.get("pool", {})
            attempted = sum(v.get("attempted") == day for v in pool.values())
            extra = state.get("dates", {}).get(day, {})
            valid = bool(valid and pool and state.get("completed") == day
                         and state.get("slot", 1) >= slot and state.get("code") == code
                         and state.get("excluded") == prices._digest("|".join(sorted(sample["members"])))
                         and not set(pool).intersection(sample["members"])
                         and min(prices.BATCH, len(pool)) <= attempted <= min(slot * prices.BATCH, len(pool))
                         and extra.get("listed") == listed and extra.get("published") == row.get("published")
                         and 0 < extra.get("ranges", 0) <= extra.get("pairs", 0) <= attempted
                         and audit["pairs"] + extra["pairs"] <= listed
                         and public.get(market) == prices.summary(state))
            result = {"verified": valid, "attempted": attempted if state.get("completed") == day else 0}
        results[market] = result
    return results


def finish(key, start, day, slot, *, failed=False):
    if key not in (SCHEDULED, BACKFILL):
        raise ValueError("Unknown collector event")
    markets = verify(day, slot)
    complete = all(v["verified"] for v in markets.values())
    result = dict(session=day, slot=slot, started_at=start.isoformat(),
                  finished_at=datetime.now(timezone.utc).isoformat(), markets=markets,
                  status="failed" if failed else "verified" if complete else "incomplete")
    store_response_snapshot(key, result)
    if _read(key) != result:
        raise RuntimeError("Collector result did not persist")
    return result


def run_scheduled():
    now = datetime.now(timezone.utc)
    local = now.astimezone(ET)
    day = local.date().isoformat()
    if listing.completed_sessions(now)[-1] != day:
        return
    slot = 2 if local.hour == 23 else 1
    store_response_snapshot(SCHEDULED, dict(session=day, slot=slot, started_at=now.isoformat(), status="running"))
    try:
        listing.refresh_listing_breadth()
    except Exception:
        finish(SCHEDULED, now, day, slot, failed=True)
        raise
    receipt = finish(SCHEDULED, now, day, slot)
    if receipt["status"] != "verified":
        log.warning("Listing collector incomplete on %s, window %s", day, slot)


def view():
    result = {}
    for name, key in (("registration", REGISTRATION), ("scheduled", SCHEDULED), ("backfill", BACKFILL)):
        record = _read(key)
        if not record:
            continue
        if key == REGISTRATION:
            item = {k: record.get(k) for k in ("registered_at", "directory_due", "collection_due")}
        else:
            item = {k: record.get(k) for k in ("session", "slot", "started_at", "finished_at", "status")}
            if item["status"] == "running":
                age = datetime.now(timezone.utc) - datetime.fromisoformat(item["started_at"])
                if age.total_seconds() > 7200:
                    item["status"] = "unconfirmed"
            item["markets"] = {
                market: {k: value[k] for k in ("verified", "attempted") if k in value}
                for market, value in record.get("markets", {}).items() if market in directory.MARKETS.values()
            }
        result[name] = item
    return result
