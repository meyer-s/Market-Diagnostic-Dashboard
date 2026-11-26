"""Instrument session boundaries and alignment for Market Weather."""
from functools import lru_cache
import exchange_calendars as xcals
import pandas as pd
from outlook import DELAY

EXCHANGES = {
    **dict.fromkeys(("NYQ", "ASE", "PCX", "BTS", "NMS", "NGM", "NCM", "PNK", "SNP", "DJI", "NIM", "WCB"), "XNYS"),
    "TOR": "XTSE", "VAN": "XTSX", "LSE": "XLON", "GER": "XETR", "PAR": "XPAR",
    "AMS": "XAMS", "HKG": "XHKG", "JPX": "XTKS", "ASX": "XASX", "EBS": "XSWX",
    "NYB": "ICEUS", "CMX": "COMEX", "NYM": "NYMEX", "CBT": "CBOT", "CME": "CME",
    "CCC": "24/7", "CCY": "24/5",
}


class CoverageError(ValueError):
    pass


@lru_cache(maxsize=64)
def calendar_for(name, year):
    return xcals.get_calendar(name, start=f"{year-4}-01-01", end=f"{year+1}-12-31")


def schedule(meta, now):
    name = EXCHANGES.get(meta["exchangeName"])
    if not name:
        raise CoverageError("An exchange session calendar is unavailable for this ticker.")
    cal = calendar_for(name, now.year)
    sessions = cal.sessions_in_range((now-pd.Timedelta(days=21)).date(), (now+pd.Timedelta(days=14)).date())
    def boundaries(session):
        if name == "24/5":
            # Yahoo's FX daily bars are dated in the provider's exchange timezone.
            zone = meta["exchangeTimezoneName"]
            return session.tz_localize(zone).tz_convert("UTC"), (session+pd.Timedelta(days=1)).tz_localize(zone).tz_convert("UTC")
        return cal.session_open(session), cal.session_close(session)
    origin = next(s for s in reversed(sessions) if boundaries(s)[1]+DELAY <= now)
    # Adjacent or overnight sessions need an extra lag to freeze the issue before open.
    adjacent = sessions[sessions.get_loc(origin)+1]
    overnight = name in ("24/5", "24/7", "ICEUS", "COMEX", "NYMEX", "CBOT", "CME")
    lead = 2 if overnight and boundaries(adjacent)[0] <= now else 1
    target = sessions[sessions.get_loc(origin)+lead]
    opens, closes = boundaries(target)
    return cal, origin, target, opens, closes, lead
