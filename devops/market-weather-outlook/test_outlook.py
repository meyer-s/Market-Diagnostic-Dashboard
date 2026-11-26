"""Ledger and calibration regressions, using artificial market sessions."""
import json
import sqlite3
import unittest
import numpy as np
import pandas as pd
from outlook import forecast, raw_grid, LEVELS, initialize, issue, settle, snapshot, crps


class ForwardLedgerTest(unittest.TestCase):
    def setUp(self):
        self.idx = pd.bdate_range("2022-03-01",periods=257)
        i = np.arange(len(self.idx))
        self.frame = pd.DataFrame({"range":.012+.004*np.sin(i*.1),"rv14":.15+.01*np.cos(i*.12),
                                   "vix9d_vix":.96+.05*np.sin(i*.2),"vix_vix3m":.98,
                                   "liquidity":1.3,"close":400.0}, index=self.idx)
        self.origin,self.target = self.idx[-2:]
        self.opens=self.target.tz_localize("UTC")+pd.Timedelta(hours=14,minutes=30)
        self.closes=self.opens+pd.Timedelta(hours=6,minutes=30)
        self.db=sqlite3.connect(":memory:")
        initialize(self.db)

    def tearDown(self):
        self.db.close()

    def save(self, stamp, frame=None, clock=None):
        issue(self.db, self.frame.iloc[:-1] if frame is None else frame, self.origin,
              self.target,self.opens,self.closes,stamp,clock)

    def test_no_late_issue_and_no_duplicate_or_regrading(self):
        self.save(self.opens)
        self.save(self.opens-pd.Timedelta(seconds=1),clock=lambda:self.opens)
        self.assertEqual(self.db.execute("select count(*) from issued").fetchone()[0],0)
        self.save(self.opens-pd.Timedelta(hours=4))
        first=self.db.execute("select issued_at,evidence from issued").fetchone()
        different=self.frame.iloc[:-1].copy()
        different.iloc[-1,0]=.04
        self.save(self.opens-pd.Timedelta(hours=1),different)
        self.assertEqual(first,self.db.execute("select issued_at,evidence from issued").fetchone())
        settle(self.db,self.frame,self.closes)
        self.assertEqual(snapshot(self.db,self.closes)["tracking"]["scored"],0)
        settle(self.db,self.frame,self.closes+pd.Timedelta(hours=1))
        actual=self.frame.at[self.target,"range"]
        self.frame.at[self.target,"range"]=0.25
        settle(self.db,self.frame,self.closes+pd.Timedelta(days=1))
        doc=snapshot(self.db,self.closes)
        self.assertEqual(doc["latest"]["actual"],actual)
        self.assertEqual(doc["tracking"]["scored"],1)
        self.assertAlmostEqual(doc["tracking"]["mean_crps"],crps(json.loads(first[1])["quantiles"],actual))

    def test_calibration_alignment_and_missing_input(self):
        hist=self.frame.iloc[:-1]
        raw,cal,baseline=forecast(hist,{})
        atoms=raw_grid(hist)
        dates=hist.index
        errors=[hist.at[dates[i],"range"]/atoms[i-1] for i in range(len(hist)-252,len(hist))]
        factors=[np.quantile(np.array(errors)[:,j],p) for j,p in enumerate(LEVELS)]
        np.testing.assert_allclose(cal,sorted(atoms[-1]*factors))
        np.testing.assert_allclose(raw,atoms[-1])
        np.testing.assert_allclose(baseline,hist["range"].tail(60))
        unknown=hist.copy()
        unknown.loc[self.origin,"vix9d_vix"]=np.nan
        with self.assertRaises(ValueError):
            self.save(self.opens-pd.Timedelta(hours=3),unknown)


if __name__=="__main__":
    unittest.main()
