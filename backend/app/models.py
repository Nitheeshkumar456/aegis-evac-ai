from typing import List, Optional, Literal, Dict, Any
from pydantic import BaseModel, Field


DisasterType = Literal["wildfire", "flood", "earthquake", "cyclone", "hazmat"]


class LocationResult(BaseModel):
    name: str
    display_name: str
    lat: float
    lon: float
    country: Optional[str] = None
    region: Optional[str] = None
    type: Optional[str] = None


class GlobalEvent(BaseModel):
    id: str
    title: str
    category: DisasterType
    source: str
    lat: float
    lon: float
    magnitude: Optional[float] = None
    severity: float = Field(ge=1.0, le=10.0)
    timestamp: str
    place: Optional[str] = None
    url: Optional[str] = None
    distance_km: Optional[float] = None


class NearbyLiveDisastersResponse(BaseModel):
    has_live_disaster: bool
    active_events: List[GlobalEvent]
    nearest_event: Optional[GlobalEvent] = None
    weather_alert: Optional[str] = None


class WeatherTelemetry(BaseModel):
    temperature_c: float
    wind_speed_kmh: float
    wind_direction_deg: float
    precipitation_mm: float
    condition: str
    is_live: bool = True


class SafeZone(BaseModel):
    id: str
    name: str
    category: Literal["hospital", "shelter", "park", "high_ground"]
    lat: float
    lon: float
    capacity: int
    occupancy_pct: int
    distance_km: float
    ai_suitability_score: float
    is_best_shelter: bool = False


class HazardZone(BaseModel):
    center_lat: float
    center_lon: float
    disaster_type: DisasterType
    severity: float
    radius_km: float
    projected_radius_km: float
    wind_speed_kmh: float
    wind_direction_deg: float
    core_polygon: List[List[float]]       # [[lon, lat], ...]
    projected_polygon: List[List[float]]  # [[lon, lat], ...] at T+time_horizon


class RouteOption(BaseModel):
    id: str
    name: str
    strategy: Literal["ai_optimal", "contingency", "naive_shortest"]
    coordinates: List[List[float]]  # [[lon, lat], ...]
    distance_km: float
    duration_min: float
    safety_score: float = Field(ge=0.0, le=100.0)
    max_hazard_exposure: float = Field(ge=0.0, le=100.0)
    avg_hazard_exposure: float = Field(ge=0.0, le=100.0)
    congestion_index: float = Field(ge=0.0, le=1.0)
    color: str
    target_shelter: str
    target_shelter_id: Optional[str] = None
    is_best_safest_shortest: bool = False
    summary: str


class EvacuationRequest(BaseModel):
    city_name: Optional[str] = "San Francisco, CA"
    origin_lat: float
    origin_lon: float
    hazard_lat: float
    hazard_lon: float
    disaster_type: DisasterType = "wildfire"
    severity: float = Field(default=7.5, ge=1.0, le=10.0)
    wind_speed_kmh: Optional[float] = None
    wind_direction_deg: Optional[float] = None
    time_horizon_min: int = Field(default=30, ge=5, le=120)


class AIBriefing(BaseModel):
    headline: str
    threat_level: Literal["LOW", "MODERATE", "HIGH", "CRITICAL"]
    risk_reduction_pct: float
    recommended_action: str
    wind_impact_note: str
    bottleneck_warning: str
    evacuee_throughput_per_hr: int


class EvacuationResponse(BaseModel):
    city_name: str
    origin: List[float]  # [lon, lat]
    hazard_zones: List[HazardZone]
    safe_zones: List[SafeZone]
    selected_safe_zone: SafeZone
    routes: List[RouteOption]
    weather: WeatherTelemetry
    ai_briefing: AIBriefing
    heatmap_points: List[Dict[str, Any]]
    computation_ms: int

