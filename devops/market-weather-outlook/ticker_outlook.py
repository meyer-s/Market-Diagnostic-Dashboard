"""Per-instrument session forecasts, using the existing immutable issue/settlement ledger."""
import json
import logging
import os
import re
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from functools import lru_cache
from pathlib import Path
from urllib.parse import parse_qs, quote
import time

from session_calendar import CoverageError, schedule, calendar_for
import numpy as np
import pandas as pd
import requests
from day_shapes import hourly_bars, hourly_reading

from outlook import DELAY, LEVELS, day, encoded, fetch, initialize, issue, liquidity_multiple, settle, snapshot

STATE = Path(os.environ.get("OUTLOOK_STATE", "/var/lib/market-weather-outlook"))
VERSION = "ticker-range-relative20-cal252-v1"
SYMBOL = re.compile(r"[A-Z0-9^][A-Z0-9.^=/\-]{0,19}")
def canonical(symbol):
    if not SYMBOL.fullmatch(symbol):
        raise CoverageError("Unsupported ticker format.")
    if symbol in ("DXY", "^DXY", "DX-Y.NYB"):
        return "DX-Y.NYB"
    return symbol.replace("/", "-")


def relative_grid(frame):
    return np.repeat(frame[["mean20"]].to_numpy(), len(LEVELS), axis=1)


def ticker_frame(bars, cal, origin):
    if bars.empty or bars.index[0] > origin:
        raise CoverageError("Waiting for the provider's completed origin session.")
    idx = cal.sessions_in_range(bars.index[0], origin)
    bars = bars.reindex(idx)
    good = (bars[["open","high","low","close"]].gt(0).all(axis=1)
            & bars.high.ge(bars[["open","close","low"]].max(axis=1))
            & bars.low.le(bars[["open","close","high"]].min(axis=1)))
    bars = bars.where(good)
    frame = pd.DataFrame(index=idx)
    frame["close"] = bars.close
    frame["range"] = (bars.high-bars.low)/bars.close.shift()
    # Use observed session ranges, while keeping each forecast error aligned by exchange session.
    observed = frame["range"].dropna().rolling(20).mean()
    frame["mean20"] = observed.reindex(idx).where(frame["range"].rolling(27,min_periods=20).count() >= 20)
    frame["liquidity"] = liquidity_multiple(bars.assign(volume=bars.volume.where(bars.volume>0)))
    frame["vix_vix3m"] = np.nan
    return frame


def market_context(state, origin):
    try:
        spy = json.loads((state/"public/spy-outlook.json").read_text())
        for record in spy["recent"]:
            age = (origin-pd.Timestamp(record["origin"])).days
            if 0 <= age <= 7 and record["vix_vix3m"] is not None:
                return record["vix_vix3m"], record["origin"]
    except (FileNotFoundError, KeyError, ValueError):
        pass
    return np.nan, None


def cache_key(symbol):
    return quote(symbol, safe="")


