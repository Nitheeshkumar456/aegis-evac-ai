import math
import time
import asyncio
from typing import List, Tuple, Dict, Any
import networkx as nx
import numpy as np

from app.models import (
    EvacuationRequest,
    EvacuationResponse,
    HazardZone,
    RouteOption,
    SafeZone,
    AIBriefing,
    WeatherTelemetry,
    DisasterType,
)
from app.services.global_data import (
    haversine_km,
    get_live_weather,
    fetch_safe_zones,
    fetch_osrm_route,
)


def _latlon_to_km(lat: float, lon: float, ref_lat: float, ref_lon: float) -> Tuple[float, float]:
    km_per_lat = 111.32
    km_per_lon = 111.32 * max(0.2, math.cos(math.radians(ref_lat)))
    x = (lon - ref_lon) * km_per_lon
    y = (lat - ref_lat) * km_per_lat
    return x, y


def _km_to_latlon(x: float, y: float, ref_lat: float, ref_lon: float) -> Tuple[float, float]:
    km_per_lat = 111.32
    km_per_lon = 111.32 * max(0.2, math.cos(math.radians(ref_lat)))
    lat = ref_lat + (y / km_per_lat)
    lon = ref_lon + (x / km_per_lon)
    return lat, lon


def _hazard_params(
    disaster_type: DisasterType,
    severity: float,
    wind_speed_kmh: float,
    wind_dir_deg: float,
    time_horizon_min: int,
) -> Tuple[float, float, float, float]:
    """Return (base_radius_km, projected_radius_km, wind_elongation, downwind_rad)."""
    base_map = {
        "wildfire": 0.65 + severity * 0.14,
        "flood": 0.75 + severity * 0.16,
        "earthquake": 0.90 + severity * 0.18,
        "cyclone": 1.10 + severity * 0.22,
        "hazmat": 0.55 + severity * 0.13,
    }
    base_r = base_map.get(disaster_type, 1.0)
    spread_rate_km_per_hr = {
        "wildfire": 1.2 + wind_speed_kmh * 0.045,
        "flood": 0.9 + severity * 0.12,
        "earthquake": 0.4 + severity * 0.06,  # aftershock / structural collapse perimeter
        "cyclone": 1.8 + wind_speed_kmh * 0.04,
        "hazmat": 1.0 + wind_speed_kmh * 0.055,
    }.get(disaster_type, 1.0)

    proj_r = base_r + spread_rate_km_per_hr * (time_horizon_min / 60.0)
    # Wind blows FROM wind_dir_deg, so downwind vector is wind_dir_deg + 180
    downwind_rad = math.radians((wind_dir_deg + 180.0) % 360.0)
    wind_factor = 1.0
    if disaster_type in ("wildfire", "hazmat", "cyclone"):
        wind_factor = 1.0 + min(1.35, wind_speed_kmh / 35.0)
    return base_r, proj_r, wind_factor, downwind_rad


def _build_hazard_polygon(
    center_lat: float,
    center_lon: float,
    radius_km: float,
    wind_factor: float,
    downwind_rad: float,
    disaster_type: DisasterType,
    n_pts: int = 36,
) -> List[List[float]]:
    """Build a wind-warped hazard polygon in [[lon, lat], ...] format."""
    pts: List[List[float]] = []
    # Compass bearing 0=North (+y), 90=East (+x)
    ux = math.sin(downwind_rad)
    uy = math.cos(downwind_rad)

    for i in range(n_pts + 1):
        theta = (2.0 * math.pi * i) / n_pts
        dx = math.sin(theta)
        dy = math.cos(theta)
        align = dx * ux + dy * uy  # -1 upwind, +1 downwind
        if align > 0:
            r = radius_km * (1.0 + (wind_factor - 1.0) * (align ** 1.4))
        else:
            r = radius_km * max(0.65, 1.0 + 0.15 * align)
        if disaster_type == "earthquake":
            r *= 1.0 + 0.08 * math.sin(4 * theta)
        lat, lon = _km_to_latlon(dx * r, dy * r, center_lat, center_lon)
        pts.append([round(lon, 6), round(lat, 6)])
    return pts


