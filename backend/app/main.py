import os
from pathlib import Path
from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from typing import List

from app.models import (
    LocationResult,
    GlobalEvent,
    WeatherTelemetry,
    EvacuationRequest,
    EvacuationResponse,
    NearbyLiveDisastersResponse,
)
from app.services.global_data import (
    search_locations,
    get_live_global_events,
    get_live_weather,
    get_nearby_live_disasters,
)
from app.services.ai_engine import compute_evacuation_plan


app = FastAPI(
    title="AEGIS-EVAC AI — Global Disaster Evacuation Engine",
    version="1.0.0",
    description="Real-time AI-based hazard-aware disaster evacuation route planning for any city or county worldwide.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
async def health():
    return {"status": "online", "engine": "AEGIS-EVAC AI v1.0", "global_coverage": True}


@app.get("/api/search", response_model=List[LocationResult])
async def search_city(q: str = Query(..., min_length=2, description="City, county, or address worldwide")):
    return await search_locations(q)


@app.get("/api/events/live", response_model=List[GlobalEvent])
async def live_events():
    return await get_live_global_events()


@app.get("/api/events/nearby", response_model=NearbyLiveDisastersResponse)
async def nearby_events(
    lat: float = Query(...),
    lon: float = Query(...),
    radius_km: float = Query(300.0, ge=10.0, le=2000.0),
):
    return await get_nearby_live_disasters(lat, lon, radius_km)


@app.get("/api/weather", response_model=WeatherTelemetry)
async def live_weather(lat: float = Query(...), lon: float = Query(...)):
    return await get_live_weather(lat, lon)


@app.post("/api/evacuate", response_model=EvacuationResponse)
async def evacuate(req: EvacuationRequest):
    return await compute_evacuation_plan(req)


# Serve built React frontend in unified production deployment
_DIST_DIR = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if not _DIST_DIR.exists():
    # Also support Docker layout where static files sit in ./static
    _ALT_DIR = Path(__file__).resolve().parents[1] / "static"
    if _ALT_DIR.exists():
        _DIST_DIR = _ALT_DIR

if _DIST_DIR.exists():
    _ASSETS_DIR = _DIST_DIR / "assets"
    if _ASSETS_DIR.exists():
        app.mount("/assets", StaticFiles(directory=str(_ASSETS_DIR)), name="assets")

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        candidate = _DIST_DIR / full_path
        if full_path and candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(_DIST_DIR / "index.html"))

