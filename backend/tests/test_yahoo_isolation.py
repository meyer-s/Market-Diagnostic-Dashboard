"""No network. Exercise the pinned yfinance implementation with controlled closes."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import time

import pandas as pd
import yfinance as yf

from app.services.ingestion.yahoo_client import YahooClient


def test_concurrent_histories_keep_the_requested_close(monkeypatch):
    prices = {"CL=F": 77.25, "BZ=F": 84.95, "NG=F": 2.71, "HO=F": 3.04, "RB=F": 2.32, "ZL=F": 59.32}
    together = Barrier(len(prices), timeout=5)

    def history(self, **kwargs):
        together.wait()
        # Stagger returns to expose shared result storage even on a single CPU.
        time.sleep(0.018 * list(prices).index(self.ticker))
        return pd.DataFrame(
            {"Close": [prices[self.ticker]]},
            index=pd.DatetimeIndex(["2026-12-29"], name="Date", tz="America/New_York"),
        )

    monkeypatch.setattr(yf.Ticker, "history", history)

    def read(symbol):
        try:
            return YahooClient().fetch_series(symbol, start_date="2026-12-28")[0]["value"]
        except Exception as exc:
            return type(exc).__name__

    with ThreadPoolExecutor(len(prices)) as pool:
        results = [list(pool.map(read, prices)) for _ in range(10)]
    wrong = [(s, v) for run in results for s, v in zip(prices, run) if v != prices[s]]
    assert not wrong, f"{len(wrong)}/60 wrong or failed, examples {wrong[:6]}"


def test_batch_downloads_share_one_lock_and_validate_both_column_orders(monkeypatch):
    from app.services.ingestion.yahoo_client import download_batch

    starts = Barrier(2, timeout=5)
    active = []
    overlaps = []

    def download(*, tickers, group_by):
        active.append(tickers)
        if len(active) > 1:
            overlaps.append(tickers)
        time.sleep(0.04)
        columns = pd.MultiIndex.from_product([tickers.split(), ["Close"]])
        active.remove(tickers)
        return pd.DataFrame([[1.0, 2.0]], columns=columns if group_by == "ticker" else columns.swaplevel())

    def request(tickers, group):
        starts.wait()
        return download_batch(tickers=tickers, group_by=group)

    monkeypatch.setattr(yf, "download", download)
    with ThreadPoolExecutor(2) as pool:
        left = pool.submit(request, "CL=F HO=F", "ticker")
        right = pool.submit(request, "SPY RSP", "column")
        assert left.result()["CL=F"]["Close"].iloc[0] == 1.0
        assert right.result()["Close"]["RSP"].iloc[0] == 2.0
    assert not overlaps


def test_foreign_ticker_is_never_relabelled(monkeypatch):
    import pytest
    from app.services.ingestion.yahoo_client import YahooClientError, download_batch

    frame = pd.DataFrame([[77.2]], columns=pd.MultiIndex.from_tuples([("Close", "CL=F")]))
    monkeypatch.setattr(yf.Ticker, "history", lambda *args, **kwargs: frame)
    monkeypatch.setattr(yf, "download", lambda **kwargs: frame)
    with pytest.raises(YahooClientError, match="ticker columns"):
        YahooClient().fetch_series("NG=F")
    with pytest.raises(YahooClientError, match="ticker columns"):
        download_batch(tickers="NG=F BZ=F")


def test_no_application_caller_bypasses_batch_lock():
    import ast
    from pathlib import Path
    from app.services.ingestion import yahoo_client

    root = Path(yahoo_client.__file__).resolve().parents[2]
    callers = []
    for path in root.rglob("*.py"):
        if "yf.download(" not in path.read_text(encoding="utf-8"):
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8-sig"))):
            if isinstance(node, ast.Call) and ast.unparse(node.func) == "yf.download":
                callers.append(path)
    assert callers == [Path(yahoo_client.__file__).resolve()]
