import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  Flame,
  Waves,
  Activity,
  Wind,
  Biohazard,
  Search,
  Globe,
  ShieldCheck,
  AlertTriangle,
  Navigation,
  Crosshair,
  MapPin,
  Cpu,
  Radio,
  Compass,
  Clock,
  Users,
  Thermometer,
  CloudRain,
  RotateCw,
  Zap,
} from 'lucide-react'
import TacticalMap from './components/TacticalMap'

const DISASTER_TYPES = [
  { id: 'wildfire', label: 'Wildfire', icon: Flame, color: 'text-orange-400', border: 'border-orange-500/50 bg-orange-500/15' },
  { id: 'flood', label: 'Flood', icon: Waves, color: 'text-sky-400', border: 'border-sky-500/50 bg-sky-500/15' },
  { id: 'earthquake', label: 'Quake', icon: Activity, color: 'text-rose-400', border: 'border-rose-500/50 bg-rose-500/15' },
  { id: 'cyclone', label: 'Cyclone', icon: Wind, color: 'text-fuchsia-400', border: 'border-fuchsia-500/50 bg-fuchsia-500/15' },
  { id: 'hazmat', label: 'Hazmat', icon: Biohazard, color: 'text-lime-400', border: 'border-lime-500/50 bg-lime-500/15' },
]

const GLOBAL_PRESETS = [
  { name: 'San Francisco, USA', lat: 37.7749, lon: -122.4194, type: 'wildfire' },
  { name: 'Tokyo, Japan', lat: 35.6762, lon: 139.6503, type: 'earthquake' },
  { name: 'London, UK', lat: 51.5074, lon: -0.1278, type: 'flood' },
  { name: 'Mumbai, India', lat: 19.076, lon: 72.8777, type: 'cyclone' },
  { name: 'Miami-Dade, USA', lat: 25.7617, lon: -80.1918, type: 'cyclone' },
  { name: 'Sydney, Australia', lat: -33.8688, lon: 151.2093, type: 'wildfire' },
]

function offsetCoords(lat, lon, dLatKm, dLonKm) {
  const newLat = lat + dLatKm / 111.32
  const newLon = lon + dLonKm / (111.32 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)))
  return { lat: newLat, lon: newLon }
}