def _point_hazard_risk(
    x: float,
    y: float,
    hx: float,
    hy: float,
    base_r: float,
    proj_r: float,
    wind_factor: float,
    downwind_rad: float,
    severity: float,
) -> float:
    """Compute normalized hazard risk [0..100] at local km coordinates (x, y)."""
    dx = x - hx
    dy = y - hy
    dist = math.hypot(dx, dy)
    if dist < 1e-6:
        return 100.0
    ux = math.sin(downwind_rad)
    uy = math.cos(downwind_rad)
    align = (dx * ux + dy * uy) / dist
    eff_proj_r = proj_r * (1.0 + max(0.0, align) * (wind_factor - 1.0))

    # Smooth Gaussian + core decay
    if dist <= base_r * 0.75:
        return 100.0
    sigma = max(0.35, eff_proj_r * 0.62)
    risk = 100.0 * math.exp(-((dist - base_r * 0.4) ** 2) / (2.0 * sigma ** 2))
    risk *= 0.7 + 0.03 * severity
    return float(min(100.0, max(0.0, risk)))


def _score_safe_zones(
    safe_zones: List[SafeZone],
    origin_lat: float,
    origin_lon: float,
    hazard_lat: float,
    hazard_lon: float,
    base_r: float,
    proj_r: float,
    wind_factor: float,
    downwind_rad: float,
    severity: float,
) -> List[SafeZone]:
    hx, hy = _latlon_to_km(hazard_lat, hazard_lon, origin_lat, origin_lon)
    scored: List[SafeZone] = []
    for sz in safe_zones:
        sx, sy = _latlon_to_km(sz.lat, sz.lon, origin_lat, origin_lon)
        risk_at_sz = _point_hazard_risk(
            sx, sy, hx, hy, base_r, proj_r, wind_factor, downwind_rad, severity
        )
        dist = haversine_km(origin_lat, origin_lon, sz.lat, sz.lon)
        cat_bonus = {"hospital": 12.0, "shelter": 14.0, "high_ground": 10.0, "park": 6.0}.get(sz.category, 5.0)
        cap_bonus = min(10.0, sz.capacity / 400.0) * (1.0 - sz.occupancy_pct / 100.0)
        # Penalize heavily if shelter is in or near the hazard cone
        suitability = 95.0 - risk_at_sz * 1.15 - dist * 2.2 + cat_bonus + cap_bonus
        suitability = float(min(99.5, max(5.0, suitability)))
        scored.append(
            sz.model_copy(
                update={
                    "distance_km": round(dist, 2),
                    "ai_suitability_score": round(suitability, 1),
                }
            )
        )
    scored.sort(key=lambda z: z.ai_suitability_score, reverse=True)
    return scored


