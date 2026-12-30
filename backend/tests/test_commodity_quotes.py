from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pandas as pd
import pytest

from app.services import agriculture_index as ag, commodity_quotes as quotes
from app.services import system_overview_inputs as inputs
from app.services.ingestion import yahoo_client as yahoo

DAY = date(2026, 12, 30)
NOW = datetime(2026, 12, 30, 20, tzinfo=timezone.utc)
PINE = "SYPF27.CME"


def bars():
    index = pd.to_datetime(["2026-12-28T16:00Z", "2026-12-28T19:00Z", "2026-12-30T17:00Z"])
    return pd.DataFrame({"Open": [430, 433, 427], "Close": [430, 432, 427], "Low": 421,
                         "High": 435, "Volume": [1, 4, 0]}, index=index)


def test_dated_delivery_roll_does_not_splice_markets():
    assert quotes.delivery("SYP", DAY) == PINE
    assert quotes.delivery("SYP", date(2027, 1, 10)) == PINE
    assert quotes.delivery("SYP", date(2027, 1, 11)) == "SYPH27.CME"
    assert quotes.delivery("SYP", date(2027, 11, 14)) == "SYPF28.CME"
    assert quotes.delivery("CU", DAY) == "CUF27.NYM"
    assert quotes.delivery("CU", date(2027, 1, 1)) == "CUG27.NYM"


def test_bar_clock_and_price_are_not_daily_settlements():
    rows = quotes.daily_bars(bars(), "SYP", PINE, NOW)
    assert [row["date"] for row in rows] == ["2026-12-28", "2026-12-30"]
    assert [row["value"] for row in rows] == [432, 427]
    assert rows[-1]["bar_start"] == "2026-12-30T17:00:00Z"
    assert rows[-1]["bar_volume"] == 0


@pytest.mark.parametrize("issue", ["duplicate", "future", "order", "bounds", "nan", "naive", "night"])
def test_ambiguous_or_implausible_prices_are_rejected(issue):
    frame = bars()
    if issue == "duplicate":
        frame = pd.concat([frame, frame.tail(1)])
    if issue == "future":
        frame.index += timedelta(days=1)
    if issue == "order":
        frame = frame.iloc[::-1]
    if issue == "bounds":
        frame["Close"] = 1.61
    if issue == "nan":
        frame["High"] = float("nan")
    if issue == "naive":
        frame.index = frame.index.tz_localize(None)
    if issue == "night":
        frame.index -= timedelta(hours=9)
    with pytest.raises(ValueError):
        quotes.daily_bars(frame, "SYP", PINE, NOW)


@pytest.mark.parametrize("key", ["symbol", "currency", "exchangeName", "instrumentType", "shortName"])
def test_wrong_or_absent_identity_excludes_dated_bars(monkeypatch, key):
    metadata = dict(symbol=PINE, currency="USD", exchangeName="CME",
                    instrumentType="FUTURE", shortName="Southern Yellow Pine (Fastmarke")
    ticker = SimpleNamespace(_price_history=SimpleNamespace(_history_metadata=metadata),
                             history=lambda **kw: bars())
    monkeypatch.setattr(yahoo.yf, "Ticker", lambda symbol: ticker)
    identity = ("CME", "Southern Yellow Pine (Fastmark")
    assert len(yahoo.symbol_history(PINE, auto_adjust=False, contract_identity=identity)) == 3
    metadata[key] = "OTHER"
    with pytest.raises(yahoo.YahooClientError):
        yahoo.symbol_history(PINE, auto_adjust=False, contract_identity=identity)
    metadata.pop(key)
    with pytest.raises(yahoo.YahooClientError):
        yahoo.symbol_history(PINE, auto_adjust=False, contract_identity=identity)


def test_pine_requires_recent_coverage_and_keeps_the_hourly_source(monkeypatch):
    today = datetime.utcnow().date()
    ticker = quotes.delivery("SYP", today)
    pine = next(s for s in ag.AGRICULTURE_SYMBOLS if s.code == "SYP")
    monkeypatch.setattr(ag, "AGRICULTURE_SYMBOLS", [pine])
    rows = [{"date": str(today - timedelta(days=i)), "value": 400 + i, "ticker": ticker,
             "bar_start": f"{today - timedelta(days=i)}T15:00:00Z", "bar_volume": 0}
            for i in range(31, -1, -1)]
    monkeypatch.setattr(ag, "contract_history", lambda *a: rows)
    resolved, available, missing = ag.fetch_agriculture_data(365)
    assert list(resolved) == ["SYP"] and not missing
    assert available[0]["ticker"] == ticker and available[0]["points"] == 32
    assert available[0]["source"] == "Yahoo Finance hourly bars"
    del rows[:3]
    assert not ag.fetch_agriculture_data(365)[0]


TABLE = """CLOSING FUTURES PRICES Current Wk Current Wk Weekly Change Year Ago
ICE (C$/bushel) (C$/tonne) (C$/tonne) (C$/tonne)
Canola 1 Canada NCC Par Region 15.88 700.20 1.23 601.10
Canola 1 Canada NCC track Vancouver 18.18 801.60 2.30 590.10
US CLOSING FUTURES PRICES (US$) Current Wk Current Wk Weekly Change Year Ago"""


