"""Isolated per-symbol Yahoo histories and serialized multi-symbol downloads."""

from itertools import combinations
from threading import Lock
from typing import List, Optional

import pandas as pd
import yfinance as yf

from app.services.ingestion.retry import ProviderRequestError, retry_sync

_BATCH_LOCK = Lock()


class YahooClientError(Exception):
    pass


def symbol_history(ticker: str, *, auto_adjust: bool,
                   contract_identity: tuple[str, str] | None = None, **kwargs) -> pd.DataFrame:
    """Keep daily session dates and intraday timezone information intact."""
    symbol = ticker.strip().upper()
    provider = yf.Ticker(symbol)
    frame = provider.history(auto_adjust=auto_adjust, actions=False, **kwargs)
    if frame is None or frame.empty:
        return pd.DataFrame()

    # yfinance 0.2.61's public history_metadata may fetch *another* series.
    # Check only the metadata attached to this request, when present.
    metadata = getattr(getattr(provider, "_price_history", None), "_history_metadata", None)
    reported = metadata.get("symbol") if isinstance(metadata, dict) else None
    if contract_identity is not None:
        exchange, name = contract_identity
        if (not isinstance(metadata, dict) or reported != symbol
                or metadata.get("exchangeName") != exchange or metadata.get("currency") != "USD"
                or metadata.get("instrumentType") != "FUTURE"
                or not str(metadata.get("shortName")).startswith(name)):
            raise YahooClientError(f"Unverified futures identity for {symbol}")
    if reported and reported.upper() != symbol:
        raise YahooClientError(f"Yahoo returned {reported} for {symbol}")
    if isinstance(frame.columns, pd.MultiIndex):
        if frame.columns.nlevels != 2 or set(frame.columns.get_level_values(1)) != {symbol}:
            raise YahooClientError(f"Unexpected Yahoo ticker columns for {symbol}")
        frame = frame.droplevel(1, axis=1)
    if frame.columns.has_duplicates or "Close" not in frame:
        raise YahooClientError(f"Ambiguous Yahoo price columns for {symbol}")
    return frame


def download_batch(*, tickers: str | list[str], **kwargs) -> pd.DataFrame:
    """yf.download resets process-wide results even with threads=False."""
    names = tickers.replace(",", " ").split() if isinstance(tickers, str) else tickers
    expected = {name.upper() for name in names}
    with _BATCH_LOCK:
        frame = yf.download(tickers=tickers, **kwargs)
    if frame is None or frame.empty:
        return pd.DataFrame()
    level = 0 if kwargs.get("group_by") == "ticker" else 1
    if (
        not isinstance(frame.columns, pd.MultiIndex)
        or frame.columns.nlevels != 2
        or frame.columns.has_duplicates
        or set(frame.columns.get_level_values(level)) != expected
    ):
        raise YahooClientError("Yahoo batch returned unexpected ticker columns")
    return frame


def duplicate_histories(series_map: dict[str, pd.Series]) -> set[str]:
    """Compare observed closes by date, allowing for an updating last trade."""
    duplicates: set[str] = set()
    for left, right in combinations(series_map, 2):
        pair = pd.concat([series_map[left], series_map[right]], axis=1, join="inner").tail(21)
        if len(pair) >= 11 and pair.iloc[:-1, 0].equals(pair.iloc[:-1, 1]):
            duplicates.update((left, right))
    return duplicates


class YahooClient:
    def fetch_series(
        self,
        ticker: str,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        interval: str = "1d"
    ) -> List[dict]:
        """Fetch adjusted closing values by exchange session date."""

        def _download() -> pd.DataFrame:
            df = symbol_history(
                ticker,
                start=start_date,
                end=end_date,
                interval=interval,
                period="max",
                auto_adjust=True,
            )
            if df is None or len(df) == 0:
                raise ProviderRequestError(
                    source="yahoo",
                    identifier=ticker,
                    message=f"No data returned for ticker {ticker}",
                )
            return df

        try:
            df = retry_sync(_download)
        except YahooClientError:
            raise
        except Exception as exc:
            raise YahooClientError(f"Yahoo history unavailable for {ticker}") from exc

        return [
            {
                "date": pd.Timestamp(stamp).strftime("%Y-%m-%d"),
                "value": float(value) if pd.notna(value) else None,
                "source": "yahoo",
                "ticker": ticker,
            }
            for stamp, value in df["Close"].items()
        ]