def read_ticker(symbol, state=STATE, *, force=False):
    key = canonical(symbol)
    if key == "SPY":
        return dict(json.loads((state/"public/spy-outlook.json").read_text()),symbol=symbol)
    directory = state/"tickers"
    directory.mkdir(exist_ok=True)
    path = directory/(cache_key(key)+".sqlite3")
    now = pd.Timestamp.now(tz="UTC")
    cached = None
    if path.exists():
        with closing(sqlite3.connect(path,timeout=10)) as db:
            db.execute("CREATE TABLE IF NOT EXISTS publication (id INTEGER PRIMARY KEY, body TEXT NOT NULL)")
            row = db.execute("SELECT body FROM publication WHERE id=1").fetchone()
        if row:
            doc = json.loads(row[0])
            cached = doc
            if not force and now < pd.Timestamp(doc.get("next_check",doc["checked_at"])):
                return dict(doc,symbol=symbol)
    try:
        bars,meta = fetch(key,now-pd.Timedelta(days=1050),now,with_metadata=True)
        cal,origin,target,opens,closes,lead = schedule(meta,now)
        hourly_origin = False
        if meta["instrumentType"] == "CRYPTOCURRENCY" and (origin not in bars.index or pd.isna(bars.at[origin,"close"])):
            _,hours,_ = hourly_bars(key,"5d")
            start = origin.tz_localize("UTC")
            daily = hours.loc[(hours.index >= start) & (hours.index < start+pd.Timedelta(days=1))]
            prices = daily[["open","high","low","close"]]
            if (daily.index.equals(pd.date_range(start,periods=24,freq="h"))
                    and np.isfinite(prices).all().all() and prices.gt(0).all().all()
                    and daily.high.ge(prices.max(axis=1)).all() and daily.low.le(prices.min(axis=1)).all()):
                bars.loc[origin,["open","high","low","close","volume"]] = [
                    daily.open.iloc[0],daily.high.max(),daily.low.min(),daily.close.iloc[-1],np.nan]
                bars.sort_index(inplace=True)
                hourly_origin = True
        frame = ticker_frame(bars,cal,origin)
    except (RuntimeError,CoverageError):
        if cached:
            return dict(cached,symbol=symbol,message="Daily inputs are unavailable on this refresh.")
        raise
    ratio,vix_date = market_context(state,origin)
    frame.loc[origin,"vix_vix3m"] = ratio
    unit = "points" if meta["instrumentType"] == "INDEX" else meta.get("currency") or "price units"
    with closing(sqlite3.connect(path, timeout=30)) as db:
        initialize(db)
        db.execute("CREATE TABLE IF NOT EXISTS publication (id INTEGER PRIMARY KEY, body TEXT NOT NULL)")
        db.execute("BEGIN IMMEDIATE")
        now = pd.Timestamp.now(tz="UTC")
        settle(db,frame,now)
        message = None
        try:
            if not np.isfinite(frame.at[origin,"range"]):
                raise ValueError("Waiting for the completed origin range and prior close")
            issue(db,frame,origin,target,opens,closes,now,clock=lambda:pd.Timestamp.now(tz="UTC"),
                  grid=relative_grid,features=["mean20"],version=VERSION,lead=lead,observed_reference=True,
                  extra={"unit":unit,"early_close":target in cal.early_closes,"lead":lead,"vix_origin":vix_date,
                         "origin_source":"24 complete hourly bars" if hourly_origin else "daily bars"})
        except ValueError as exc:
            message = f"Forecast unavailable for this session. {exc}."
        doc = snapshot(db,now,VERSION)
        if not doc["latest"] and not message:
            message = "The target session has opened. Tracking will begin with the next eligible pre-open issue."
        next_check = now+pd.Timedelta(minutes=15)
        if doc["latest"] and doc["latest"]["target"] == day(target):
            next_close = cal.session_close(cal.next_session(origin))
            next_check = min(next_check+pd.Timedelta(hours=24), next_close+DELAY)
            if lead == 1 and (meta["instrumentType"] in ("FUTURE", "CURRENCY", "CRYPTOCURRENCY") or key == "DX-Y.NYB"):
                next_check = min(next_check, opens+pd.Timedelta(minutes=1))
        doc.update(symbol=key,message=message,next_check=next_check.isoformat())
        db.execute("INSERT OR REPLACE INTO publication VALUES (1,?)",(encoded(doc),))
        db.commit()
    return dict(doc,symbol=symbol)


@lru_cache(maxsize=1)
def shape_publication(path, modified):
    data = json.loads(path.read_text())
    fields = ("symbol","date","efficiency","crossings","big_move_time","relative_range","detrended_path")
    return data["expected_session_date"], {
        row["symbol"]: {k:row[k] for k in fields} for row in data["measurements"]
    }


def observed_shape(symbol):
    key = canonical(symbol)
    path = Path("/var/www/market-day-shapes/variants-v0.2.json")
    expected, readings = shape_publication(path,path.stat().st_mtime_ns)
    row = readings.get(key)
    now = pd.Timestamp.now(tz="UTC")
    if row:
        cal = calendar_for("XNYS",now.year)
        days = cal.sessions_in_range((now-pd.Timedelta(days=14)).date(),now.date())
        expected = day(next(s for s in reversed(days) if cal.session_close(s)<=now))
    if not row or row["date"] < expected:
        try:
            live = hourly_reading(key,int(time.time()//900))
        except (requests.RequestException,KeyError,ValueError,IndexError,TypeError):
            if not row:
                raise
            live = None
        if live and (not row or (live["measurement"] and live["measurement"]["date"] > row["date"])):
            return dict(live,symbol=symbol)
    return {"symbol":symbol,"expected":expected,"measurement":row,"source":"study"}


def application(environ, start_response):
    args = parse_qs(environ.get("QUERY_STRING",""))
    symbol = args.get("symbol",[""])[0].strip().upper()
    try:
        doc = observed_shape(symbol) if environ.get("PATH_INFO") == "/market-weather-data/day-shape" else read_ticker(symbol)
        status = "200 OK"
    except CoverageError as exc:
        doc, status = {"symbol":symbol,"message":str(exc)}, "422 Unprocessable Entity"
    except (RuntimeError, ValueError, OSError, IndexError, TypeError, KeyError, requests.RequestException, sqlite3.Error):
        logging.exception("Outlook fetch failed for %r",symbol)
        doc, status = {"symbol":symbol,"message":"The daily history needed for this outlook is unavailable."}, "503 Service Unavailable"
    body = encoded(doc).encode()
    start_response(status,[("Content-Type","application/json"),("Cache-Control","no-store"),("Content-Length",str(len(body)))])
    return [body]


def refresh_registered():
    from urllib.parse import unquote
    def refresh(path):
        try:
            read_ticker(unquote(path.stem))
        except Exception:
            logging.exception("Could not refresh %s",path.stem)
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(refresh,sorted((STATE/"tickers").glob("*.sqlite3"))))


if __name__ == "__main__":
    refresh_registered()
