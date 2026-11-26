"""Issue once before the SPY session opens, then grade after its completed close."""
import argparse
import fcntl
import json
import logging
import os
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path
from urllib.parse import quote

import exchange_calendars as xcals
import numpy as np
import pandas as pd
import requests

HERE = Path(__file__).resolve().parent
MODEL = json.loads((HERE / "model.json").read_text())
LEVELS = np.arange(1, 20) / 20
FEATURES = MODEL["features"]
VERSION = MODEL["version"]
DELAY = pd.Timedelta(minutes=45)
LOG = logging.getLogger("spy-outlook")


def encoded(value):
    return json.dumps(value, allow_nan=False, separators=(",", ":"))


def day(ts):
    return ts.date().isoformat()


def fetch(symbol, start, end, *, with_metadata=False):
    params = {"period1": int(start.timestamp()), "period2": int((end + pd.Timedelta(days=1)).timestamp()),
              "interval": "1d", "events": "history", "includeAdjustedClose": "true"}
    errors = []
    for host in ("query1", "query2"):
        try:
            r = requests.get(f"https://{host}.finance.yahoo.com/v8/finance/chart/{quote(symbol,safe='')}",
                             params=params, headers={"User-Agent": "Mozilla/5.0"}, timeout=(8,25))
            r.raise_for_status()
            chart = r.json()["chart"]["result"][0]
            if chart["meta"]["symbol"] != symbol:
                raise ValueError("Mismatched instrument")
            stamps = pd.to_datetime(chart["timestamp"], unit="s", utc=True).tz_convert(chart["meta"]["exchangeTimezoneName"]).tz_localize(None)
            dates = stamps.normalize()
            df = pd.DataFrame(chart["indicators"]["quote"][0], index=dates)
            if symbol == "SPY":
                df["adj"] = chart["indicators"]["adjclose"][0]["adjclose"]
            # Overnight instruments can append a live intraday tick to today's dated daily bar.
            if (with_metadata and len(stamps) > 1 and dates[-1] == dates[-2]
                    and stamps[-2] == dates[-2] and stamps[-1] > stamps[-2]):
                dates, df = dates[:-1], df.iloc[:-1]
            if not dates.is_monotonic_increasing or dates.has_duplicates:
                raise ValueError("Unexpected source dates")
            df = df.replace([np.inf, -np.inf], np.nan)
            return (df, chart["meta"]) if with_metadata else df
        except (TypeError, IndexError, KeyError, ValueError, requests.RequestException) as exc:
            errors.append(str(exc))
    raise RuntimeError(f"{symbol} daily history unavailable: {errors[-1]}")


def liquidity_multiple(bars):
    impact = np.log(bars.close).diff().abs() / (bars.close * bars.volume)
    smoothed = pd.concat([impact.rolling(h,min_periods=1).mean() for h in range(8,65)],axis=1)
    ema = smoothed.ewm(span=128,adjust=False,ignore_na=False).mean()
    return (smoothed / ema.where(ema>0)).mean(axis=1).where(impact.notna())


def market_frame(calendar, origin):
    start = pd.Timestamp("2009-01-01", tz="UTC")
    idx = calendar.sessions_in_range(start.tz_localize(None), origin)
    spy = fetch("SPY", start, origin).reindex(idx)
    good = (spy[["high","low","close","open","adj","volume"]].gt(0).all(axis=1)
            & spy.high.ge(spy[["open","close","low"]].max(axis=1))
            & spy.low.le(spy[["open","close","high"]].min(axis=1)))
    spy = spy.where(good)
    f = pd.DataFrame(index=idx)
    f["close"] = spy.close
    f["range"] = (spy.high-spy.low)/spy.close.shift()
    f["rv14"] = np.log(spy.adj).diff().rolling(14).std()*np.sqrt(252)
    f["liquidity"] = liquidity_multiple(spy)
    # Recent histories suffice for the 252 forecast errors. The longer SPY history
    # initializes the same liquidity carrier used by the research replay.
    index_start = origin - pd.Timedelta(days=510)
    closes = {}
    for sym in ("^VIX","^VIX9D","^VIX3M"):
        try:
            series = fetch(sym, index_start, origin).close.reindex(idx)
            closes[sym] = series.where(series>0)
        except RuntimeError:
            LOG.exception("Missing %s", sym)
            closes[sym] = pd.Series(np.nan,index=idx)
    f["vix9d_vix"] = closes["^VIX9D"] / closes["^VIX"]
    f["vix_vix3m"] = closes["^VIX"] / closes["^VIX3M"]
    return f


