from datetime import datetime, timezone

import pytest

from app.api import market_internals as api
from app.services import exchange_reports as reports

NOW = datetime(2026, 12, 30, 18, tzinfo=timezone.utc)
DAY = "2026-12-29"
VENUE = {
    "nyse": 1000, "nasdaq": 1000, "american": 1000,
    "tape_shares": 1200, "tape_trades": 120,
}


def venue_csv(day=DAY):
    header = ("Day,Market Participant,Tape A Shares,Tape B Shares,Tape C Shares,Total Shares,"
              "Tape A Trade Count,Tape B Trade Count,Tape C Trade Count,Total Trade Count\n")
    return (header + "".join(f"{day},{name},300,400,300,1000,30,40,30,100\n"
                             for name in (*reports.VENUES, "NYSE Arca (P)"))).encode()


def issue_csv(ending="80,100,0,1200,120", day="12/29/2026"):
    return ("Date,Advances,Declines,Unchanged,Volume,NasdaqTrades\n"
            f"{day} 0:00:00,{ending}\n").encode()


def test_market_center_not_listing_tape():
    result = reports.parse_venues(venue_csv(), 2026, {DAY})
    assert result == {DAY: VENUE}
    assert reports.parse_nasdaq(issue_csv(), 2026, {DAY}, result)[DAY] == {
        "advancing": 80, "declining": 100, "unchanged": 0,
    }
    assert not reports.parse_venues(venue_csv().replace(b"NYSE (N)", b"NYSE National (C)"), 2026, {DAY})


@pytest.mark.parametrize("src,replacement", [
    (b"300,400,300,1000", b"300,400,300,999"), (b"30,40,30,100", b"30,40,30,99"),
    (b"NYSE Arca (P)", b"NYSE (N)"), (b"Tape B Shares", b"Tape A Shares"),
    (b"300,400", b"-1,701"), (b"300,400", b"300.5,399.5"), (b"2026-", b"2025-"),
])
def test_malformed_venue_reports_rejected(src, replacement):
    with pytest.raises(ValueError):
        reports.parse_venues(venue_csv().replace(src, replacement), 2026, {DAY})


@pytest.mark.parametrize("ending,reason", [
    ("80,,4,1200,120", "counts_missing"),
    ("0,0,12,1200,120", "counts_missing"),
    ("80.5,20,4,1200,120", "counts_missing"),
    ("80,20,4,3600,120", "volume_mismatch"),
    ("80,20,4,1200,360", "volume_mismatch"),
    ("80,20,4,1200,0", "volume_mismatch"),
])
def test_no_zero_fill_or_volume_substitution(ending, reason):
    row = reports.parse_nasdaq(issue_csv(ending), 2026, {DAY}, {DAY: VENUE})[DAY]
    assert row == {"gap": reason}


def test_no_silent_duplicate_or_unmatched_date():
    content = issue_csv()
    with pytest.raises(ValueError):
        reports.parse_nasdaq(content + content.splitlines(True)[1], 2026, {DAY}, {DAY: VENUE})
    assert reports.parse_nasdaq(content, 2026, {DAY}, {})[DAY] == {"gap": "no_comparison"}


def test_window_counts_only_completed_sessions_including_early_closes():
    assert reports.completed_sessions(NOW, 7) == ["2026-12-24", "2026-12-28", DAY]
    assert "2026-12-24" not in reports.completed_sessions(NOW.replace(day=24, hour=17), 7)
    assert "2026-12-24" in reports.completed_sessions(NOW.replace(day=24, hour=18), 7)
    assert reports.completed_sessions(NOW.replace(hour=21), 7)[-1] == "2026-12-30"


def test_retain_separate_source_times_and_reject_regression(monkeypatch):
    def fetch(url):
        if "2025" in url:
            raise ValueError()
        return venue_csv() if "cboe" in url else issue_csv()
    monkeypatch.setattr(reports, "_download", fetch)
    baseline = reports.collect(NOW)
    assert baseline["2026"]["issue_check"] == NOW.isoformat()
    def delayed(url):
        if "2025" in url:
            raise ValueError()
        return venue_csv() if "cboe" in url else issue_csv(day="12/28/2026")
    monkeypatch.setattr(reports, "_download", delayed)
    after = NOW.replace(hour=19)
    update = reports.collect(after, baseline)
    view = reports.history_view(update, after, 90)
    assert view["venues"]["checked_at"] == after.isoformat()
    assert view["issues"]["checked_at"] == NOW.isoformat()
    assert view["issues"]["latest"] == DAY
    assert "tape_shares" not in view["venues"]["history"][0]
    monkeypatch.setattr(reports, "_download", lambda url: b"<html>Error</html>")
    assert reports.collect(after, baseline) == baseline
    assert reports.history_view(update, NOW.replace(year=2027, month=1, day=12), 90)["issues"]["stale"]


def test_public_read_is_snapshot_only_and_marks_the_gap(monkeypatch):
    monkeypatch.setattr(reports, "_download", lambda *_: pytest.fail("No public provider request"))
    monkeypatch.setattr(reports, "load_response_snapshot", lambda _: None)
    assert api.get_reported_history(90)["venues"]["latest"] is None
    prior = {"2026": {"issues": {"2026-12-28": {"advancing": 0, "declining": 50, "unchanged": 4},
                                 DAY: {"gap": "volume_mismatch"}}, "issue_check": NOW.isoformat()}}
    view = reports.history_view(prior, NOW, 90)
    assert view["issues"]["sessions_behind"] == 1
    assert view["issues"]["latest"] == "2026-12-28"
    assert view["venues"]["latest"] is None


def test_american_directory_does_not_count_arca():
    from app.services.exchange_directory import directory_row, roster

    data = {
        "nasdaqlisted": b"Symbol|Test Issue|ETF\nAAA|N|N\nFile Creation Time: 1229202621:31||\n",
        "otherlisted": (b"ACT Symbol|Exchange|Test Issue|ETF\nBBB|A|N|N\nCCC|P|N|Y\nDDD|N|N|N\nEEE|A|Y|N\n"
                        b"File Creation Time: 1229202621:31|||\n"),
        "nasdaqtraded": (b"Symbol|Listing Exchange|Test Issue|ETF|Security Name\nAAA|Q|N|N|A\nBBB|A|N|N|B\n"
                         b"CCC|P|N|Y|C\nDDD|N|N|N|D\nEEE|A|Y|N|Test\nFile Creation Time: 1229202621:32||||\n"),
    }
    day = "2026-12-29"
    row = directory_row(data, day, datetime(2026, 12, 30, 4, tzinfo=timezone.utc))
    assert roster(data, row) == {
        "date": day, "published": row["published"], "funds": [],
        "A": {"BBB": "B"}, "N": {"DDD": "D"}, "Q": {"AAA": "A"},
    }