def _astar_corridor(
    origin_lat: float,
    origin_lon: float,
    target_lat: float,
    target_lon: float,
    hx: float,
    hy: float,
    base_r: float,
    proj_r: float,
    wind_factor: float,
    downwind_rad: float,
    severity: float,
    risk_weight: float,
    penalty_nodes: set,
) -> List[Tuple[float, float]]:
    """Run A* on a 21x21 tactical local grid to compute safe avoidance waypoints."""
    tx, ty = _latlon_to_km(target_lat, target_lon, origin_lat, origin_lon)
    xs = [0.0, tx, hx]
    ys = [0.0, ty, hy]
    pad = max(3.5, proj_r * 1.6)
    min_x, max_x = min(xs) - pad, max(xs) + pad
    min_y, max_y = min(ys) - pad, max(ys) + pad

    n = 21
    gx = np.linspace(min_x, max_x, n)
    gy = np.linspace(min_y, max_y, n)

    def nearest_idx(px: float, py: float) -> Tuple[int, int]:
        ix = int(np.argmin(np.abs(gx - px)))
        iy = int(np.argmin(np.abs(gy - py)))
        return ix, iy

    start = nearest_idx(0.0, 0.0)
    goal = nearest_idx(tx, ty)

    G = nx.Graph()
    node_risk: Dict[Tuple[int, int], float] = {}
    for i in range(n):
        for j in range(n):
            r = _point_hazard_risk(
                float(gx[i]), float(gy[j]), hx, hy, base_r, proj_r, wind_factor, downwind_rad, severity
            )
            node_risk[(i, j)] = r
            G.add_node((i, j))

    dirs = [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)]
    for i in range(n):
        for j in range(n):
            for di, dj in dirs:
                ni, nj = i + di, j + dj
                if 0 <= ni < n and 0 <= nj < n:
                    dist_step = math.hypot(float(gx[ni] - gx[i]), float(gy[nj] - gy[j]))
                    avg_r = 0.5 * (node_risk[(i, j)] + node_risk[(ni, nj)])
                    pen = 1.8 if (ni, nj) in penalty_nodes else 0.0
                    # Exponential penalty for entering high-risk zone
                    hazard_cost = risk_weight * ((avg_r / 100.0) ** 1.6) * dist_step
                    G.add_edge((i, j), (ni, nj), weight=dist_step + hazard_cost + pen)

    def heuristic(u: Tuple[int, int], v: Tuple[int, int]) -> float:
        return math.hypot(float(gx[u[0]] - gx[v[0]]), float(gy[u[1]] - gy[v[1]]))

    path = nx.astar_path(G, start, goal, heuristic=heuristic, weight="weight")

    # Record intermediate nodes for contingency diversification
    if len(path) > 4:
        for node in path[2:-2]:
            penalty_nodes.add(node)

    # Sample up to 3 strategic intermediate waypoints + exact origin & target
    waypoints: List[Tuple[float, float]] = [(origin_lat, origin_lon)]
    if len(path) >= 6:
        idxs = [len(path) // 4, len(path) // 2, (3 * len(path)) // 4]
        for idx in idxs:
            ix, iy = path[idx]
            lat, lon = _km_to_latlon(float(gx[ix]), float(gy[iy]), origin_lat, origin_lon)
            waypoints.append((lat, lon))
    waypoints.append((target_lat, target_lon))
    return waypoints


def _evaluate_route_risk(
    coords_lonlat: List[List[float]],
    origin_lat: float,
    origin_lon: float,
    hx: float,
    hy: float,
    base_r: float,
    proj_r: float,
    wind_factor: float,
    downwind_rad: float,
    severity: float,
) -> Tuple[float, float, float]:
    """Return (safety_score, max_hazard_exposure, avg_hazard_exposure) for a route geometry."""
    if not coords_lonlat:
        return 50.0, 50.0, 50.0
    step = max(1, len(coords_lonlat) // 60)
    risks: List[float] = []
    for lon, lat in coords_lonlat[::step]:
        x, y = _latlon_to_km(lat, lon, origin_lat, origin_lon)
        r = _point_hazard_risk(x, y, hx, hy, base_r, proj_r, wind_factor, downwind_rad, severity)
        risks.append(r)
    max_r = max(risks) if risks else 0.0
    avg_r = sum(risks) / len(risks) if risks else 0.0
    safety = max(2.0, min(99.4, 100.0 - (0.58 * max_r + 0.42 * avg_r)))
    return round(safety, 1), round(max_r, 1), round(avg_r, 1)


async def compute_evacuation_plan(req: EvacuationRequest) -> EvacuationResponse:
    t0 = time.perf_counter()

    # Fetch live weather & real OSM safe zones concurrently
    weather_task = get_live_weather(req.hazard_lat, req.hazard_lon)
    zones_task = fetch_safe_zones(req.origin_lat, req.origin_lon)
    weather, raw_zones = await asyncio.gather(weather_task, zones_task)

    wind_speed = req.wind_speed_kmh if req.wind_speed_kmh is not None else weather.wind_speed_kmh
    wind_dir = req.wind_direction_deg if req.wind_direction_deg is not None else weather.wind_direction_deg

    base_r, proj_r, wind_factor, downwind_rad = _hazard_params(
        req.disaster_type, req.severity, wind_speed, wind_dir, req.time_horizon_min
    )

    hx, hy = _latlon_to_km(req.hazard_lat, req.hazard_lon, req.origin_lat, req.origin_lon)

    scored_zones = _score_safe_zones(
        raw_zones,
        req.origin_lat,
        req.origin_lon,
        req.hazard_lat,
        req.hazard_lon,
        base_r,
        proj_r,
        wind_factor,
        downwind_rad,
        req.severity,
    )
    # Select up to 4 spatially diverse safest shelters away from the disaster
    diverse_zones: List[SafeZone] = []
    for sz in scored_zones:
        if all(haversine_km(sz.lat, sz.lon, dz.lat, dz.lon) >= 0.65 for dz in diverse_zones):
            diverse_zones.append(sz)
        if len(diverse_zones) >= 4:
            break
    if not diverse_zones:
        diverse_zones = scored_zones[:4]

    # Compute AI hazard-avoidance corridors via A* for each top shelter + naive baseline
    used_nodes: set = set()
    shelter_waypoints: List[List[Tuple[float, float]]] = []
    for idx, sz in enumerate(diverse_zones):
        wps = _astar_corridor(
            req.origin_lat,
            req.origin_lon,
            sz.lat,
            sz.lon,
            hx,
            hy,
            base_r,
            proj_r,
            wind_factor,
            downwind_rad,
            req.severity,
            risk_weight=28.0 if idx == 0 else 24.0,
            penalty_nodes=used_nodes,
        )
        shelter_waypoints.append(wps)

    # Naive shortest baseline targets the nearest shelter ignoring hazard
    nearest_zone = min(diverse_zones, key=lambda z: z.distance_km)
    naive_waypoints = [(req.origin_lat, req.origin_lon), (nearest_zone.lat, nearest_zone.lon)]

    # Snap all corridors to REAL global roads via OSRM in parallel
    osrm_results = await asyncio.gather(
        *[fetch_osrm_route(wps) for wps in shelter_waypoints],
        fetch_osrm_route(naive_waypoints),
    )
    osrm_shelters = osrm_results[:-1]
    osrm_naive = osrm_results[-1]

    def build_route_option(
        rid: str,
        name: str,
        strategy: Any,
        osrm_res: Any,
        fallback_wps: List[Tuple[float, float]],
        color: str,
        target_name: str,
        target_id: str,
        congestion: float,
        summary: str,
    ) -> RouteOption:
        if osrm_res is not None:
            coords, dist_km, dur_min = osrm_res
        else:
            coords = [[round(lon, 6), round(lat, 6)] for lat, lon in fallback_wps]
            dist_km = sum(
                haversine_km(fallback_wps[i][0], fallback_wps[i][1], fallback_wps[i + 1][0], fallback_wps[i + 1][1])
                for i in range(len(fallback_wps) - 1)
            )
            dur_min = (dist_km / 38.0) * 60.0

        safety, max_exp, avg_exp = _evaluate_route_risk(
            coords,
            req.origin_lat,
            req.origin_lon,
            hx,
            hy,
            base_r,
            proj_r,
            wind_factor,
            downwind_rad,
            req.severity,
        )
        adj_dur = dur_min * (1.0 + congestion * 0.35)
        return RouteOption(
            id=rid,
            name=name,
            strategy=strategy,
            coordinates=coords,
            distance_km=round(dist_km, 2),
            duration_min=round(adj_dur, 1),
            safety_score=safety,
            max_hazard_exposure=max_exp,
            avg_hazard_exposure=avg_exp,
            congestion_index=round(congestion, 2),
            color=color,
            target_shelter=target_name,
            target_shelter_id=target_id,
            summary=summary,
        )

    alt_colors = ["#38bdf8", "#a855f7", "#f59e0b", "#60a5fa"]
    safe_routes: List[RouteOption] = []
    for idx, (sz, osrm_res, wps) in enumerate(zip(diverse_zones, osrm_shelters, shelter_waypoints)):
        r_opt = build_route_option(
            f"route-shelter-{idx + 1}",
            f"Safe Corridor → {sz.name}",
            "contingency" if idx > 0 else "ai_optimal",
            osrm_res,
            wps,
            alt_colors[idx % len(alt_colors)],
            sz.name,
            sz.id,
            0.20 + idx * 0.06,
            f"Hazard-avoidance route to {sz.name} ({sz.category}), steering away from T+{req.time_horizon_min}m spread.",
        )
        safe_routes.append(r_opt)

    # Identify the SHORTEST route among all SAFEST routes:
    # Include all AI safe routes within 10 safety points of the peak safety score, then strictly pick the shortest distance
    max_safety = max(r.safety_score for r in safe_routes)
    safest_tier = [r for r in safe_routes if r.safety_score >= max_safety - 10.0]
    best_route = min(safest_tier, key=lambda r: (r.distance_km, r.duration_min))

    # Highlight winning route & shelter
    highlighted_routes: List[RouteOption] = []
    for r in safe_routes:
        if r.id == best_route.id:
            highlighted_routes.append(
                r.model_copy(
                    update={
                        "strategy": "ai_optimal",
                        "color": "#00ffaa",
                        "is_best_safest_shortest": True,
                        "name": f"★ Safest & Shortest → {r.target_shelter}",
                    }
                )
            )
        else:
            highlighted_routes.append(
                r.model_copy(update={"strategy": "contingency", "is_best_safest_shortest": False})
            )

    # Put the winning Shortest-among-Safest route first, then other safe routes sorted by shortest distance
    highlighted_routes.sort(key=lambda r: (0 if r.is_best_safest_shortest else 1, r.distance_km, -r.safety_score))
    ai_route = highlighted_routes[0]
    cont_route = highlighted_routes[1] if len(highlighted_routes) > 1 else ai_route

    naive_route = build_route_option(
        "route-naive",
        "Baseline Shortest Path (Unaware)",
        "naive_shortest",
        osrm_naive,
        naive_waypoints,
        "#ff3b5c",
        nearest_zone.name,
        nearest_zone.id,
        0.68,
        "Direct shortest-distance route ignoring active hazard propagation and downwind plume.",
    )

    # Update safe_zones with is_best_shelter flag
    updated_zones: List[SafeZone] = []
    best_shelter_obj = diverse_zones[0]
    for sz in scored_zones[:8]:
        is_best = sz.id == ai_route.target_shelter_id
        sz_upd = sz.model_copy(update={"is_best_shelter": is_best})
        if is_best:
            best_shelter_obj = sz_upd
        updated_zones.append(sz_upd)
    primary_zone = best_shelter_obj

    # Build hazard polygons & heatmap grid
    core_poly = _build_hazard_polygon(
        req.hazard_lat, req.hazard_lon, base_r, wind_factor, downwind_rad, req.disaster_type
    )
    proj_poly = _build_hazard_polygon(
        req.hazard_lat, req.hazard_lon, proj_r, wind_factor, downwind_rad, req.disaster_type
    )
    hazard_zone = HazardZone(
        center_lat=req.hazard_lat,
        center_lon=req.hazard_lon,
        disaster_type=req.disaster_type,
        severity=req.severity,
        radius_km=round(base_r, 2),
        projected_radius_km=round(proj_r, 2),
        wind_speed_kmh=round(wind_speed, 1),
        wind_direction_deg=round(wind_dir, 1),
        core_polygon=core_poly,
        projected_polygon=proj_poly,
    )

    heatmap_points: List[Dict[str, Any]] = []
    grid_span = max(3.0, proj_r * 1.45)
    for gx_val in np.linspace(hx - grid_span, hx + grid_span, 16):
        for gy_val in np.linspace(hy - grid_span, hy + grid_span, 16):
            r_val = _point_hazard_risk(
                float(gx_val),
                float(gy_val),
                hx,
                hy,
                base_r,
                proj_r,
                wind_factor,
                downwind_rad,
                req.severity,
            )
            if r_val >= 8.0:
                lat_p, lon_p = _km_to_latlon(float(gx_val), float(gy_val), req.origin_lat, req.origin_lon)
                heatmap_points.append({"lat": round(lat_p, 5), "lon": round(lon_p, 5), "weight": round(r_val / 100.0, 3)})

    # Compute AI Briefing
    risk_reduction = 0.0
    if naive_route.avg_hazard_exposure > 0.1:
        risk_reduction = max(
            0.0,
            ((naive_route.avg_hazard_exposure - ai_route.avg_hazard_exposure) / naive_route.avg_hazard_exposure) * 100.0,
        )
    elif ai_route.safety_score > naive_route.safety_score:
        risk_reduction = ai_route.safety_score - naive_route.safety_score

    threat_level = "MODERATE"
    if req.severity >= 8.5 or naive_route.max_hazard_exposure >= 80:
        threat_level = "CRITICAL"
    elif req.severity >= 6.5 or naive_route.max_hazard_exposure >= 50:
        threat_level = "HIGH"
    elif req.severity < 4.0:
        threat_level = "LOW"

    briefing = AIBriefing(
        headline=f"{req.disaster_type.upper()} EVACUATION CORRIDOR ACTIVE — {req.city_name}",
        threat_level=threat_level,  # type: ignore
        risk_reduction_pct=round(risk_reduction, 1),
        recommended_action=(
            f"Deploy immediate evacuation via {ai_route.name} to {primary_zone.name} "
            f"({ai_route.distance_km} km, ~{ai_route.duration_min} min). "
            f"Divert overflow traffic onto {cont_route.name}."
        ),
        wind_impact_note=(
            f"Live wind {round(wind_speed, 1)} km/h from {round(wind_dir)}° drives "
            f"{req.disaster_type} expansion {round((wind_factor - 1.0) * 100)}% faster downwind."
        ),
        bottleneck_warning=(
            f"Naive shortest path incurs {naive_route.max_hazard_exposure}% peak hazard exposure; "
            f"AI corridor maintains {ai_route.safety_score}% safety score."
        ),
        evacuee_throughput_per_hr=int(2400 * (1.0 - ai_route.congestion_index * 0.45)),
    )

    elapsed_ms = int((time.perf_counter() - t0) * 1000)

    return EvacuationResponse(
        city_name=req.city_name or "Selected Region",
        origin=[round(req.origin_lon, 6), round(req.origin_lat, 6)],
        hazard_zones=[hazard_zone],
        safe_zones=updated_zones,
        selected_safe_zone=primary_zone,
        routes=highlighted_routes + [naive_route],
        weather=weather,
        ai_briefing=briefing,
        heatmap_points=heatmap_points,
        computation_ms=elapsed_ms,
    )

