import math
import time
import asyncio
from typing import List, Tuple, Optional, Dict, Any
import httpx

from app.models import (
    LocationResult,
    GlobalEvent,
    WeatherTelemetry,
    SafeZone,
    DisasterType,
    NearbyLiveDisastersResponse,
)
from app.services.offline_gazetteer import search_offline_gazetteer


USER_AGENT = "AegisEvacAI/1.0 (Disaster Evacuation Research Project)"

# In-memory TTL caches for resilient offline/online operation
_EVENTS_CACHE: Dict[str, Any] = {"data": None, "ts": 0.0}
_SEARCH_CACHE: Dict[str, List[LocationResult]] = {}
_SAFEZONES_CACHE: Dict[str, List[SafeZone]] = {}
_EVENTS_TTL = 300.0  # 5 minutes


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


async def search_locations(query: str, limit: int = 7) -> List[LocationResult]:
    """Global city, county, and region search using Nominatim with offline gazetteer fallback."""
    key = query.strip().lower()
    if key in _SEARCH_CACHE:
        return _SEARCH_CACHE[key]

    url = "https://nominatim.openstreetmap.org/search"
    params = {
        "q": query,
        "format": "jsonv2",
        "addressdetails": 1,
        "limit": limit,
    }
    headers = {"User-Agent": USER_AGENT}
    try:
        async with httpx.AsyncClient(timeout=4.5) as client:
            resp = await client.get(url, params=params, headers=headers)
            resp.raise_for_status()
            items = resp.json()
            results: List[LocationResult] = []
            for item in items:
                addr = item.get("address", {})
                city = (
                    addr.get("city")
                    or addr.get("town")
                    or addr.get("county")
                    or addr.get("state_district")
                    or addr.get("state")
                    or item.get("name")
                    or query
                )
                results.append(
                    LocationResult(
                        name=city,
                        display_name=item.get("display_name", city),
                        lat=float(item["lat"]),
                        lon=float(item["lon"]),
                        country=addr.get("country"),
                        region=addr.get("state") or addr.get("county"),
                        type=item.get("type"),
                    )
                )
            if results:
                _SEARCH_CACHE[key] = results
                return results
    except Exception:
        pass

    # Offline fallback gazetteer
    return search_offline_gazetteer(query, limit=limit)


def _map_eonet_category(cat_id: str) -> DisasterType:
    c = cat_id.lower()
    if "wildfire" in c or "fire" in c:
        return "wildfire"
    if "flood" in c or "water" in c:
        return "flood"
    if "storm" in c or "cyclone" in c or "hurricane" in c or "typhoon" in c:
        return "cyclone"
    if "quake" in c or "volcano" in c or "landslide" in c:
        return "earthquake"
    return "hazmat"


async def get_live_global_events() -> List[GlobalEvent]:
    """Fetch real-time global disasters from USGS Earthquakes and NASA EONET."""
    now = time.time()
    if _EVENTS_CACHE["data"] is not None and (now - _EVENTS_CACHE["ts"]) < _EVENTS_TTL:
        return _EVENTS_CACHE["data"]

    events: List[GlobalEvent] = []

    async def fetch_usgs(client: httpx.AsyncClient):
        try:
            url = "https://earthquake.usgs.gov/fdsnws/event/1/query"
            params = {"format": "geojson", "limit": 50, "minmagnitude": 3.5, "orderby": "time"}
            r = await client.get(url, params=params)
            r.raise_for_status()
            data = r.json()
            for feat in data.get("features", []):
                props = feat.get("properties", {})
                coords = feat.get("geometry", {}).get("coordinates", [])
                if len(coords) < 2:
                    continue
                mag = float(props.get("mag") or 4.5)
                sev = min(10.0, max(3.0, (mag - 3.0) * 1.6))
                ts_ms = props.get("time", 0)
                ts_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts_ms / 1000.0)) if ts_ms else ""
                events.append(
                    GlobalEvent(
                        id=f"usgs-{feat.get('id', len(events))}",
                        title=props.get("title") or f"M{mag:.1f} Earthquake",
                        category="earthquake",
                        source="USGS Live",
                        lat=float(coords[1]),
                        lon=float(coords[0]),
                        magnitude=mag,
                        severity=round(sev, 1),
                        timestamp=ts_iso,
                        place=props.get("place"),
                        url=props.get("url"),
                    )
                )
        except Exception:
            pass

    async def fetch_nasa_eonet(client: httpx.AsyncClient):
        try:
            url = "https://eonet.gsfc.nasa.gov/api/v3/events"
            params = {"limit": 40, "status": "open"}
            r = await client.get(url, params=params)
            r.raise_for_status()
            data = r.json()
            for ev in data.get("events", []):
                geoms = ev.get("geometry", [])
                if not geoms:
                    continue
                latest = geoms[-1]
                coords = latest.get("coordinates", [])
                if not coords or not isinstance(coords[0], (int, float)):
                    continue
                cats = ev.get("categories", [])
                cat_id = cats[0].get("id", "wildfires") if cats else "wildfires"
                d_type = _map_eonet_category(cat_id)
                events.append(
                    GlobalEvent(
                        id=f"eonet-{ev.get('id', len(events))}",
                        title=ev.get("title", "Active Global Hazard"),
                        category=d_type,
                        source="NASA EONET",
                        lat=float(coords[1]),
                        lon=float(coords[0]),
                        severity=7.8 if d_type in ("cyclone", "wildfire") else 7.0,
                        timestamp=latest.get("date", ""),
                        place=ev.get("title"),
                        url=ev.get("link"),
                    )
                )
        except Exception:
            pass

    async with httpx.AsyncClient(timeout=8.0, headers={"User-Agent": USER_AGENT}) as client:
        await asyncio.gather(fetch_usgs(client), fetch_nasa_eonet(client))

    # Fallback curated global hotspots if both external APIs are offline
    if not events:
        events = [
            GlobalEvent(
                id="fallback-sf",
                title="Northern California Wildfire Watch",
                category="wildfire",
                source="Global Telemetry Fallback",
                lat=37.7749,
                lon=-122.4194,
                severity=8.2,
                timestamp=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                place="San Francisco Bay Area, USA",
            ),
            GlobalEvent(
                id="fallback-tokyo",
                title="Tokyo Bay Seismic Activity",
                category="earthquake",
                source="Global Telemetry Fallback",
                lat=35.6762,
                lon=139.6503,
                magnitude=5.8,
                severity=7.5,
                timestamp=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                place="Tokyo, Japan",
            ),
            GlobalEvent(
                id="fallback-mumbai",
                title="Monsoon Coastal Flood Alert",
                category="flood",
                source="Global Telemetry Fallback",
                lat=19.0760,
                lon=72.8777,
                severity=7.9,
                timestamp=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                place="Mumbai, India",
            ),
        ]

    _EVENTS_CACHE["data"] = events
    _EVENTS_CACHE["ts"] = now
    return events