def raw_grid(frame):
    x = frame[FEATURES]
    z = (x - pd.Series(MODEL["center"])) / pd.Series(MODEL["scale"])
    columns = []
    for p in LEVELS:
        fit = MODEL["coefficients"][f"{p:.2f}"]
        weights = pd.Series(fit["coefficients_on_standardized_features"])
        columns.append(z[FEATURES].to_numpy() @ weights[FEATURES].to_numpy() + fit["intercept"])
    return np.maximum(0, np.sort(np.column_stack(columns),axis=1))


def forecast(frame, issued_history, grid=raw_grid, lead=1, observed_reference=False):
    # For each of the last 252 completed targets, compare the observed range
    # with the raw forecast from the preceding close. Prefer frozen live inputs.
    sample = frame.iloc[-(252 + lead):]
    if len(sample) != 252 + lead:
        raise ValueError("Insufficient calibration history")
    raw = grid(sample)
    actual = sample["range"].iloc[lead:].to_numpy(copy=True)
    previous = raw[:-lead].copy()
    for i, session in enumerate(sample.index[lead:]):
        historic = issued_history.get(day(session))
        if historic:
            previous[i] = historic[0]
            if historic[1] is not None:
                actual[i] = historic[1]
    ratios = actual[:,None] / np.where(previous>0,previous,np.nan)
    if not np.isfinite(raw[-1]).all() or np.isfinite(ratios).sum(axis=0).min()<200:
        raise ValueError("Incomplete origin or calibration inputs")
    ranges = sample["range"].tail(80).dropna() if observed_reference else sample["range"]
    reference = ranges.iloc[-60:].to_numpy()
    if len(reference) != 60 or not np.isfinite(reference).all():
        raise ValueError("Incomplete 60-session reference")
    scales = [np.nanquantile(ratios[:,j],p) for j,p in enumerate(LEVELS)]
    calibrated = np.sort(np.maximum(0,raw[-1]*scales))
    return raw[-1].tolist(),calibrated.tolist(),reference.tolist()


def crps(atoms, realized):
    a = np.asarray(atoms)
    return float(np.abs(a-realized).mean() - .5*np.abs(a[:,None]-a[None,:]).mean())


def initialize(db):
    db.executescript("""
    CREATE TABLE IF NOT EXISTS issued (
        target TEXT PRIMARY KEY, origin TEXT NOT NULL, issued_at TEXT NOT NULL, opens TEXT NOT NULL,
        closes TEXT NOT NULL, version TEXT NOT NULL, evidence TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settled (
        target TEXT PRIMARY KEY REFERENCES issued(target), checked_at TEXT NOT NULL, actual REAL NOT NULL,
        crps REAL NOT NULL, baseline_crps REAL NOT NULL, tail TEXT NOT NULL);
    """)


def settle(db, frame, now):
    for target,at_close,payload in db.execute("""SELECT i.target,i.closes,i.evidence FROM issued i
          LEFT JOIN settled s ON s.target=i.target WHERE s.target IS NULL""").fetchall():
        t = pd.Timestamp(target)
        if now < pd.Timestamp(at_close)+DELAY or t not in frame.index:
            continue
        value = frame.at[t,"range"]
        if not np.isfinite(value):
            continue
        doc = json.loads(payload)
        atoms = doc["quantiles"]
        side = "below" if value<atoms[1] else "above" if value>atoms[-2] else "inside"
        db.execute("INSERT OR IGNORE INTO settled VALUES (?,?,?,?,?,?)",
                   (target,now.isoformat(),float(value),crps(atoms,value),crps(doc["reference"],value),side))


