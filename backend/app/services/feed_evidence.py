"""Bounded internal evidence from successful commodity publications."""
import json
from collections import Counter
from datetime import datetime, timedelta
from math import isfinite

from app.models.endpoint_response_snapshot import EndpointResponseSnapshot
from app.services.endpoint_response_cache import load_response_snapshot

CODES = ("ENERGY_STABILITY", "AGRICULTURE_STABILITY")
LIMIT = 192


def evidence_key(code):
    return f"feed-evidence:v1:{code}"


def record_publication(db, code, stamp, data):
    """Participate in the same transaction as the model observation and page."""
    if code not in CODES:
        return
    coverage = data.get("availability") or {}
    if code == "ENERGY_STABILITY":
        symbols = data.get("symbols") or []
    else:
        symbols = [item for item in coverage.get("symbols", []) if item.get("status") == "ok"]
    entry = {
        "as_of": data["as_of"],
        "score": data["stability_score"],
        "available": coverage.get("available_symbol_count", coverage.get("available_count")),
        "quotes": [
            {k: item[k] for k in ("code", "ticker", "last_close_date", "current_price",
                                  "bar_start", "bar_volume") if k in item}
            for item in symbols
        ],
        "excluded": {item["code"]: item.get("reason") for item in coverage.get("missing_symbols", [])},
    }
    key = evidence_key(code)
    previous = db.get(EndpointResponseSnapshot, key, with_for_update=True)
    cutoff = (stamp - timedelta(days=14)).isoformat() + "Z"
    rows = [row for row in (previous.payload if previous else [])
            if cutoff <= row["as_of"] < entry["as_of"]]
    rows.append(entry)
    db.merge(EndpointResponseSnapshot(cache_key=key, cached_at=stamp, payload=rows[-LIMIT:]))


def summarize(rows):
    """Report mechanical failures separately from excluded contracts and elapsed time."""
    issues = []
    exclusions = Counter()
    for row in rows:
        day = datetime.fromisoformat(row["as_of"]).date()
        codes, tickers = set(), set()
        exclusions.update(row["excluded"].keys())
        if len(row["quotes"]) != row["available"]:
            issues.append([row["as_of"], "coverage count"])
        for quote in row["quotes"]:
            code, ticker, price = quote.get("code"), quote.get("ticker"), quote.get("current_price")
            try:
                age = (day - datetime.fromisoformat(quote["last_close_date"]).date()).days
            except (KeyError, TypeError, ValueError):
                age = -1
            if (not code or not ticker or code in codes or ticker in tickers
                    or code in row["excluded"] or not 0 <= age <= 7
                    or not isinstance(price, (float, int)) or not isfinite(price) or price <= 0):
                issues.append([row["as_of"], code])
            codes.add(code)
            tickers.add(ticker)
    first = rows[0]["as_of"] if rows else None
    last = rows[-1]["as_of"] if rows else None
    return {
        "publications": len(rows), "first": first, "last": last,
        "span_hours": round((datetime.fromisoformat(last) - datetime.fromisoformat(first)).total_seconds() / 3600, 2)
        if rows else 0,
        "exclusions": dict(exclusions), "issues": issues,
    }


if __name__ == "__main__":
    for name in CODES:
        snapshot = load_response_snapshot(evidence_key(name))
        print(json.dumps({"indicator": name, **summarize(snapshot.payload if snapshot else [])}))
