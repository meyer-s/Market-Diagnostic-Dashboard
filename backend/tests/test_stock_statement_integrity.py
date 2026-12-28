from datetime import datetime, timezone
from types import SimpleNamespace

import pandas as pd
import pytest

from app.api import stock_projection as api
from app.services import stock_statements as filings
from app.services import narrative_analysis as news


def test_diluted_eps_never_subtracted_and_facts_respect_availability():
    def fact(end, val, filed, form="10-Q"):
        return dict(start="2025-01-01", end=end, val=val, filed=filed, form=form, accn=filed)

    rows = [fact("2025-03-31", 10, "2025-05-01"), fact("2025-06-30", 28, "2025-08-01"),
            fact("2025-09-30", 60, "2025-10-29"), fact("2025-12-31", 90, "2026-02-02", "10-K"),
            fact("2025-03-31", 99, "2026-06-30")]
    data = {"facts": {"us-gaap": {
        "Revenues": {"units": {"USD": rows, "TWD": [rows[-1]]}},
        "EarningsPerShareDiluted": {"units": {"USD/shares": rows}},
    }}}
    out = filings.extract_facts(data, "2026-02-03")
    assert [r["value"] for r in out["revenue"]] == [10, 18, 32, 30]
    assert [r["value"] for r in out["eps"]] == [10]
    assert out["eps_annual"][0]["value"] == 90


def test_unverified_ticker_never_uses_previous_owners_facts(monkeypatch):
    monkeypatch.setattr(filings, "_get", lambda path: {"tickers": ["OTHER"]})
    assert filings._filings("TEST", 123456, "2026-12-28", 15) == {}


def test_release_date_listing_and_split_control_per_share_basis():
    def lookup(when, split=None):
        return filings.statements("TSM", datetime.fromisoformat(when), domestic=False, last_split=split)["eps"]
    assert len(lookup("2026-10-14")) == 3
    assert sum(p["value"] for p in lookup("2026-10-16")) == pytest.approx(15.54)
    assert lookup("2026-12-28", "2026-11-01") == []


def test_dated_adr_earnings_do_not_mix_taiwan_dollars_with_usd(monkeypatch):
    class Fixed(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 12, 9, tzinfo=tz)
    monkeypatch.setattr(api, "datetime", Fixed)
    dates = pd.to_datetime(["2025-12-31", "2026-03-31", "2026-06-30", "2026-09-30"])
    stock = SimpleNamespace(
        ticker="TSM", info={"currency": "USD", "financialCurrency": "TWD", "sharesOutstanding": 5e9},
        quarterly_balance_sheet=pd.DataFrame([[25e9]*4], index=["Ordinary Shares Number"], columns=dates),
        quarterly_financials=pd.DataFrame([[25]*4], index=["Diluted EPS"], columns=dates),
        quarterly_cashflow=pd.DataFrame([[1e10]*4], index=["Free Cash Flow"], columns=dates),
    )
    prices = pd.DataFrame({"Close": [456.19, 337.64]}, index=pd.to_datetime(["2026-09-30", "2026-12-08"]))
    result = api.compute_fundamentals(stock, prices)
    snap = result["snapshot"]
    assert snap["eps_ttm"]["value"] == 15.54
    assert snap["pe_ratio"]["value"] == pytest.approx(21.7272)
    assert snap["free_cash_flow_ttm"]["value"] is None
    assert result["market_cap"]["series"][-1]["value"] == pytest.approx(456.19 * 5e9)
    assert snap["market_cap"]["value"] == pytest.approx(337.64 * 5e9)


