"""Apply the hourly study's continuous measurements to a completed cash session."""
from functools import lru_cache
from urllib.parse import quote

import numpy as np
import pandas as pd
import requests
from session_calendar import EXCHANGES, calendar_for


def session_path(bars, opens, closes):
    starts = pd.date_range(opens, closes, freq="h", inclusive="left")
    # The chart API appends its latest quote at the close, after the final hourly bar.
    if len(bars) and bars.index[-1] == closes:
        quote_row = bars.iloc[-1]
        if quote_row.volume == 0 and quote_row[["open","high","low","close"]].nunique() == 1:
            bars = bars.iloc[:-1]
    if not bars.index.equals(starts):
        return None
    ohlc = bars[["open","high","low","close"]]
    if (not np.isfinite(ohlc).all().all() or ohlc.le(0).any().any()
            or (bars.high < ohlc.max(axis=1)).any() or (bars.low > ohlc.min(axis=1)).any()):
        return None
    spread = np.log(bars.high.max()/bars.low.min())
    if spread <= 0:
        return None
    ends = [min(start+pd.Timedelta(hours=1),closes) for start in starts]
    progress = [0., *[(end-opens)/(closes-opens) for end in ends]]
    prices = np.r_[bars.open.iloc[0],bars.close]
    return spread, np.interp(np.linspace(0,1,8),progress,np.log(prices/prices[0]))/spread


def hourly_bars(key, period):
    response = requests.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{quote(key,safe='')}",
                            params={"interval":"1h","range":period,"events":"splits","includePrePost":"false"},
                            headers={"User-Agent":"Mozilla/5.0"},timeout=(5,15))
    response.raise_for_status()
    raw = response.json()["chart"]["result"][0]
    meta = raw["meta"]
    if meta["symbol"] != key:
        raise ValueError("Unexpected intraday instrument")
    bars = pd.DataFrame(raw["indicators"]["quote"][0],index=pd.to_datetime(raw["timestamp"],unit="s",utc=True))
    return meta,bars,raw.get("events",{}).get("splits",{})


@lru_cache(maxsize=256)
def hourly_reading(key, bucket):
    now = pd.Timestamp.now(tz="UTC")
    meta,bars,events = hourly_bars(key,"3mo")
    if meta["instrumentType"] not in ("EQUITY","ETF") or meta["exchangeName"] not in EXCHANGES:
        return None
    cal = calendar_for(EXCHANGES[meta["exchangeName"]],now.year)
    local_dates = bars.index.tz_convert(meta["exchangeTimezoneName"]).date
    splits = {pd.Timestamp(event["date"],unit="s",tz="UTC").tz_convert(meta["exchangeTimezoneName"]).date()
              for event in events.values()}
    sessions = cal.sessions_in_range((now-pd.Timedelta(days=80)).date(),now.date())
    spans, latest, expected = [], None, None
    for session in sessions:
        opens,closes = cal.session_open(session),cal.session_close(session)
        if closes > now:
            continue
        expected = str(session.date())
        result = None if session.date() in splits else session_path(bars.loc[local_dates==session.date()],opens,closes)
        if result is not None and len(spans)>=20 and np.isfinite(spans[-20:]).all():
            spread,path = result
            detrended = path-path[-1]*np.linspace(0,1,8)
            signs = np.sign(detrended[1:-1])
            latest = dict(symbol=key,date=expected,efficiency=float(path[-1]),
                          crossings=int(np.count_nonzero(np.diff(signs[signs!=0]))),
                          big_move_time=float((np.argmax(np.abs(np.diff(path)))+.5)/7),
                          relative_range=float(spread/np.median(spans[-20:])),
                          detrended_path=detrended.tolist())
        spans.append(result[0] if result is not None else np.nan)
    return {"measurement":latest,"expected":expected,"source":"hourly"}
