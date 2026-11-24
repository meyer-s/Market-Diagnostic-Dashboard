from time import time

from fastapi import APIRouter, HTTPException, Path, Response
from app.services.portfolio_stress import get_portfolio_assumptions, lookup_ticker

router = APIRouter(prefix="/portfolio-stress")


@router.get("/assumptions")
def assumptions(response: Response):
    response.headers["Cache-Control"] = "no-store"
    return get_portfolio_assumptions()


@router.get("/ticker/{symbol}")
def ticker(symbol: str = Path(pattern=r"^[A-Z][A-Z0-9.-]{0,9}$")):
    try:
        result = lookup_ticker(symbol, int(time() // 900))
    except Exception:
        raise HTTPException(503, "Ticker lookup is temporarily unavailable.") from None
    if not result["available"]:
        raise HTTPException(404, "No supported USD stock or fund was found.")
    return result
