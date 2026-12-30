from contextlib import nullcontext
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from app.services import exchange_directory as directory
from app.services import exchange_reports as reports

NOW = datetime(2026, 12, 30, 3, tzinfo=timezone.utc)
DAY = "2026-12-29"


def files():
    return {
        "nasdaqlisted": b"Symbol|Test Issue|ETF\nQQ|N|Y\nQT|Y|N\nFile Creation Time: 1229202621:31||\n",
        "otherlisted": (b"ACT Symbol|Exchange|Test Issue|ETF\nAA|A|N|N\nNN$A|N|N|N\n"
                        b"PP|P|N|Y\nXX|TXSE|N|N\nFile Creation Time: 1229202621:31|||\n"),
        "nasdaqtraded": (b"Symbol|Listing Exchange|ETF|Test Issue\nAA|A|N|N\nNN$A|N|N|N\nPP|P|Y|N\n"
                         b"XX|F|N|N\nQQ|Q|Y|N\nFile Creation Time: 1229202621:32|||\n"),
    }


def test_agreement_covers_every_listing_class_except_test_issues():
    row = directory.directory_row(files(), DAY, NOW)
    assert row == {
        "date": DAY, "published": "2026-12-29T21:32:00-05:00",
        "nyse": {"issues": 1, "etfs": 0}, "american": {"issues": 1, "etfs": 0},
        "nasdaq": {"issues": 1, "etfs": 1},
    }


@pytest.mark.parametrize("old,new", [
    (b"AA|A", b"AA|P"), (b"AA|A|N", b"AA|A|Y"), (b"AA|A", b"AB|A"),
    (b"QQ|Q|Y|N", b"QQ|Q|Y|Y"), (b"QQ|Q|Y|N", b"QQ|Q|Y|N\nQQ|Q|Y|N"),
    (b"21:32", b"15:59"), (b"21:32", b"19:31"), (b"21:32", b"22:01"),
    (b"12292026", b"12282026"), (b"File Creation Time: ", b""),
    (b"XX|F|N|N\n", b""), (b"NN$A|N|N|N", b"NN$A|N|N"),
])
def test_disagreeing_incomplete_stale_and_future_files_are_withheld(old, new):
    data = files()
    data["nasdaqtraded"] = data["nasdaqtraded"].replace(old, new)
    with pytest.raises(ValueError):
        directory.directory_row(data, DAY, NOW)


def test_job_adds_an_observation_once_without_changing_history(monkeypatch):
    monkeypatch.setattr(directory, "datetime", type("Clock", (datetime,), {"now": lambda *_: NOW}))
    monkeypatch.setattr(directory, "scheduler_job_lock", lambda *_: nullcontext(True))
    calls = []
    data = files()
    prior = directory.directory_row(data, DAY, NOW)
    previous = "2026-12-28"
    state = {previous: dict(prior, date=previous)}

    def download(url):
        calls.append(url)
        return data[url.rsplit("/", 1)[1].split(".")[0]]

    monkeypatch.setattr(directory, "_download", download)
    monkeypatch.setattr(directory, "load_response_snapshot", lambda _: SimpleNamespace(payload=state))
    monkeypatch.setattr(directory, "store_response_snapshot", lambda _, rows: state.update(rows))
    directory.refresh_exchange_directory()
    directory.refresh_exchange_directory()
    assert len(calls) == 3
    assert directory.directory_history([DAY]) == [prior]
    assert list(state) == [previous, DAY]
    assert directory.directory_history(["2026-12-24"]) == []


def centers(missing=None):
    header = ("Day,Market Participant,Tape A Shares,Tape B Shares,Tape C Shares,Total Shares,"
              "Tape A Trade Count,Tape B Trade Count,Tape C Trade Count,Total Trade Count\n")
    labels = {"A": "NYSE American (A)", "Q": "NASDAQ (Q)", "N": "NYSE (N)"}
    codes = "A B C DB DN DQ F G H J K L M N P Q U V X Y Z".split()
    for code in codes:
        if code == missing:
            continue
        name = labels.get(code, "Reporting center (" + code + ")")
        shares = "10.75,20,30.5,61.25" if code in ("DB", "DN", "DQ") else "10,20,30,60"
        header += f"{DAY},{name},{shares},1,2,3,6\n"
    return header.encode()


def test_consolidated_listing_volume_excludes_tape_b_and_differs_from_venue_volume():
    values = reports.parse_venues(centers(), 2026, {DAY})
    assert values[DAY]["american"] == 60
    assert values[DAY]["tape_shares"] == 631.5
    assert values[DAY]["consolidated"] == {
        "nyse": {"shares": 210, "trades": 21}, "nasdaq": {"shares": 630, "trades": 63},
    }
    result = reports.history_view({"2026": {"venues": values, "venue_check": NOW.isoformat()}}, NOW, 90)
    assert result["consolidated"] == [dict(date=DAY, **values[DAY]["consolidated"])]
    assert "consolidated" not in result["venues"]["history"][0]


def test_missing_center_or_duplicate_participant_code_cannot_produce_coverage():
    for raw in (centers("DN"), centers("F"), centers().replace(b"center (J)", b"other (L)")):
        values = reports.parse_venues(raw, 2026, {DAY})
        assert "consolidated" not in values[DAY]


def test_previously_complete_download_cannot_regress(monkeypatch):
    monkeypatch.setattr(reports, "_download", lambda url: centers() if "cboe" in url else b"")
    good = reports.collect(NOW)
    assert DAY in good["2026"]["venues"]
    monkeypatch.setattr(reports, "_download", lambda _: centers("DQ"))
    assert reports.collect(NOW.replace(hour=4), good) == good
