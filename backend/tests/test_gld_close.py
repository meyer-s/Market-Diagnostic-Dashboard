from contextlib import contextmanager, nullcontext
from datetime import date, timedelta
from types import SimpleNamespace

from app.api import stock_projection as stock
from app.services import endpoint_response_cache as snapshots
from app.services.market_data import gld_close as gld, ibkr_cli_provider as broker


DAY = date(2026, 11, 27)
CLOSE = gld.session_close(DAY)
PRICE = {"observed_at": DAY.isoformat(), "stale": False}


def tick(stamp, **changes):
    values = dict(time=stamp, priceBid=2.99, priceAsk=3.01, sizeBid=10, sizeAsk=5)
    return SimpleNamespace(**{**values, **changes})


def test_exchange_close_and_timestamp_boundaries():
    assert CLOSE.hour == 18 and gld.session_close(date(2026, 11, 26)) is None
    assert gld._closing_tick([tick(CLOSE - timedelta(minutes=15))], CLOSE)
    for bad in (tick(CLOSE + timedelta(seconds=1)), tick(CLOSE - timedelta(minutes=16)),
                tick(CLOSE.replace(tzinfo=None)), tick(CLOSE, priceBid=4),
                tick(CLOSE, sizeAsk=0), tick(CLOSE, priceAsk=10), tick(CLOSE, priceAsk=float("nan"))):
        assert not gld._closing_tick([tick(CLOSE), bad], CLOSE)


def test_paper_ticks_reach_matched_iv_and_keep_retrieval_separate(monkeypatch):
    requests = []
    primary = SimpleNamespace(
        name="ibkr", profile=SimpleNamespace(mode="paper"), timeout=2,
        option_expirations=lambda symbol: ["2026-12-04", "2026-12-24", "2026-12-31", "2027-03-19"],
        option_strikes=lambda symbol, expiry: [90, 99, 100, 101, 110],
    )

    class IB:
        def qualifyContracts(self, *contracts):
            for i, contract in enumerate(contracts):
                contract.conId = i + 1
            return contracts

        def reqHistoricalTicks(self, contract, start, end, n, kind, rth, ignoreSize):
            assert (start, end, n, kind, rth, ignoreSize) == ("", CLOSE, 1, "BID_ASK", True, True)
            requests.append(contract.conId)
            return [tick(CLOSE - timedelta(seconds=contract.conId))]

    @contextmanager
    def session(profile, timeout, readonly):
        assert profile.mode == "paper" and readonly
        yield IB()

    monkeypatch.setattr(broker, "ib_session", session)
    rows = gld._fetch(primary, CLOSE, 100)
    assert len(set(requests)) == len(rows) == 12
    retrieved = (CLOSE + timedelta(days=1)).isoformat()
    chain = gld.ClosingChain(rows, CLOSE, 100, retrieved)
    old = CLOSE - timedelta(seconds=12)
    assert chain.option_expirations("GLD") == ["2026-12-24", "2026-12-31"]
    class Clock(stock.pd.Timestamp):
        @classmethod
        def now(cls, tz=None):
            return cls(CLOSE + timedelta(minutes=5))
    # Use the genuine clock for production. This replay fixes both the close and evaluation instant.
    monkeypatch.setattr(stock.pd, "Timestamp", Clock)
    metrics = stock.compute_optionality_metrics(chain, "GLD", 100, 22, valuation_date=DAY)
    result = stock._apply_underlying_basis_quality(metrics, price=100, price_metadata=PRICE)
    assert result["mispricing_usable"] and result["iv30_method"] == "total_variance_interpolation"
    assert result["observed_at"] == old.isoformat() and result["retrieved_at"] == retrieved
    assert result["sample_counts"]["iv30"] == 12
    incomplete = gld.ClosingChain([r for r in rows if r["right"] == "P"], CLOSE, 100, retrieved)
    assert incomplete.option_expirations("GLD") == []
    primary.profile.mode = "live"
    assert gld._fetch(primary, CLOSE, 100) == []


def test_ib_snapshot_has_no_market_clock(monkeypatch):
    provider = broker.IbkrCliProvider.__new__(broker.IbkrCliProvider)
    provider._cache = broker.TtlCache()
    provider._symbol_cache = {}
    provider.quote_ttl = 10
    provider.max_strikes = 3
    monkeypatch.setattr(provider, "_get_option_quotes_with_fallback", lambda **kwargs: {"rows": []})
    for _ in range(2):
        chain = provider.option_chain("GLD", "2027-01-15", strikes=[100])
        assert chain.retrieved_at and chain.observed_at is None


def test_trade_and_retrieval_are_insufficient_even_with_usable_flag(monkeypatch):
    saved = {}
    monkeypatch.setattr(snapshots, "store_response_snapshot", lambda k, v: saved.update(v))
    stock._save_gld_quality({"mispricing_usable": True, "underlying_basis_usable": True,
                             "latest_contract_trade_at": CLOSE.isoformat(),
                             "retrieved_at": CLOSE.isoformat(), "closing_quote_issue": "gateway_unavailable"})
    assert saved["status"] == "unusable" and saved["observed_at"] is None
    assert saved["missing_time"] and saved["retrieved_at"] == CLOSE.isoformat()
    assert saved["closing_quote_issue"] == "gateway_unavailable"


def test_disconnected_gateway_never_uses_download_time_or_opens_session(monkeypatch):
    class Clock(gld.datetime):
        @classmethod
        def now(cls, tz=None):
            return CLOSE + timedelta(minutes=1)

    monkeypatch.setattr(gld, "datetime", Clock)
    monkeypatch.setattr(gld, "load_response_snapshot", lambda key: None)
    monkeypatch.setattr(gld, "response_refresh_lock", lambda *a, **kw: nullcontext(True))
    monkeypatch.setattr(gld, "_fetch", lambda *a: (_ for _ in ()).throw(AssertionError()))
    primary = SimpleNamespace(name="ibkr")
    assert gld.gld_closing_chain(primary, 100, PRICE, disconnected=True) == (None, "gateway_unavailable")
    assert gld.gld_closing_chain(primary, 100, {**PRICE, "stale": True}) == (None, "basis_unavailable")
