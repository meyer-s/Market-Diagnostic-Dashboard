import unittest
import sqlite3
import numpy as np
import pandas as pd

from ticker_outlook import VERSION, canonical, relative_grid, schedule
from outlook import LEVELS, forecast, initialize, issue, settle, snapshot


class TickerForecastTest(unittest.TestCase):
    def test_reference_and_errors_use_only_realized_sessions_at_the_model_lag(self):
        size = 290
        idx = pd.bdate_range("2024-01-01", periods=size)
        frame = pd.DataFrame({"range": .013 + .004*np.sin(np.arange(size)*.11)},index=idx)
        frame["mean20"] = frame["range"].rolling(20).mean()
        frame.iloc[-7,0] = np.nan
        for lead in (1,2):
            _,quantiles,reference = forecast(frame,{},relative_grid,lead,True)
            ratios = (frame["range"]/frame["mean20"].shift(lead)).tail(252).dropna()
            np.testing.assert_allclose(quantiles, frame["mean20"].iloc[-1]*np.quantile(ratios,LEVELS))
            np.testing.assert_allclose(reference,frame["range"].dropna().tail(60))

    def test_calendar_cutoffs_and_aliases(self):
        now = pd.Timestamp("2026-11-26T03:00Z")
        _,origin,target,opens,closes,lead = schedule({"exchangeName":"NMS"},now)
        self.assertEqual((str(origin.date()),str(target.date()),closes.hour,lead),("2026-11-25","2026-11-27",18,1))
        _,_,target,opens,_,lead = schedule({"exchangeName":"CCC"},now)
        self.assertGreater(opens,now)
        self.assertEqual((target.day,lead),(27,2))
        self.assertEqual(canonical("DXY"),canonical("^DXY"))
        self.assertEqual(canonical("BRK/B"),"BRK-B")
        with self.assertRaises(ValueError):
            canonical("../SPY")

    def test_grading_and_repeat_issue_keep_each_instruments_original_range(self):
        idx = pd.bdate_range("2024-01-01", periods=300)
        for scale in (1.,3.):
            db=sqlite3.connect(":memory:")
            self.addCleanup(db.close)
            initialize(db)
            frame=pd.DataFrame({"range":.01*scale,"mean20":.01*scale,"close":100.0,
                                "liquidity":1.1,"vix_vix3m":1.04},index=idx)
            origin,target=idx[-2:]
            opens=target.tz_localize("UTC")+pd.Timedelta(hours=14)
            closes=opens+pd.Timedelta(hours=6)
            def save(now):
                issue(db,frame.iloc[:-1],origin,target,opens,closes,now,version=VERSION,
                      grid=relative_grid,features=["mean20"],observed_reference=True)
            save(opens)
            self.assertIsNone(snapshot(db,opens,VERSION)["latest"])
            save(opens-pd.Timedelta(hours=3))
            save(opens-pd.Timedelta(hours=2))
            settle(db,frame,closes+pd.Timedelta(hours=1))
            snap=snapshot(db,closes,VERSION)
            self.assertEqual(snap["tracking"]["issued"],1)
            self.assertEqual(snap["tracking"]["scored"],1)
            self.assertAlmostEqual(snap["latest"]["actual"],.01*scale)
            self.assertAlmostEqual(snap["latest"]["median"],.01*scale)