def issue(db, frame, origin, target, opens, closes, now, clock=None, *,
          version=VERSION, grid=raw_grid, lead=1, features=FEATURES, extra=None, observed_reference=False):
    if now >= opens or frame.index[-1] != origin:
        return
    if db.execute("SELECT 1 FROM issued WHERE target=?",(day(target),)).fetchone():
        return
    history = {}
    for t,doc,actual in db.execute(
        "SELECT i.target,i.evidence,s.actual FROM issued i LEFT JOIN settled s USING(target) WHERE i.version=?",
        (version,)):
        saved = json.loads(doc)
        if saved.get("lead",1) == lead:
            history[t] = (saved["raw"],actual)
    raw,quantiles,reference = forecast(frame,history,grid=grid,lead=lead,observed_reference=observed_reference)
    row = frame.loc[origin]
    def optional(k):
        return float(row[k]) if np.isfinite(row[k]) else None
    doc = {"raw":raw,"quantiles":quantiles,"reference":reference,"close":float(row.close),
           "liquidity":optional("liquidity"),"vix_vix3m":optional("vix_vix3m"),
           "features":{k:float(row[k]) for k in features}, **(extra or {})}
    if clock is not None:
        now = clock()
        if now >= opens:
            return
    db.execute("INSERT OR IGNORE INTO issued VALUES (?,?,?,?,?,?,?)",
               (day(target),day(origin),now.isoformat(),opens.isoformat(),closes.isoformat(),version,encoded(doc)))


def snapshot(db, now, version=VERSION):
    records = []
    for target,origin,issued_at,opens,closes,version,doc,actual in db.execute("""
        SELECT i.target,i.origin,i.issued_at,i.opens,i.closes,i.version,i.evidence,s.actual
        FROM issued i LEFT JOIN settled s USING(target) WHERE i.version=? ORDER BY target DESC LIMIT 20""",(version,)):
        saved=json.loads(doc)
        q=saved["quantiles"]
        records.append(dict(target=target,origin=origin,issued_at=issued_at,opens=opens,closes=closes,
                            low=q[1],median=q[9],high=q[-2],close=saved["close"],actual=actual,
                            liquidity=saved["liquidity"],vix_vix3m=saved["vix_vix3m"],
                            **{k:saved[k] for k in ("unit","early_close","lead","vix_origin") if k in saved}))
    total,done,inside,above,below,score,reference = db.execute("""
        SELECT count(*),count(s.target),sum(s.tail='inside'),sum(s.tail='above'),sum(s.tail='below'),
               avg(s.crps),avg(s.baseline_crps)
        FROM issued i LEFT JOIN settled s USING(target) WHERE i.version=?""",(version,)).fetchone()
    return dict(version=version,checked_at=now.isoformat(),latest=records[0] if records else None,
                recent=records,tracking=dict(issued=total,scored=done,inside=inside or 0,above=above or 0,
                below=below or 0,mean_crps=score,baseline_crps=reference))


def publish(state, doc):
    public = state/"public"
    public.mkdir(exist_ok=True)
    with tempfile.NamedTemporaryFile("w",dir=public,delete=False) as f:
        f.write(encoded(doc)+"\n")
        temp = Path(f.name)
    temp.chmod(0o644)
    os.replace(temp,public/"spy-outlook.json")


def refresh(state):
    now=pd.Timestamp.now(tz="UTC")
    calendar=xcals.get_calendar("XNYS",start="2008-12-01",end=day(now+pd.Timedelta(days=40)))
    recent=calendar.sessions_in_range((now-pd.Timedelta(days=15)).date(),now.date())
    origin=next(s for s in reversed(recent) if calendar.session_close(s)+DELAY <= now)
    target=calendar.next_session(origin)
    with closing(sqlite3.connect(state/"ledger.sqlite3",timeout=30)) as db:
        db.execute("PRAGMA foreign_keys=ON")
        initialize(db)
        frame=market_frame(calendar,origin)
        db.execute("BEGIN IMMEDIATE")
        now=pd.Timestamp.now(tz="UTC")
        settle(db,frame,now)
        # Commit settled observations even when today's signal inputs are missing.
        try:
            issue(db,frame,origin,target,calendar.session_open(target),calendar.session_close(target),now,
                  clock=lambda: pd.Timestamp.now(tz="UTC"))
        except ValueError:
            db.commit()
            publish(state,snapshot(db,now))
            raise
        db.commit()
        doc=snapshot(db,now)
        publish(state,doc)
        print("Checked",now.isoformat(),"origin",day(origin),"target",day(target),doc["tracking"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--state",type=Path,required=True)
    state=parser.parse_args().state
    state.mkdir(parents=True,exist_ok=True)
    with (state/"refresh.lock").open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        refresh(state)
