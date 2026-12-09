from fastapi import APIRouter

from app.services.fed_rate_path import get_market_prices, get_reference

router = APIRouter(prefix="/fed-rate-path")


@router.get("")
async def fed_rate_path():
    return {"reference": await get_reference(), **get_market_prices()}