def test_canola_par_region_requires_matching_issue_and_units():
    cover = "December 30, 2026\nOPEN MARKET\nCanola 701.10"
    assert quotes.parse_canola(cover, TABLE, DAY) == 700.20
    for bad in (TABLE.replace("700.20", "15.88"), TABLE.replace("C$/tonne", "USD"),
                TABLE.replace("track Vancouver", "Par Region"), TABLE.replace("Par Region", "Other")):
        with pytest.raises(ValueError):
            quotes.parse_canola(cover, bad, DAY)
    with pytest.raises(ValueError):
        quotes.parse_canola(cover, TABLE, DAY - timedelta(days=1))


def test_references_expire_on_read_and_never_cross_deliveries(monkeypatch):
    reference = dict(date="2026-12-21", price=1.6, ticker="CUF27.NYM")
    assert quotes.usable_reference("ENERGY_STABILITY", reference, DAY) == reference
    assert not quotes.usable_reference("ENERGY_STABILITY", reference, date(2027, 1, 1))
    assert not quotes.usable_reference("ENERGY_STABILITY", reference, DAY - timedelta(days=11))
    old = {"date": str(datetime.utcnow().date() - timedelta(days=15)), "price": 700.2}
    data = {"availability": {"price_reference": old}, "stability_score": 55}
    snapshot = SimpleNamespace(cached_at=datetime.utcnow(), payload=data)
    monkeypatch.setattr(inputs, "load_response_snapshot", lambda key: snapshot)
    view = inputs.page_view("AGRICULTURE_STABILITY", 365, None)
    assert view["availability"]["price_reference"] is None
    assert view["stability_score"] == 55 and data["availability"]["price_reference"] == old


def test_publication_keeps_supplemental_price_outside_the_model(monkeypatch):
    code = "AGRICULTURE_STABILITY"
    payload = {"as_of": "2026-12-30T16:00:00Z", "stability_score": 64.5,
               "availability": {"available_symbol_count": 24, "missing_symbols": [{"code": "RS"}]}}
    monkeypatch.setattr(inputs, "calculate_composite_index", lambda days: payload)
    monkeypatch.setattr(inputs, "assess_freshness", lambda *a: {"stale": False})
    reference = {"price": 720, "date": "2026-12-23"}
    db_rows = {}
    db = SimpleNamespace(get=lambda model, key, **kw: db_rows.get(key),
                         merge=lambda record: db_rows.update({record.cache_key: record}))
    monkeypatch.setattr(inputs, "price_reference", lambda *a: reference)
    inputs.publish_page_input(db, code, 0)
    saved = db_rows[inputs._snapshot_key(code)].payload
    assert saved["availability"]["price_reference"] == reference
    assert saved["stability_score"] == 64.5
    assert saved["availability"]["available_symbol_count"] == 24
    monkeypatch.setattr(inputs, "price_reference", lambda *a: None)
    inputs.publish_page_input(db, code, 0)
    assert db_rows[inputs._snapshot_key(code)].payload == saved


def test_thin_calendar_does_not_gain_unobserved_breadth():
    dates = pd.bdate_range("2026-01-02", periods=55)
    pine = pd.Series(range(410, 430), index=dates[::2][:20], dtype=float)
    points = ag._build_component_history({"SYP": pine}, {"lumber": pine.pct_change().dropna()},
                                         pd.Series(0.01, index=dates), 55)
    assert all(row["breadth"] == 50 for row in points)


def test_history_matches_headline_across_pine_holidays_without_future_data():
    dates = pd.bdate_range("2026-01-02", periods=160)
    series = {code: pd.Series([start + i % period for i in range(160)], index=dates, dtype=float)
              for code, start, period in [("SYP", 405, 17), ("LBR", 670, 11), ("ZW", 500, 6)]}
    series["SYP"] = series["SYP"].drop(dates[[94, 110, 116, 120, 148, 154]])
    labels = {item.code: item.group for item in ag.AGRICULTURE_SYMBOLS}
    members = {"lumber": ["SYP", "LBR"], "grains_oilseeds": ["ZW"]}
    weights = ag._effective_group_weights(members)
    groups = ag._group_return_series(members, {c: {"group": labels[c]} for c in series}, series)
    composite = ag._composite_return_series(groups, weights)
    history = ag._build_component_history(series, groups, composite, 40)
    for day in dates[[135, 148, 149, 154, 159]]:
        inputs = {code: {"group": labels[code], "changes": ag.calculate_percent_changes(prices.loc[:day]),
                         "momentum_score": 50, "name": code, "volatility": None, "ticker": code}
                  for code, prices in series.items()}
        headline_groups = ag.calculate_sector_scores(inputs, series, weights)
        correlation = ag._correlation_stability_score({k: v.loc[:day] for k, v in groups.items()})
        expected = ag.calculate_stability_score(headline_groups, inputs, composite.loc[:day], correlation)
        point = next(row for row in history if row["date"] == str(day.date()))
        assert point == {"date": str(day.date()), **expected}
