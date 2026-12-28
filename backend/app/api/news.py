"""
Market News API Endpoints
"""
from datetime import datetime, timedelta
from typing import List, Literal, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.models.news_article import NewsArticle
from app.services.news_service import (
    ensure_default_tickers,
    list_news_presets,
    list_news_tickers,
    replace_news_tickers,
    refresh_news_cache,
)
from app.utils.db_helpers import get_db_session
from app.utils.response_helpers import format_news_article, format_news_ticker

router = APIRouter()


class NewsTickerItem(BaseModel):
    symbol: str = Field(..., min_length=1)
    sector: Optional[str] = "GENERAL"


class NewsTickerList(BaseModel):
    tickers: List[NewsTickerItem]


@router.get("/news/tickers")
def get_news_tickers():
    """Return the cached list of tickers used for news aggregation."""
    with get_db_session() as db:
        # Seed the cache on first access so the UI can edit immediately.
        ensure_default_tickers(db)
        tickers = list_news_tickers(db)
        return {
            "count": len(tickers),
            "tickers": [format_news_ticker(ticker) for ticker in tickers],
        }


@router.put("/news/tickers")
def update_news_tickers(payload: NewsTickerList):
    """Replace the cached list of tickers for news aggregation."""
    with get_db_session() as db:
        tickers = replace_news_tickers(
            db, [ticker.model_dump() for ticker in payload.tickers]
        )
        return {
            "count": len(tickers),
            "tickers": [format_news_ticker(ticker) for ticker in tickers],
        }


@router.get("/news/ticker-presets")
def get_news_ticker_presets():
    """Return available preset ticker lists."""
    return {"presets": list_news_presets()}


@router.post("/news/refresh")
def refresh_news(symbol: Optional[str] = None, sector: Optional[str] = None):
    """Fetch latest news and update the cache."""
    with get_db_session() as db:
        result = refresh_news_cache(db, symbol=symbol, sector=sector)
        return result


@router.get("/news")
def list_news(
    hours: int = 168,
    limit: int = 200,
    symbol: Optional[str] = None,
    sector: Optional[str] = None,
):
    """Return cached news articles."""
    cutoff = datetime.utcnow() - timedelta(hours=hours)
    with get_db_session() as db:
        ensure_default_tickers(db)
        cached_symbols = {ticker.symbol for ticker in list_news_tickers(db)}
        if not cached_symbols:
            return []
        query = db.query(NewsArticle).filter(NewsArticle.published_at >= cutoff)

        query = query.filter(NewsArticle.symbol.in_(cached_symbols))

        if symbol:
            query = query.filter(NewsArticle.symbol == symbol.strip().upper())
        if sector:
            query = query.filter(NewsArticle.sector == sector.strip())

        articles = (
            query.order_by(NewsArticle.published_at.desc())
            .limit(limit)
            .all()
        )
        return [format_news_article(article) for article in articles]

@router.get("/news/archive")
def news_archive(
    hours: int = 168,
    page: int = 1,
    sort: Literal["newest", "oldest"] = "newest",
    symbol: Optional[str] = None,
):
    """Count and order the entire configured window before fetching one page."""
    if hours not in (24, 168, 720):
        raise HTTPException(422, "Unsupported archive window")
    through = datetime.utcnow()
    size = 12
    with get_db_session() as db:
        configured = {ticker.symbol for ticker in list_news_tickers(db)}
        window = db.query(NewsArticle).filter(
            NewsArticle.published_at.between(through - timedelta(hours=hours), through),
            NewsArticle.symbol.in_(configured),
        )
        symbols = sorted(row[0] for row in window.with_entities(NewsArticle.symbol).distinct())
        if symbol:
            window = window.filter(NewsArticle.symbol == symbol.strip().upper())
        total = window.count()
        current = max(1, min(page, (total + size - 1) // size))
        order = (NewsArticle.published_at, NewsArticle.id)
        if sort == "newest":
            order = tuple(column.desc() for column in order)
        rows = window.order_by(*order).offset((current - 1) * size).limit(size).all()
        return {
            "articles": [format_news_article(row) for row in rows],
            "total": total,
            "requested_page": page,
            "page": current,
            "page_size": size,
            "symbols": symbols,
            "configured": len(configured),
        }