export default function App() {
  const [cityName, setCityName] = useState('San Francisco, USA')
  const [origin, setOrigin] = useState({ lat: 37.7749, lon: -122.4194 })
  const [hazardCenter, setHazardCenter] = useState(() => offsetCoords(37.7749, -122.4194, 0.95, 1.05))
  const [disasterType, setDisasterType] = useState('wildfire')
  const [severity, setSeverity] = useState(7.8)
  const [timeHorizon, setTimeHorizon] = useState(30)
  const [interactionMode, setInteractionMode] = useState('inspect') // inspect | hazard | origin
  const [selectedRouteId, setSelectedRouteId] = useState('route-ai-optimal')
  const [orbitActive, setOrbitActive] = useState(false)

  const [evacData, setEvacData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [globalEvents, setGlobalEvents] = useState([])
  const [nearbyLive, setNearbyLive] = useState(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [flyTarget, setFlyTarget] = useState(null)

  const searchTimeoutRef = useRef(null)

  // Compute AI Evacuation Plan
  const runEvacuation = useCallback(
    async (
      targetCity = cityName,
      orig = origin,
      haz = hazardCenter,
      dType = disasterType,
      sev = severity,
      horizon = timeHorizon
    ) => {
      setLoading(true)
      try {
        const res = await fetch('/api/evacuate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            city_name: targetCity,
            origin_lat: orig.lat,
            origin_lon: orig.lon,
            hazard_lat: haz.lat,
            hazard_lon: haz.lon,
            disaster_type: dType,
            severity: sev,
            time_horizon_min: horizon,
          }),
        })
        if (res.ok) {
          const data = await res.json()
          setEvacData(data)
          const best = (data.routes || []).find((r) => r.is_best_safest_shortest) || data.routes?.[0]
          if (best) setSelectedRouteId(best.id)
        }
      } catch (err) {
        console.error('Evacuation API error:', err)
      } finally {
        setLoading(false)
      }
    },
    [cityName, origin, hazardCenter, disasterType, severity, timeHorizon]
  )

  // Initial load: fetch live global events & compute initial evacuation plan
  useEffect(() => {
    fetch('/api/events/live')
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data)) setGlobalEvents(data)
      })
      .catch(() => {})

    fetch(`/api/events/nearby?lat=${origin.lat}&lon=${origin.lon}&radius_km=300`)
      .then((r) => r.json())
      .then((data) => {
        if (data && typeof data.has_live_disaster === 'boolean') setNearbyLive(data)
      })
      .catch(() => {})

    runEvacuation()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Global City/County Search with debounce
  useEffect(() => {
    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current)
    if (!searchQuery || searchQuery.trim().length < 2) {
      setSearchResults([])
      return
    }
    setSearching(true)
    searchTimeoutRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(searchQuery.trim())}`)
        if (res.ok) {
          const data = await res.json()
          setSearchResults(data)
        }
      } catch {
        setSearchResults([])
      } finally {
        setSearching(false)
      }
    }, 350)
  }, [searchQuery])

  const selectCity = async (name, lat, lon, dType = disasterType) => {
    const newOrigin = { lat, lon }
    let newHazard = offsetCoords(lat, lon, 0.9, 1.0)
    let activeType = dType
    let activeSev = severity

    setCityName(name)
    setOrigin(newOrigin)
    setSearchQuery('')
    setSearchResults([])
    setOrbitActive(false)
    setFlyTarget({ lat, lon, zoom: 12.6, pitch: 50, bearing: -16, ts: Date.now() })

    try {
      const nbRes = await fetch(`/api/events/nearby?lat=${lat}&lon=${lon}&radius_km=300`)
      if (nbRes.ok) {
        const nbData = await nbRes.json()
        setNearbyLive(nbData)
        if (nbData.active_events && nbData.active_events.length > 0) {
          const liveEv = nbData.active_events[0]
          activeType = liveEv.category
          activeSev = liveEv.severity || 7.5
          if ((liveEv.distance_km ?? 999) <= 18) {
            newHazard = { lat: liveEv.lat, lon: liveEv.lon }
          } else {
            // Project local hazard perimeter in the bearing of the live regional disaster
            const dLat = liveEv.lat - lat
            const dLon = liveEv.lon - lon
            const norm = Math.hypot(dLat, dLon) || 1
            newHazard = offsetCoords(lat, lon, (dLat / norm) * 1.4, (dLon / norm) * 1.4)
          }
        }
      }
    } catch {
      // keep default hazard offset if nearby check fails
    }

    setHazardCenter(newHazard)
    setDisasterType(activeType)
    setSeverity(activeSev)
    runEvacuation(name, newOrigin, newHazard, activeType, activeSev, timeHorizon)
  }

  const handleSelectGlobalEvent = useCallback(
    (ev) => {
      const label = ev.place || ev.title
      const newOrigin = offsetCoords(ev.lat, ev.lon, -1.1, -0.9)
      const newHazard = { lat: ev.lat, lon: ev.lon }
      setCityName(label)
      setOrigin(newOrigin)
      setHazardCenter(newHazard)
      setDisasterType(ev.category)
      setSeverity(ev.severity || 7.5)
      setOrbitActive(false)
      setFlyTarget({ lat: ev.lat, lon: ev.lon, zoom: 12.4, pitch: 52, bearing: -12, ts: Date.now() })
      setNearbyLive({
        has_live_disaster: true,
        active_events: [{ ...ev, distance_km: 0 }],
        nearest_event: { ...ev, distance_km: 0 },
        weather_alert: null,
      })
      runEvacuation(label, newOrigin, newHazard, ev.category, ev.severity || 7.5, timeHorizon)
    },
    [runEvacuation, timeHorizon]
  )

  const handleMapClick = useCallback(
    ({ lat, lon }) => {
      if (interactionMode === 'hazard') {
        const newHaz = { lat, lon }
        setHazardCenter(newHaz)
        setInteractionMode('inspect')
        runEvacuation(cityName, origin, newHaz, disasterType, severity, timeHorizon)
      } else if (interactionMode === 'origin') {
        const newOrig = { lat, lon }
        setOrigin(newOrig)
        setInteractionMode('inspect')
        runEvacuation(cityName, newOrig, hazardCenter, disasterType, severity, timeHorizon)
      }
    },
    [interactionMode, cityName, origin, hazardCenter, disasterType, severity, timeHorizon, runEvacuation]
  )

  const handleGlobalWatch = () => {
    setOrbitActive(false)
    setFlyTarget({ lat: 20, lon: 10, zoom: 1.75, pitch: 15, bearing: 0, ts: Date.now() })
  }

  const threatBadgeColor = {
    CRITICAL: 'bg-rose-500/20 text-rose-300 border-rose-500/50',
    HIGH: 'bg-orange-500/20 text-orange-300 border-orange-500/50',
    MODERATE: 'bg-amber-500/20 text-amber-300 border-amber-500/50',
    LOW: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50',
  }[evacData?.ai_briefing?.threat_level || 'MODERATE']

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#050811] text-slate-100 select-none">
      {/* FULLSCREEN 3D TACTICAL MAP */}
      <TacticalMap
        evacData={evacData}
        origin={origin}
        hazardCenter={hazardCenter}
        globalEvents={globalEvents}
        interactionMode={interactionMode}
        selectedRouteId={selectedRouteId}
        onMapClick={handleMapClick}
        onSelectGlobalEvent={handleSelectGlobalEvent}
        flyTarget={flyTarget}
        orbitActive={orbitActive}
      />

      {/* TOP COMMAND HEADER */}
      <header className="absolute top-3 left-3 right-3 z-20 flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-2xl bg-[#080d1a]/85 backdrop-blur-xl border border-cyan-500/25 shadow-[0_8px_32px_rgba(0,0,0,0.65)]">
        {/* Brand */}
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-cyan-500/30 to-blue-600/30 border border-cyan-400/50 flex items-center justify-center shadow-[0_0_15px_rgba(0,240,255,0.3)]">
            <Cpu className="w-5 h-5 text-cyan-300" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-display font-bold text-base tracking-wide text-white">
                AEGIS-EVAC <span className="text-cyan-400">AI</span>
              </h1>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-[10px] font-mono-tech text-emerald-300">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                GLOBAL LIVE
              </span>
            </div>
            <p className="text-[11px] text-slate-400 font-mono-tech">
              ACTIVE SECTOR: <span className="text-cyan-300">{cityName}</span>
            </p>
          </div>
        </div>

        {/* Global City / County Search */}
        <div className="relative flex-1 max-w-md min-w-[240px]">
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-900/90 border border-slate-700/80 focus-within:border-cyan-400/70 transition-colors">
            <Search className="w-4 h-4 text-cyan-400 shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search any city, county, or country worldwide..."
              className="w-full bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
            />
            {searching && <span className="text-[10px] font-mono-tech text-cyan-400">SCAN...</span>}
          </div>

          {searchResults.length > 0 && (
            <div className="absolute left-0 right-0 mt-1.5 rounded-xl bg-[#090f1e]/95 backdrop-blur-xl border border-cyan-500/30 shadow-2xl overflow-hidden z-50 max-h-64 overflow-y-auto">
              {searchResults.map((loc, i) => (
                <button
                  key={`${loc.lat}-${loc.lon}-${i}`}
                  onClick={() => selectCity(`${loc.name}${loc.country ? ', ' + loc.country : ''}`, loc.lat, loc.lon)}
                  className="w-full text-left px-3 py-2 hover:bg-cyan-500/15 border-b border-slate-800/70 last:border-0 transition-colors flex items-start gap-2"
                >
                  <MapPin className="w-3.5 h-3.5 text-cyan-400 mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-100 truncate">{loc.name}</div>
                    <div className="text-[10px] text-slate-400 truncate">{loc.display_name}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Quick Global Presets & Camera Controls */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {GLOBAL_PRESETS.slice(0, 4).map((p) => (
            <button
              key={p.name}
              onClick={() => selectCity(p.name, p.lat, p.lon, p.type)}
              className="hidden xl:inline-flex px-2.5 py-1 rounded-lg bg-slate-900/80 hover:bg-cyan-500/20 border border-slate-700/80 hover:border-cyan-400/50 text-[11px] text-slate-300 transition-all cursor-pointer"
            >
              {p.name.split(',')[0]}
            </button>
          ))}
          <button
            onClick={handleGlobalWatch}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/40 text-[11px] font-medium text-indigo-200 transition-all cursor-pointer"
            title="Zoom out to view live global disasters"
          >
            <Globe className="w-3.5 h-3.5" />
            Global Watch
          </button>
          <button
            onClick={() => setOrbitActive((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium transition-all cursor-pointer ${
              orbitActive
                ? 'bg-cyan-500/25 border-cyan-400 text-cyan-200 shadow-[0_0_12px_rgba(0,240,255,0.3)]'
                : 'bg-slate-900/80 border-slate-700 text-slate-300 hover:border-cyan-500/40'
            }`}
          >
            <RotateCw className={`w-3.5 h-3.5 ${orbitActive ? 'animate-spin' : ''}`} />
            3D Orbit
          </button>
        </div>
      </header>

      {/* LEFT TACTICAL CONTROL PANEL */}
      <aside className="absolute top-20 left-3 bottom-3 w-80 z-10 flex flex-col gap-3 pointer-events-none">
        <div className="pointer-events-auto flex flex-col gap-3 p-4 rounded-2xl bg-[#080d1a]/85 backdrop-blur-xl border border-cyan-500/20 shadow-2xl overflow-y-auto max-h-full">
          {/* Disaster Type */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-mono-tech uppercase tracking-wider text-slate-400">
                Disaster Simulation
              </span>
              <span className="text-[10px] font-mono-tech text-cyan-400">AI MODEL v1.0</span>
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {DISASTER_TYPES.map((d) => {
                const Icon = d.icon
                const active = disasterType === d.id
                return (
                  <button
                    key={d.id}
                    onClick={() => setDisasterType(d.id)}
                    className={`flex flex-col items-center justify-center py-2 px-1 rounded-xl border text-[10px] font-medium transition-all cursor-pointer ${
                      active
                        ? `${d.border} ${d.color} shadow-lg`
                        : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    <Icon className="w-4 h-4 mb-1" />
                    {d.label}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Severity & Horizon Sliders */}
          <div className="space-y-2.5 pt-1 border-t border-slate-800/80">
            <div>
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-slate-400">Hazard Severity</span>
                <span className="font-mono-tech text-rose-400 font-semibold">{severity.toFixed(1)} / 10</span>
              </div>
              <input
                type="range"
                min="2"
                max="10"
                step="0.2"
                value={severity}
                onChange={(e) => setSeverity(parseFloat(e.target.value))}
                className="w-full accent-rose-500 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-slate-400">AI Spread Horizon</span>
                <span className="font-mono-tech text-amber-300 font-semibold">T + {timeHorizon} min</span>
              </div>
              <input
                type="range"
                min="10"
                max="90"
                step="5"
                value={timeHorizon}
                onChange={(e) => setTimeHorizon(parseInt(e.target.value, 10))}
                className="w-full accent-amber-400 cursor-pointer"
              />
            </div>
          </div>

          {/* Interactive Map Placement */}
          <div className="pt-1 border-t border-slate-800/80">
            <div className="text-[11px] font-mono-tech uppercase tracking-wider text-slate-400 mb-2">
              Interactive Tactical Pinning
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                onClick={() => setInteractionMode('inspect')}
                className={`py-1.5 px-2 rounded-lg border text-[11px] font-medium cursor-pointer transition-all ${
                  interactionMode === 'inspect'
                    ? 'bg-slate-700/60 border-slate-400 text-white'
                    : 'bg-slate-900/60 border-slate-800 text-slate-400'
                }`}
              >
                Inspect
              </button>
              <button
                onClick={() => setInteractionMode('hazard')}
                className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg border text-[11px] font-medium cursor-pointer transition-all ${
                  interactionMode === 'hazard'
                    ? 'bg-rose-500/25 border-rose-400 text-rose-200 animate-pulse'
                    : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:border-rose-500/40'
                }`}
              >
                <Crosshair className="w-3 h-3" />
                Hazard
              </button>
              <button
                onClick={() => setInteractionMode('origin')}
                className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg border text-[11px] font-medium cursor-pointer transition-all ${
                  interactionMode === 'origin'
                    ? 'bg-cyan-500/25 border-cyan-400 text-cyan-200 animate-pulse'
                    : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:border-cyan-500/40'
                }`}
              >
                <Navigation className="w-3 h-3" />
                Origin
              </button>
            </div>
            {interactionMode !== 'inspect' && (
              <p className="mt-1.5 text-[10px] font-mono-tech text-cyan-300">
                Click anywhere on the map to place {interactionMode.toUpperCase()}...
              </p>
            )}
          </div>

          {/* Compute CTA */}
          <button
            onClick={() => runEvacuation()}
            disabled={loading}
            className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-display font-bold text-xs tracking-wider uppercase shadow-[0_0_24px_rgba(0,240,255,0.4)] transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            <Zap className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'COMPUTING AI CORRIDORS...' : 'COMPUTE AI EVACUATION'}
          </button>

          {/* Live Global Disasters Feed */}
          <div className="pt-2 border-t border-slate-800/80 flex-1 min-h-0 flex flex-col">
            <div className="flex items-center justify-between mb-2">
              <span className="flex items-center gap-1.5 text-[11px] font-mono-tech uppercase tracking-wider text-slate-400">
                <Radio className="w-3.5 h-3.5 text-rose-400 animate-pulse" />
                Live Global Feed
              </span>
              <span className="text-[10px] font-mono-tech text-slate-500">
                {globalEvents.length} ACTIVE
              </span>
            </div>
            <div className="space-y-1.5 overflow-y-auto pr-1 max-h-52">
              {globalEvents.slice(0, 14).map((ev) => (
                <button
                  key={ev.id}
                  onClick={() => handleSelectGlobalEvent(ev)}
                  className="w-full text-left p-2 rounded-xl bg-slate-900/70 hover:bg-cyan-500/10 border border-slate-800/80 hover:border-cyan-500/40 transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-200 group-hover:text-cyan-300 truncate">
                      {ev.title}
                    </span>
                    <span className="text-[9px] font-mono-tech px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 shrink-0">
                      {ev.category.toUpperCase()}
                    </span>
                  </div>
                  <div className="flex items-center justify-between mt-1 text-[10px] text-slate-500 font-mono-tech">
                    <span>{ev.source}</span>
                    <span>SEV {ev.severity}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </aside>

      {/* RIGHT AI INTELLIGENCE & ROUTE COMPARISON PANEL */}
      <aside className="absolute top-20 right-3 bottom-3 w-96 z-10 flex flex-col gap-3 pointer-events-none">
        <div className="pointer-events-auto flex flex-col gap-3 p-4 rounded-2xl bg-[#080d1a]/85 backdrop-blur-xl border border-cyan-500/20 shadow-2xl overflow-y-auto max-h-full">
          {evacData ? (
            <>
              {/* Live Disaster Status for Selected Place */}
              {nearbyLive && (
                <div
                  className={`p-3 rounded-xl border ${
                    nearbyLive.active_events?.length > 0 || nearbyLive.weather_alert
                      ? 'bg-rose-950/55 border-rose-500/60 shadow-[0_0_18px_rgba(244,63,94,0.2)]'
                      : 'bg-slate-900/75 border-slate-700/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="flex items-center gap-1.5 text-[10px] font-mono-tech font-bold uppercase tracking-wider">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          nearbyLive.active_events?.length > 0 || nearbyLive.weather_alert
                            ? 'bg-rose-400 animate-ping'
                            : 'bg-emerald-400'
                        }`}
                      />
                      <span
                        className={
                          nearbyLive.active_events?.length > 0 || nearbyLive.weather_alert
                            ? 'text-rose-300'
                            : 'text-emerald-300'
                        }
                      >
                        {nearbyLive.active_events?.length > 0
                          ? `LIVE DISASTER IN REGION (${nearbyLive.active_events.length})`
                          : nearbyLive.weather_alert
                          ? 'LIVE SEVERE WEATHER ALERT'
                          : 'NO ACTIVE USGS/NASA DISASTER HERE'}
                      </span>
                    </span>
                    <span className="text-[9px] font-mono-tech text-slate-400">300 km SCAN</span>
                  </div>

                  {nearbyLive.active_events?.length > 0 ? (
                    <div className="space-y-1.5 mt-1.5">
                      {nearbyLive.active_events.slice(0, 2).map((ev) => (
                        <div
                          key={ev.id}
                          className="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-950/70 border border-rose-500/30"
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] font-semibold text-rose-100 truncate">{ev.title}</div>
                            <div className="text-[10px] font-mono-tech text-rose-300/80">
                              {ev.source} • {ev.category.toUpperCase()} • {ev.distance_km} km away
                            </div>
                          </div>
                          <button
                            onClick={() => handleSelectGlobalEvent(ev)}
                            className="px-2 py-1 rounded bg-rose-500/25 hover:bg-rose-500/40 border border-rose-400/50 text-[10px] font-mono-tech text-rose-200 shrink-0 cursor-pointer"
                          >
                            Focus
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[10px] text-slate-400 mt-1 leading-snug">
                      {nearbyLive.weather_alert ? (
                        <span className="text-amber-300 font-mono-tech">{nearbyLive.weather_alert}. </span>
                      ) : (
                        <span>Running AI evacuation drill in simulation mode. </span>
                      )}
                      {nearbyLive.nearest_event && (
                        <button
                          onClick={() => handleSelectGlobalEvent(nearbyLive.nearest_event)}
                          className="text-cyan-300 hover:underline font-mono-tech cursor-pointer text-left"
                        >
                          Nearest live event: {nearbyLive.nearest_event.title} ({nearbyLive.nearest_event.distance_km} km)
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Safest & Shortest Shelter Spotlight */}
              {(() => {
                const bestRoute = evacData.routes.find((r) => r.is_best_safest_shortest) || evacData.routes[0]
                const bestSz = evacData.selected_safe_zone
                return bestRoute && bestSz ? (
                  <div className="p-3 rounded-xl bg-gradient-to-br from-emerald-950/70 via-slate-900/95 to-cyan-950/60 border border-[#00ffaa]/60 shadow-[0_0_20px_rgba(0,255,170,0.18)]">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-[10px] font-mono-tech font-bold uppercase tracking-wider text-[#00ffaa]">
                        ★ SAFEST SHELTER • SHORTEST SAFE ROUTE
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-[#00ffaa]/20 border border-[#00ffaa]/50 text-[10px] font-mono-tech font-bold text-[#00ffaa]">
                        {bestRoute.safety_score}% SAFE
                      </span>
                    </div>
                    <div className="text-sm font-display font-bold text-white truncate">{bestSz.name}</div>
                    <div className="flex items-center justify-between mt-1.5 text-[11px] font-mono-tech text-emerald-200/90">
                      <span>{bestRoute.distance_km} km • ~{bestRoute.duration_min} min</span>
                      <span>Cap: {bestSz.capacity.toLocaleString()}</span>
                    </div>
                  </div>
                ) : null
              })()}

              {/* AI Tactical Briefing */}
              <div className="p-3 rounded-xl bg-gradient-to-br from-slate-900/95 to-slate-950/95 border border-cyan-500/30">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="flex items-center gap-1.5 text-[11px] font-mono-tech text-cyan-300">
                    <ShieldCheck className="w-4 h-4" />
                    AI TACTICAL BRIEFING
                  </span>
                  <span className={`px-2 py-0.5 rounded-full border text-[10px] font-mono-tech font-bold ${threatBadgeColor}`}>
                    {evacData.ai_briefing.threat_level}
                  </span>
                </div>

                <div className="flex items-baseline justify-between mb-2">
                  <div>
                    <div className="text-[10px] text-slate-400 uppercase font-mono-tech">Risk Reduction vs Naive</div>
                    <div className="text-2xl font-display font-bold text-emerald-400">
                      -{evacData.ai_briefing.risk_reduction_pct}%
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[10px] text-slate-400 uppercase font-mono-tech">Throughput</div>
                    <div className="text-sm font-mono-tech font-bold text-cyan-300">
                      {evacData.ai_briefing.evacuee_throughput_per_hr.toLocaleString()}/hr
                    </div>
                  </div>
                </div>

                <p className="text-[11px] text-slate-300 leading-relaxed mb-1.5">
                  {evacData.ai_briefing.recommended_action}
                </p>
                <p className="text-[10px] text-amber-300/90 font-mono-tech leading-snug">
                  {evacData.ai_briefing.wind_impact_note}
                </p>
              </div>

              {/* Route Comparison Cards */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-mono-tech uppercase tracking-wider text-slate-400">
                    Evacuation Corridors
                  </span>
                  <span className="text-[10px] font-mono-tech text-slate-500">
                    {evacData.computation_ms} ms
                  </span>
                </div>
                <div className="space-y-2">
                  {evacData.routes.map((r) => {
                    const isSelected = selectedRouteId === r.id
                    const isNaive = r.strategy === 'naive_shortest'
                    return (
                      <button
                        key={r.id}
                        onClick={() => setSelectedRouteId(r.id)}
                        className={`w-full text-left p-3 rounded-xl border transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-slate-900/95 border-cyan-400/60 shadow-[0_0_16px_rgba(0,240,255,0.15)]'
                            : 'bg-slate-900/60 border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: r.color, boxShadow: `0 0 8px ${r.color}` }}
                            />
                            <span className="text-xs font-semibold text-slate-100 truncate">{r.name}</span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {r.is_best_safest_shortest && (
                              <span className="px-1.5 py-0.5 rounded bg-[#00ffaa]/20 border border-[#00ffaa]/50 text-[9px] font-mono-tech font-bold text-[#00ffaa]">
                                BEST
                              </span>
                            )}
                            <span
                              className={`text-xs font-mono-tech font-bold ${
                                r.safety_score >= 75
                                  ? 'text-emerald-400'
                                  : r.safety_score >= 50
                                  ? 'text-amber-400'
                                  : 'text-rose-400'
                              }`}
                            >
                              {r.safety_score}% SAFE
                            </span>
                          </div>
                        </div>

                        {/* Safety Progress Bar */}
                        <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden mb-2">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{
                              width: `${r.safety_score}%`,
                              backgroundColor: r.color,
                            }}
                          />
                        </div>

                        <div className="grid grid-cols-3 gap-2 text-[10px] font-mono-tech text-slate-400">
                          <div className="flex items-center gap-1">
                            <Navigation className="w-3 h-3 text-slate-500" />
                            {r.distance_km} km
                          </div>
                          <div className="flex items-center gap-1">
                            <Clock className="w-3 h-3 text-slate-500" />
                            {r.duration_min} min
                          </div>
                          <div className={`flex items-center gap-1 ${isNaive ? 'text-rose-400' : 'text-slate-400'}`}>
                            <AlertTriangle className="w-3 h-3" />
                            {r.max_hazard_exposure}% peak
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Live Weather Telemetry */}
              <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-mono-tech uppercase tracking-wider text-slate-400">
                    Live Atmospheric Telemetry
                  </span>
                  <span className="text-[10px] font-mono-tech text-emerald-400">
                    {evacData.weather.is_live ? 'OPEN-METEO LIVE' : 'NOMINAL'}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="p-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                    <Thermometer className="w-3.5 h-3.5 text-amber-400 mx-auto mb-0.5" />
                    <div className="text-xs font-mono-tech font-bold">{evacData.weather.temperature_c}°C</div>
                    <div className="text-[9px] text-slate-500">TEMP</div>
                  </div>
                  <div className="p-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                    <Compass className="w-3.5 h-3.5 text-cyan-400 mx-auto mb-0.5" />
                    <div className="text-xs font-mono-tech font-bold">
                      {evacData.weather.wind_speed_kmh} <span className="text-[9px]">km/h</span>
                    </div>
                    <div className="text-[9px] text-slate-500">{evacData.weather.wind_direction_deg}° WIND</div>
                  </div>
                  <div className="p-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                    <CloudRain className="w-3.5 h-3.5 text-sky-400 mx-auto mb-0.5" />
                    <div className="text-xs font-mono-tech font-bold">{evacData.weather.precipitation_mm} mm</div>
                    <div className="text-[9px] text-slate-500">PRECIP</div>
                  </div>
                </div>
              </div>

              {/* Top Safe Shelters */}
              <div>
                <div className="text-[11px] font-mono-tech uppercase tracking-wider text-slate-400 mb-2">
                  AI-Ranked Safe Zones
                </div>
                <div className="space-y-1.5">
                  {evacData.safe_zones.slice(0, 4).map((sz) => (
                    <div
                      key={sz.id}
                      onClick={() => {
                        const match = evacData.routes.find((r) => r.target_shelter_id === sz.id && r.strategy !== 'naive_shortest')
                        if (match) setSelectedRouteId(match.id)
                      }}
                      className={`flex items-center justify-between p-2 rounded-xl border text-xs cursor-pointer transition-all ${
                        sz.is_best_shelter
                          ? 'bg-emerald-950/40 border-[#00ffaa]/60'
                          : 'bg-slate-900/60 border-slate-800/90 hover:border-slate-700'
                      }`}
                    >
                      <div className="min-w-0 pr-2">
                        <div className="font-medium text-slate-200 truncate">
                          {sz.is_best_shelter && <span className="text-[#00ffaa] mr-1">★</span>}
                          {sz.name}
                        </div>
                        <div className="text-[10px] font-mono-tech text-slate-500">
                          {sz.category.toUpperCase()} • {sz.distance_km} km • <Users className="w-2.5 h-2.5 inline" /> {sz.capacity}
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono-tech text-emerald-300 shrink-0">
                        {sz.ai_suitability_score}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <Cpu className="w-8 h-8 text-cyan-400 animate-pulse mb-3" />
              <div className="text-xs font-mono-tech text-cyan-300">INITIALIZING AI EVACUATION ENGINE...</div>
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}

