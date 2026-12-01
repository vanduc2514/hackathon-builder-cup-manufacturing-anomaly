"""API Entrypoint: FastAPI backend server serving incident board APIs and WebSocket/SSE streams."""

import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware

from backend.agents.orchestrator import orchestrator
from backend.api.routes_auth import router as auth_router
from backend.api.routes_copilot import router as copilot_router
from backend.api.routes_fleet import router as fleet_router
from backend.api.routes_gemini_live import router as gemini_live_router
from backend.api.routes_gemini_live_bridge import router as gemini_live_bridge_router
from backend.api.routes_impact import router as impact_router
from backend.api.routes_incidents import router as incidents_router
from backend.api.routes_knowledge import router as knowledge_router
from backend.api.routes_oee import router as oee_router
from backend.api.routes_presets import router as presets_router
from backend.api.routes_simulation import router as simulation_router
from backend.api.routes_spc import router as spc_router
from backend.api.routes_telemetry import router as telemetry_router
from backend.core.auth import require_user
from backend.core.blackboard import blackboard
from backend.core.config import settings
from backend.core.rate_limit import RateLimitMiddleware

logger = logging.getLogger(__name__)
logging.basicConfig(level=settings.log_level)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Reloads open incident and starts Pub/Sub subscribers; stops them on shutdown."""
    import asyncio

    from backend.core.pubsub_manager import pubsub_manager

    try:
        reloaded = blackboard.load_open_incident()
        if reloaded:
            logger.info(
                "Recovered open incident %s (status=%s) from Firestore on startup",
                reloaded.incident_id,
                reloaded.status,
            )
    except Exception as exc:
        logger.warning("Failed to recover incident from Firestore on startup: %s", exc)

    orchestrator._loop = asyncio.get_running_loop()
    pubsub_manager.start_subscribers()
    try:
        yield
    finally:
        pubsub_manager.stop_subscribers()
        await orchestrator.cancel()


app = FastAPI(
    title=settings.app_name,
    version=settings.version,
    description="Kaizen Agent: Product-first AI Team for Manufacturing Anomaly Detection and Root-Cause Tracing",
    # The schema maps every route, so production serves neither it nor /docs and /redoc
    # (FastAPI mounts both only when openapi_url is set).
    openapi_url=None if settings.is_production else "/openapi.json",
    lifespan=lifespan,
)

# Every request, incl. /health, login and streams; added before CORS so CORS stays outermost
# and 429 responses still carry the CORS headers the browser needs to read them.
app.add_middleware(RateLimitMiddleware)

# The Hosting rewrite cannot carry SSE, so the frontends open streams straight against Cloud
# Run; only those origins may read responses cross-origin.
if settings.cors_origin_list:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_methods=["GET"],
    )

# Every /api router except login requires a signed token; a router added without it is public.
_auth = [Depends(require_user)]
app.include_router(auth_router)
app.include_router(incidents_router, dependencies=_auth)
app.include_router(simulation_router, dependencies=_auth)
app.include_router(gemini_live_router, dependencies=_auth)
app.include_router(gemini_live_bridge_router, dependencies=_auth)
app.include_router(impact_router, dependencies=_auth)
app.include_router(telemetry_router, dependencies=_auth)
app.include_router(knowledge_router, dependencies=_auth)
app.include_router(oee_router, dependencies=_auth)
app.include_router(spc_router, dependencies=_auth)
app.include_router(copilot_router, dependencies=_auth)
app.include_router(fleet_router, dependencies=_auth)
app.include_router(presets_router, dependencies=_auth)


@app.get("/health", include_in_schema=False)
async def health_check():
    """Liveness probe — must answer within Cloud Run's liveness timeout (2 s) under load.

    No Pub/Sub, no Blackboard, no lazy imports. Cloud Run's liveness probe never
    spins up Pub/Sub subscribers: a slow ``pubsub_manager.is_available()`` (which
    does an admin API round-trip) used to push ``/health`` over the 2 s timeout
    and trigger instance shutdowns that dropped in-flight requests.

    Contract: returns ``{"status": "healthy", "app": <name>, "version": <ver>}``
    with HTTP 200 in <50 ms. Backward-compatible with anything that already reads
    ``.status``.
    """
    return {
        "status": "healthy",
        "app": settings.app_name,
        "version": settings.version,
        "gcp_project": settings.gcp_project_id,
    }


@app.get("/healthz", include_in_schema=False)
async def healthz():
    """Startup probe — runs the full readiness check (Pub/Sub, Blackboard reload, ...).

    Cloud Run polls ``/healthz`` for the startup probe (timeout 3 s, failure
    threshold 18) and gates traffic until it returns 200. Once traffic flows,
    the liveness probe switches to ``/health`` which is the cheap variant.
    """
    from backend.core.pubsub_manager import pubsub_manager

    return {
        "status": "healthy",
        "app": settings.app_name,
        "version": settings.version,
        "gcp_project": settings.gcp_project_id,
        "pubsub_available": pubsub_manager.is_available(),
    }
