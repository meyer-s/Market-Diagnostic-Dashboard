import asyncio

from fastapi import APIRouter

from app.services.fed_rate_path import get_latest_decision, get_market_prices, get_reference, market_clock

router = APIRouter(prefix="/fed-rate-path")


@router.get("")
async def fed_rate_path():
    reference, latest_decision = await asyncio.gather(get_reference(), get_latest_decision())
    clock = market_clock()
    return {
        "reference": reference, "latest_decision": latest_decision,
        "market_clock": clock, **get_market_prices(clock),
    }


@router.get("/availability")
def fed_rate_path_availability():
    prices = get_market_prices(market_clock())
    return {"available": bool(prices["configured"] and prices["rows"])}
