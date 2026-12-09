import asyncio
import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import GZipMiddleware
from app.models import options_alerts  # noqa: F401
from app.models import option_positions  # noqa: F401
from app.models import update_post  # noqa: F401
from app.models import institutional_flow_event  # noqa: F401
from app.api.health import router as health_router
from app.api.status import router as status_router
from app.api.indicators import router as indicators_router
from app.api.alerts import router as alerts_router
from app.api.news import router as news_router
from app.api.dow_theory import router as dow_theory_router
from app.api.market_map import router as market_map_router
from app.api.options_alerts import router as options_alerts_router
from app.api.secret_options import router as secret_options_router
from app.api.precious_metals import router as precious_metals_router
from app.api.crypto import router as crypto_router
from app.api.aas import router as aas_router
from app.api.discord import router as discord_router
from app.api.update_posts import router as update_posts_router
from app.api.actions import router as actions_router
from app.api.institutional_flow import router as institutional_flow_router
from app.api.market_internals import router as market_internals_router
from app.api.agriculture import router as agriculture_router
from app.api.energy import router as energy_router
from app.api.real_estate import router as real_estate_router
from app.api.market_weather import router as market_weather_router
from app.api.bls import router as bls_router
from app.api.dollar_participation import router as dollar_participation_router
from app.api.fed_rate_path import router as fed_rate_path_router
from app.api.portfolio_stress import router as portfolio_stress_router
from app.utils.logging_config import configure_safe_dependency_logging

# Set up logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s"
)
configure_safe_dependency_logging()


async def prewarm_agriculture_caches() -> None:
    from app.services.agriculture_index import build_agriculture_long_view, calculate_composite_index
    from app.services.agriculture_market_context import build_agriculture_market_context
    from app.services.market_context.agriculture_adapters import refresh_agriculture_report_caches

    try:
        logging.info("🌽 Prewarming agriculture caches...")
        await asyncio.to_thread(refresh_agriculture_report_caches)
        await asyncio.to_thread(calculate_composite_index, 365)
        await asyncio.to_thread(build_agriculture_long_view, 30)
        await asyncio.to_thread(build_agriculture_market_context, "ZC")
        logging.info("✅ Agriculture caches prewarmed")
    except Exception:
        logging.exception("Agriculture cache prewarm failed")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    Lifespan context manager for startup and shutdown events.
    - On startup: Run initial ETL and start scheduler
    - On shutdown: Stop scheduler gracefully
    """
    from app.services.scheduler import start_scheduler, stop_scheduler, run_initial_etl
    
    # Startup
    logging.info("🚀 Application starting up...")
    
    # Prewarm the agriculture surfaces used by the deployed dashboard.
    asyncio.create_task(prewarm_agriculture_caches())

    if settings.RUN_SCHEDULER:
        asyncio.create_task(run_initial_etl())
        start_scheduler()
    
    yield
    
    # Shutdown
    logging.info("🛑 Application shutting down...")
    if settings.RUN_SCHEDULER:
        stop_scheduler()


app = FastAPI(
    title="Market Diagnostic Dashboard API",
    lifespan=lifespan
)

# CORS middleware - configurable via environment variable
from app.core.config import settings

allowed_origins = settings.CORS_ORIGINS.split(",") if settings.CORS_ORIGINS != "*" else ["*"]
# Ensure all origins are stripped of whitespace
allowed_origins = [o.strip() for o in allowed_origins]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=5)

# Routers
app.include_router(health_router, prefix="/health", tags=["Health"])
app.include_router(status_router, tags=["Status"])
app.include_router(indicators_router, tags=["Indicators"])
app.include_router(alerts_router, tags=["Alerts"])
# Market news endpoints backed by the cached ticker list.
app.include_router(news_router, tags=["News"])
app.include_router(dow_theory_router, tags=["DowTheory"])
app.include_router(market_map_router, tags=["MarketMap"])
app.include_router(options_alerts_router, tags=["OptionsAlerts"])
app.include_router(secret_options_router, tags=["SecretOptions"])
app.include_router(update_posts_router, tags=["Updates"])
app.include_router(actions_router, tags=["Actions"])

# Sector Projections
from app.api.sector_projection import router as sector_projection_router
app.include_router(sector_projection_router, tags=["SectorProjections"])

# Sector Summary (for dashboard integration)
from app.api.sector_summary import router as sector_summary_router
app.include_router(sector_summary_router, tags=["SectorSummary"])

# Sector Alerts (divergence detection)
from app.api.sector_alerts import router as sector_alerts_router
app.include_router(sector_alerts_router, tags=["SectorAlerts"])

# Stock Projections
from app.api.stock_projection import router as stock_projection_router
app.include_router(stock_projection_router, tags=["StockProjections"])

from app.api.admin import router as admin_router
app.include_router(admin_router, prefix="/admin", tags=["Admin"])

# Precious Metals Diagnostic
app.include_router(precious_metals_router, tags=["PreciousMetals"])

# Crypto Diagnostic
app.include_router(crypto_router, tags=["Crypto"])

# Institutional Flow Proxy (dark-pool style clustered volume levels)
app.include_router(institutional_flow_router, tags=["InstitutionalFlow"])

# Market internals breadth/volume overview
app.include_router(market_internals_router, tags=["MarketInternals"])

# Agriculture Index
app.include_router(agriculture_router, tags=["Agriculture"])

# Energy Index
app.include_router(energy_router, tags=["Energy"])

# Real Estate Diagnostic
app.include_router(real_estate_router, tags=["RealEstate"])

# Experimental multi-horizon market weather radar
app.include_router(market_weather_router, tags=["MarketWeather"])

# Bureau of Labor Statistics trend and revision lens
app.include_router(bls_router, tags=["BLS"])

# Matched UUP/UDN activity compared with DXY price movement
app.include_router(dollar_participation_router, tags=["DollarParticipation"])
app.include_router(fed_rate_path_router, tags=["FedRatePath"])
app.include_router(portfolio_stress_router, tags=["PortfolioStress"])

# Metal Projections
from app.api.metal_projections import router as metal_projections_router
app.include_router(metal_projections_router, prefix="/precious-metals", tags=["MetalProjections"])

# Alternative Asset Stability indicator
app.include_router(aas_router, tags=["AlternativeAssetStability"])

# Discord Bot Integration
app.include_router(discord_router, tags=["Discord"])
