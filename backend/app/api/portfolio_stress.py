from fastapi import APIRouter, Response
from app.services.portfolio_stress import get_portfolio_assumptions

router = APIRouter(prefix="/portfolio-stress")


@router.get("/assumptions")
def assumptions(response: Response):
    response.headers["Cache-Control"] = "no-store"
    return get_portfolio_assumptions()
