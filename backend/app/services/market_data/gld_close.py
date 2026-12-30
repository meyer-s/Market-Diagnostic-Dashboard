"""Read-only GLD close quotes. An IB snapshot's download time is not a bid/ask time."""
from __future__ import annotations

import math
import time
from datetime import date, datetime, timedelta, timezone

import pandas as pd

from app.services.endpoint_response_cache import (
    load_response_snapshot, response_refresh_lock, store_response_snapshot,
)
from app.services.freshness import _sessions
from app.services.greeks_calculator import implied_volatility
from app.services.market_data.provider import OptionChainFrame
from app.services.options_quotes import RISK_FREE_RATE


def session_close(day: date):
    days, closes = _sessions(day.year)
    return closes[days.index(day)] if day in days else None


def _expiries(provider, day):
    allowed = sorted({date.fromisoformat(value) for value in provider.option_expirations("GLD")
                      if 23 <= (date.fromisoformat(value) - day).days <= 37})
    target = day + timedelta(days=30)
    if target in allowed:
        return [target]
    before = [expiry for expiry in allowed if expiry < target]
    after = [expiry for expiry in allowed if expiry > target]
    return before[-1:] + after[:1]


def _closing_tick(ticks, close):
    """Keep the last update. Reject a withdrawn, crossed, wide or undated market."""
    if not ticks:
        return None
    tick = ticks[-1]
    stamp = tick.time
    if not isinstance(stamp, datetime) or stamp.tzinfo is None:
        return None
    if not close - timedelta(minutes=15) <= stamp <= close:
        return None
    bid, ask = float(tick.priceBid), float(tick.priceAsk)
    if (not 0 < bid <= ask or not math.isfinite(ask)
            or (ask - bid) > 0.25 * (ask + bid) / 2
            or not (tick.sizeBid > 0 and tick.sizeAsk > 0)):
        return None
    return dict(bid=bid, ask=ask, observed_at=stamp.astimezone(timezone.utc).isoformat())


def _fetch(provider, close, spot):
    from ib_async import Option
    from app.services.market_data.ibkr_cli_provider import ib_session

    if getattr(provider.profile, "mode", None) != "paper":
        return []
    # Two expiry brackets, three nearest strikes, both rights. No order API.
    contracts = []
    for expiry in _expiries(provider, close.date()):
        strikes = provider.option_strikes("GLD", expiry.isoformat())
        nearest = sorted({s for s in strikes if abs(s - spot) <= spot * 0.05},
                         key=lambda strike: (abs(strike - spot), strike))[:3]
        for strike in nearest:
            for right in ("C", "P"):
                contracts.append(Option("GLD", expiry.strftime("%Y%m%d"), strike, right,
                                        "SMART", "100", "USD", tradingClass="GLD"))
    if not contracts:
        return []
    wanted = {(c.lastTradeDateOrContractMonth, c.strike, c.right) for c in contracts}
    rows = []
    with ib_session(provider.profile, timeout=provider.timeout, readonly=True) as ib:
        ib.RequestTimeout = 4
        deadline = time.monotonic() + 12
        for c in ib.qualifyContracts(*contracts):
            key = (c.lastTradeDateOrContractMonth, c.strike, c.right)
            if (c.symbol != "GLD" or c.tradingClass != "GLD" or c.multiplier != "100"
                    or c.currency != "USD" or key not in wanted or not c.conId):
                continue
            if time.monotonic() >= deadline:
                break
            wanted.remove(key)
            ticks = ib.reqHistoricalTicks(c, "", close, 1, "BID_ASK", True, ignoreSize=True)
            quote = _closing_tick(ticks, close)
            if quote:
                expiry = datetime.strptime(key[0], "%Y%m%d").date().isoformat()
                rows.append(dict(quote, expiry=expiry, strike=float(c.strike), right=c.right))
    return rows