def test_period_end_shares_and_undated_announcements_never_generate_eps():
    dates = pd.to_datetime(["2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31"])
    stock = SimpleNamespace(
        info={"sharesOutstanding": 500},
        quarterly_financials=pd.DataFrame([[50]*4], index=["Net Income"], columns=dates),
        quarterly_balance_sheet=pd.DataFrame([[1000]*4], index=["Ordinary Shares Number"], columns=dates),
        get_shares_full=lambda **kw: pd.Series([1000], index=dates[-1:]),
    )
    out = api.compute_fundamentals(stock, pd.DataFrame({"Close": [100]*4}, index=dates))
    assert out["eps"]["series"] == []
    assert out["snapshot"]["pe_ratio"]["value"] is None
    assert out["snapshot"]["market_cap"]["value"] == 100000
    assert "eps" not in api.compute_fundamentals(SimpleNamespace(info={"quoteType":"ETF"}), pd.DataFrame())


def test_stale_and_tiny_earnings_do_not_create_cap():
    stock = SimpleNamespace(info={"trailingEps": 0.12, "mostRecentQuarter": 1793404800})
    result = api.compute_fundamentals(stock, pd.DataFrame({"Close":[259.64]}, index=[pd.Timestamp("2026-12-24")]))
    assert result["snapshot"]["eps_ttm"]["value"] == 0.12
    assert result["snapshot"]["pe_ratio"]["value"] is None
    result["pe_ratio"]["series"] = [{"date":"2025-12-31","value":4500}]
    assert api._compute_projection_targets(259.64, 291.70, 21, fundamentals=result)["trade_target"] == 291.70
    assert not filings.current_period("2026-07-31", "2026-10-31", "2026-12-24")


def test_roe_requires_both_positive_parent_equity_endpoints_and_actual_fiscal_dates():
    income = [{"value": -10, "date": d} for d in ["2025-12-31", "2026-04-03", "2026-07-03", "2026-10-02"]]
    eq = [{"value":100,"date":"2025-09-26"},{"value":100,"date":"2026-10-02"}]
    assert api._ttm_roe_snapshot(income, eq)["value"] == -40
    eq[0]["value"] = -1
    assert api._ttm_roe_snapshot(income, eq)["value"] is None
    assert not api._annual_roe_series(income[-1:], eq)


@pytest.mark.parametrize("field", ["Volume", "Low", "Adjusted Close"])
def test_old_input_revisions_invalidate_analysis(field):
    df = pd.DataFrame({"Close":[10,12], "Adjusted Close":[10,12], "Volume":[20,30], "Low":[9,10]},
                      index=pd.date_range("2026-11-03", periods=2))
    changed = df.copy()
    changed.loc[df.index[0],field] -= 1
    before = api._analysis_input_fingerprint(df,df)
    assert before != api._analysis_input_fingerprint(changed,df)
    assert before != api._analysis_input_fingerprint(df,changed)


@pytest.mark.parametrize("timestamp", [None, "2026-12-24T15:30:00Z", "2026-12-28T20:59:00Z"])
def test_close_basis_rejects_untimed_intraday_or_other_session_quotes(timestamp):
    x = api._apply_underlying_basis_quality(
        {"avg_edr":72.3, "observed_at":timestamp, "mispricing_usable":True},
        price=292.91, price_metadata={"observed_at":"2026-12-24T00:00:00Z"})
    assert not x["underlying_basis_usable"] and not x["mispricing_usable"]
    assert not x["component_usable"]["avg_edr"] and not x["component_usable"]["iv30"]


def test_ticker_landing_pages_and_regulatory_terms():
    assert news._canonical_url("https://seekingalpha.com/symbol/ABCD/news?source=feed") == ""
    assert news._canonical_url("https://example.com/story/123") == "example.com/story/123"
    assert "legal_regulatory" not in news._topics("New security service")
    assert "legal_regulatory" in news._topics("SEC issues statement")
    assert news._headline_direction("Stock is a Strong Buy") > 0
    assert news._headline_direction("Not a Strong Buy") == 0
    assert news._headline_direction("Stock is a Strong Sell") < 0


def test_utc_news_times():
    from app.utils.response_helpers import _news_time
    assert _news_time(datetime(2026,12,28,14,22,42)) == "2026-12-28T14:22:42+00:00"
    assert _news_time(datetime(2026,12,28,tzinfo=timezone.utc)).endswith("+00:00")
    assert _news_time(None) is None
