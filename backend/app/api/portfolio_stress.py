from time import time

from fastapi import APIRouter, HTTPException, Path, Response
from pydantic import BaseModel, Field

from app.services.portfolio_share import load_scenario, save_scenario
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

class ShareRequest(BaseModel):
    payload: str = Field(min_length=1, max_length=12000, pattern=r"^[A-Za-z0-9_-]+$")


@router.post("/shares")
def create_share(request: ShareRequest):
    try:
        return {"id": save_scenario(request.payload)}
    except ValueError:
        raise HTTPException(422, "Invalid scenario snapshot.") from None


@router.get("/shares/{share_id}")
def get_share(share_id: str = Path(pattern=r"^[A-Za-z0-9_-]{16}$")):
    payload = load_scenario(share_id)
    if payload is None:
        raise HTTPException(404, "Scenario link not found.")
    return {"payload": payload}