class ClosingChain:
    """One dated series of matched call/put pairs, never mixed with live snapshots."""
    name = "ibkr_historical_bid_ask"

    def __init__(self, rows, close, spot, retrieved):
        self.day = close.date()
        self.retrieved = retrieved
        self.pairs = {}
        candidates = {}
        for quote in rows:
            expiry, strike = quote["expiry"], quote["strike"]
            dte = (date.fromisoformat(expiry) - self.day).days
            if not 23 <= dte <= 37 or abs(strike - spot) > spot * 0.05:
                continue
            right = quote["right"]
            iv = implied_volatility((quote["bid"] + quote["ask"]) / 2, spot, strike,
                                    dte / 365, RISK_FREE_RATE, "call" if right == "C" else "put")
            if iv is not None and 0.05 <= iv <= 5:
                candidates.setdefault((expiry, strike), {})[right] = dict(quote, impliedVolatility=iv)
        for (expiry, strike), pair in candidates.items():
            if set(pair) == {"C", "P"}:
                self.pairs.setdefault(expiry, {})[strike] = pair

    def option_expirations(self, symbol):
        return [expiry for expiry, pairs in self.pairs.items() if len(pairs) >= 2] if symbol == "GLD" else []

    def option_strikes(self, symbol, expiry):
        return sorted(self.pairs[expiry])

    def option_chain(self, symbol, expiry, *, right, strikes):
        pairs = [self.pairs[expiry][s] for s in strikes]
        oldest = min(q["observed_at"] for pair in pairs for q in pair.values())
        return OptionChainFrame(symbol=symbol, expiry=expiry, source=self.name,
                                quote_source="historical_bid_ask", observed_at=oldest,
                                retrieved_at=self.retrieved,
                                calls=pd.DataFrame([p["C"] for p in pairs]),
                                puts=pd.DataFrame([p["P"] for p in pairs]))


def gld_closing_chain(primary, spot, metadata, *, disconnected=False):
    """Bound repeat requests across workers, including entitlement and connection failures."""
    if (getattr(primary, "name", None) != "ibkr" or metadata.get("stale")
            or not spot or not math.isfinite(spot) or spot <= 0):
        return None, "basis_unavailable"
    observed = pd.to_datetime(metadata.get("observed_at"), errors="coerce", utc=True)
    if pd.isna(observed):
        return None, "basis_unavailable"
    close = session_close(observed.date())
    now = datetime.now(timezone.utc)
    if close is None or not close <= now < close + timedelta(days=6):
        return None, "basis_unavailable"
    key = "gld-bid-ask:v1:" + close.date().isoformat()
    with response_refresh_lock(key, wait_timeout_seconds=2) as acquired:
        cached = load_response_snapshot(key)
        if cached and cached.is_fresh(86400 if cached.payload.get("rows") else 900):
            payload = cached.payload
        elif not acquired or disconnected:
            return None, "gateway_unavailable" if disconnected else "refresh_in_progress"
        else:
            # Reserve this session before issuing any requests so a timeout cannot
            # immediately trigger a new batch of historical data calls.
            payload = {"rows": [], "reason": "history_unavailable"}
            store_response_snapshot(key, payload)
            reservation = load_response_snapshot(key)
            if not reservation or not reservation.is_fresh(900):
                return None, "history_unavailable"
            try:
                rows = _fetch(primary, close, spot)
            except Exception:
                return None, "history_unavailable"
            payload = {"rows": rows, "retrieved": datetime.now(timezone.utc).isoformat()}
            if rows:
                trial = ClosingChain(rows, close, spot, payload["retrieved"])
                if trial.option_expirations("GLD"):
                    store_response_snapshot(key, payload)
                    return trial, None
            store_response_snapshot(key, {"rows": [], "reason": "insufficient_closing_pairs"})
            return None, "insufficient_closing_pairs"
    if not payload.get("rows"):
        return None, payload.get("reason", "history_unavailable")
    return ClosingChain(payload["rows"], close, spot, payload["retrieved"]), None