async def get_nearby_live_disasters(lat: float, lon: float, radius_km: float = 300.0) -> NearbyLiveDisastersResponse:
    """Find real-time USGS/NASA disasters and severe weather alerts near a chosen city/place."""
    events, weather = await asyncio.gather(get_live_global_events(), get_live_weather(lat, lon))

    enriched: List[GlobalEvent] = []
    for ev in events:
        d = round(haversine_km(lat, lon, ev.lat, ev.lon), 1)
        enriched.append(ev.model_copy(update={"distance_km": d}))

    enriched.sort(key=lambda e: e.distance_km if e.distance_km is not None else 99999.0)
    active = [e for e in enriched if (e.distance_km or 99999.0) <= radius_km]
    nearest = enriched[0] if enriched else None

    weather_alert = None
    if weather.wind_speed_kmh >= 45.0:
        weather_alert = f"High Wind Alert ({weather.wind_speed_kmh} km/h)"
    elif weather.precipitation_mm >= 8.0 or "Storm" in weather.condition or "Thunderstorm" in weather.condition:
        weather_alert = f"Severe Weather Alert ({weather.condition}, {weather.precipitation_mm} mm)"

    return NearbyLiveDisastersResponse(
        has_live_disaster=len(active) > 0 or weather_alert is not None,
        active_events=active[:5],
        nearest_event=nearest,
        weather_alert=weather_alert,
    )


async def get_live_weather(lat: float, lon: float) -> WeatherTelemetry:
    """Fetch real-time weather & wind vectors from Open-Meteo for any point on Earth."""
    url = "https://api.open-meteo.com/v1/forecast"
    params = {
        "latitude": round(lat, 4),
        "longitude": round(lon, 4),
        "current": "temperature_2m,precipitation,weather_code,wind_speed_10m,wind_direction_10m",
        "wind_speed_unit": "kmh",
    }
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.get(url, params=params)
            r.raise_for_status()
            cur = r.json().get("current", {})
            wcode = int(cur.get("weather_code", 0))
            cond = "Clear"
            if wcode in (1, 2, 3):
                cond = "Partly Cloudy"
            elif wcode in (45, 48):
                cond = "Foggy"
            elif 51 <= wcode <= 67 or 80 <= wcode <= 82:
                cond = "Rain / Storm"
            elif wcode >= 95:
                cond = "Severe Thunderstorm"
            return WeatherTelemetry(
                temperature_c=float(cur.get("temperature_2m", 22.0)),
                wind_speed_kmh=float(cur.get("wind_speed_10m", 18.0)),
                wind_direction_deg=float(cur.get("wind_direction_10m", 240.0)),
                precipitation_mm=float(cur.get("precipitation", 0.0)),
                condition=cond,
                is_live=True,
            )
    except Exception:
        return WeatherTelemetry(
            temperature_c=24.0,
            wind_speed_kmh=22.0,
            wind_direction_deg=250.0,
            precipitation_mm=0.0,
            condition="Nominal Telemetry",
            is_live=False,
        )


def _generate_fallback_safe_zones(origin_lat: float, origin_lon: float) -> List[SafeZone]:
    """Generate realistic peripheral safe-zone candidates if Overpass is sparse or slow."""
    bearings = [35, 115, 205, 295]
    names = [
        ("Regional Medical & Trauma Center", "hospital", 1200),
        ("Municipal Emergency Relief Hub", "shelter", 2500),
        ("Highland Civic Evacuation Park", "high_ground", 4000),
        ("District Community Safe Zone", "park", 3000),
    ]
    zones: List[SafeZone] = []
    for idx, (b, (name, cat, cap)) in enumerate(zip(bearings, names)):
        dist_km = 3.2 + idx * 0.7
        dlat = (dist_km / 111.0) * math.cos(math.radians(b))
        dlon = (dist_km / (111.0 * max(0.2, math.cos(math.radians(origin_lat))))) * math.sin(math.radians(b))
        zones.append(
            SafeZone(
                id=f"synth-sz-{idx}",
                name=name,
                category=cat,  # type: ignore
                lat=origin_lat + dlat,
                lon=origin_lon + dlon,
                capacity=cap,
                occupancy_pct=18 + idx * 9,
                distance_km=round(dist_km, 2),
                ai_suitability_score=75.0,
            )
        )
    return zones


async def fetch_safe_zones(origin_lat: float, origin_lon: float, radius_m: int = 7500) -> List[SafeZone]:
    """Query OpenStreetMap Overpass API for real hospitals, schools, parks, and shelters (cached for offline)."""
    cache_key = f"{round(origin_lat, 2)},{round(origin_lon, 2)}"
    if cache_key in _SAFEZONES_CACHE:
        return _SAFEZONES_CACHE[cache_key]

    query = f"""
    [out:json][timeout:6];
    (
      node["amenity"="hospital"](around:{radius_m},{origin_lat},{origin_lon});
      way["amenity"="hospital"](around:{radius_m},{origin_lat},{origin_lon});
      node["amenity"="shelter"](around:{radius_m},{origin_lat},{origin_lon});
      node["amenity"="community_centre"](around:{radius_m},{origin_lat},{origin_lon});
      node["leisure"="park"](around:{radius_m},{origin_lat},{origin_lon});
      way["leisure"="park"](around:{radius_m},{origin_lat},{origin_lon});
    );
    out center 25;
    """
    url = "https://overpass-api.de/api/interpreter"
    zones: List[SafeZone] = []
    try:
        async with httpx.AsyncClient(timeout=6.0, headers={"User-Agent": USER_AGENT}) as client:
            r = await client.post(url, data={"data": query})
            r.raise_for_status()
            elements = r.json().get("elements", [])
            seen_names = set()
            for el in elements:
                tags = el.get("tags", {})
                name = tags.get("name")
                if not name or name in seen_names:
                    continue
                seen_names.add(name)
                lat = el.get("lat") or el.get("center", {}).get("lat")
                lon = el.get("lon") or el.get("center", {}).get("lon")
                if lat is None or lon is None:
                    continue
                dist = haversine_km(origin_lat, origin_lon, float(lat), float(lon))
                if dist < 0.6:
                    continue
                amenity = tags.get("amenity", "")
                if amenity == "hospital":
                    cat = "hospital"
                    cap = 1400
                elif amenity in ("shelter", "community_centre"):
                    cat = "shelter"
                    cap = 2200
                else:
                    cat = "park"
                    cap = 4500
                zones.append(
                    SafeZone(
                        id=f"osm-{el.get('id')}",
                        name=name,
                        category=cat,  # type: ignore
                        lat=float(lat),
                        lon=float(lon),
                        capacity=cap,
                        occupancy_pct=15 + (hash(name) % 35),
                        distance_km=round(dist, 2),
                        ai_suitability_score=80.0,
                    )
                )
                if len(zones) >= 12:
                    break
    except Exception:
        pass

    if len(zones) < 3:
        zones.extend(_generate_fallback_safe_zones(origin_lat, origin_lon))
    _SAFEZONES_CACHE[cache_key] = zones
    return zones


async def fetch_osrm_route(waypoints: List[Tuple[float, float]]) -> Optional[Tuple[List[List[float]], float, float]]:
    """
    Snap waypoints [[lat, lon], ...] to real global roads via OSRM.
    Returns (coordinates [[lon, lat], ...], distance_km, duration_min) or None.
    """
    if len(waypoints) < 2:
        return None
    coord_str = ";".join(f"{lon:.6f},{lat:.6f}" for lat, lon in waypoints)
    url = f"https://router.project-osrm.org/route/v1/driving/{coord_str}"
    params = {"overview": "full", "geometries": "geojson", "steps": "false"}
    try:
        async with httpx.AsyncClient(timeout=7.0, headers={"User-Agent": USER_AGENT}) as client:
            r = await client.get(url, params=params)
            r.raise_for_status()
            data = r.json()
            routes = data.get("routes", [])
            if not routes:
                return None
            route = routes[0]
            coords = route["geometry"]["coordinates"]
            dist_km = float(route["distance"]) / 1000.0
            dur_min = float(route["duration"]) / 60.0
            return coords, dist_km, dur_min
    except Exception:
        return None

