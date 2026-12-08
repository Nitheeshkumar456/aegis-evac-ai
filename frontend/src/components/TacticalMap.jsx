import React, { useEffect, useRef } from 'react'
import maplibregl from 'maplibre-gl'

const DARK_STYLE = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'

function buildOfflineGridFeatures() {
  const features = []
  for (let lon = -180; lon <= 180; lon += 10) {
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[lon, -80], [lon, 80]] },
      properties: { kind: 'major' },
    })
  }
  for (let lat = -80; lat <= 80; lat += 10) {
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[-180, lat], [180, lat]] },
      properties: { kind: 'major' },
    })
  }
  return { type: 'FeatureCollection', features }
}

const OFFLINE_TACTICAL_STYLE = {
  version: 8,
  name: 'AEGIS Offline Tactical Grid',
  sources: {
    'offline-grid': {
      type: 'geojson',
      data: buildOfflineGridFeatures(),
    },
  },
  layers: [
    {
      id: 'background',
      type: 'background',
      paint: { 'background-color': '#050811' },
    },
    {
      id: 'offline-graticule',
      type: 'line',
      source: 'offline-grid',
      paint: {
        'line-color': 'rgba(0, 240, 255, 0.12)',
        'line-width': 1,
      },
    },
  ],
}

function interpolateAlongLine(coords, t) {
  if (!coords || coords.length === 0) return null
  if (coords.length === 1) return coords[0]
  const totalSegs = coords.length - 1
  const scaled = Math.max(0, Math.min(1, t)) * totalSegs
  const idx = Math.min(totalSegs - 1, Math.floor(scaled))
  const frac = scaled - idx
  const p0 = coords[idx]
  const p1 = coords[idx + 1]
  return [p0[0] + (p1[0] - p0[0]) * frac, p0[1] + (p1[1] - p0[1]) * frac]
}

export default function TacticalMap({
  evacData,
  origin,
  hazardCenter,
  globalEvents,
  interactionMode,
  selectedRouteId,
  onMapClick,
  onSelectGlobalEvent,
  flyTarget,
  orbitActive,
}) {
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const mapLoadedRef = useRef(false)
  const markersRef = useRef([])
  const eventMarkersRef = useRef([])
  const animFrameRef = useRef(null)
  const orbitFrameRef = useRef(null)
  const onMapClickRef = useRef(onMapClick)
  const interactionModeRef = useRef(interactionMode)

  useEffect(() => {
    onMapClickRef.current = onMapClick
  }, [onMapClick])

  useEffect(() => {
    interactionModeRef.current = interactionMode
    if (mapRef.current) {
      mapRef.current.getCanvas().style.cursor =
        interactionMode === 'inspect' ? 'grab' : 'crosshair'
    }
  }, [interactionMode])

  // Initialize MapLibre GL JS (auto-falls back to inline Offline Tactical Grid if offline)
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    let cancelled = false

    const initMap = async () => {
      let chosenStyle = OFFLINE_TACTICAL_STYLE
      if (navigator.onLine) {
        try {
          const ctrl = new AbortController()
          const timer = setTimeout(() => ctrl.abort(), 2000)
          const res = await fetch(DARK_STYLE, { signal: ctrl.signal })
          clearTimeout(timer)
          if (res.ok) chosenStyle = DARK_STYLE
        } catch {
          chosenStyle = OFFLINE_TACTICAL_STYLE
        }
      }
      if (cancelled || !containerRef.current) return

      const map = new maplibregl.Map({
        container: containerRef.current,
        style: chosenStyle,
        center: [origin.lon, origin.lat],
        zoom: 12.6,
        pitch: 50,
        bearing: -16,
        antialias: true,
      })

      map.on('load', () => {
      mapLoadedRef.current = true

      // Empty GeoJSON sources for tactical layers
      map.addSource('hazard-heatmap', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addSource('hazard-polygons', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addSource('evac-routes', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addSource('evac-particles', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })

      // 1. Hazard Heatmap Layer
      map.addLayer({
        id: 'hazard-heat',
        type: 'heatmap',
        source: 'hazard-heatmap',
        paint: {
          'heatmap-weight': ['get', 'weight'],
          'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 8, 0.8, 15, 2.2],
          'heatmap-color': [
            'interpolate',
            ['linear'],
            ['heatmap-density'],
            0, 'rgba(0,0,0,0)',
            0.2, 'rgba(255, 160, 0, 0.25)',
            0.5, 'rgba(255, 85, 0, 0.55)',
            0.8, 'rgba(255, 30, 75, 0.78)',
            1, 'rgba(255, 220, 120, 0.92)',
          ],
          'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 9, 22, 14, 48],
          'heatmap-opacity': 0.78,
        },
      })

      // 2. Projected Hazard Polygon (T+horizon)
      map.addLayer({
        id: 'hazard-proj-fill',
        type: 'fill',
        source: 'hazard-polygons',
        filter: ['==', ['get', 'kind'], 'projected'],
        paint: {
          'fill-color': '#ff6b00',
          'fill-opacity': 0.14,
        },
      })
      map.addLayer({
        id: 'hazard-proj-line',
        type: 'line',
        source: 'hazard-polygons',
        filter: ['==', ['get', 'kind'], 'projected'],
        paint: {
          'line-color': '#ff8800',
          'line-width': 2,
          'line-dasharray': [3, 3],
          'line-opacity': 0.8,
        },
      })

      // 3. Core Hazard Polygon
      map.addLayer({
        id: 'hazard-core-fill',
        type: 'fill',
        source: 'hazard-polygons',
        filter: ['==', ['get', 'kind'], 'core'],
        paint: {
          'fill-color': '#ff2a55',
          'fill-opacity': 0.28,
        },
      })
      map.addLayer({
        id: 'hazard-core-line',
        type: 'line',
        source: 'hazard-polygons',
        filter: ['==', ['get', 'kind'], 'core'],
        paint: {
          'line-color': '#ff2a55',
          'line-width': 2.5,
          'line-opacity': 0.95,
        },
      })

      // 4. Evacuation Routes Glow + Core
      map.addLayer({
        id: 'routes-glow',
        type: 'line',
        source: 'evac-routes',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['case', ['==', ['get', 'selected'], true], 14, 8],
          'line-blur': 6,
          'line-opacity': ['case', ['==', ['get', 'strategy'], 'naive_shortest'], 0.22, 0.45],
        },
      })

      map.addLayer({
        id: 'routes-core',
        type: 'line',
        source: 'evac-routes',
        filter: ['!=', ['get', 'strategy'], 'naive_shortest'],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['case', ['==', ['get', 'selected'], true], 5, 3.2],
          'line-opacity': 0.95,
        },
      })

      map.addLayer({
        id: 'routes-naive',
        type: 'line',
        source: 'evac-routes',
        filter: ['==', ['get', 'strategy'], 'naive_shortest'],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#ff3b5c',
          'line-width': 2.5,
          'line-dasharray': [2, 2],
          'line-opacity': 0.85,
        },
      })

      // 5. Animated Evacuation Flow Particles
      map.addLayer({
        id: 'evac-particles-glow',
        type: 'circle',
        source: 'evac-particles',
        paint: {
          'circle-radius': 8,
          'circle-color': ['get', 'color'],
          'circle-blur': 0.8,
          'circle-opacity': 0.65,
        },
      })
      map.addLayer({
        id: 'evac-particles-core',
        type: 'circle',
        source: 'evac-particles',
        paint: {
          'circle-radius': 3.5,
          'circle-color': '#ffffff',
          'circle-opacity': 0.95,
        },
      })
    })

      map.on('click', (e) => {
        if (interactionModeRef.current !== 'inspect' && onMapClickRef.current) {
          onMapClickRef.current({ lat: e.lngLat.lat, lon: e.lngLat.lng })
        }
      })

      mapRef.current = map
    }

    initMap()

    return () => {
      cancelled = true
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current)
      if (orbitFrameRef.current) cancelAnimationFrame(orbitFrameRef.current)
      if (mapRef.current) {
        mapRef.current.remove()
        mapRef.current = null
      }
      mapLoadedRef.current = false
    }
  }, [])

  // Smooth flyTo when city or global event changes
  useEffect(() => {
    if (!mapRef.current || !flyTarget) return
    mapRef.current.flyTo({
      center: [flyTarget.lon, flyTarget.lat],
      zoom: flyTarget.zoom || 12.6,
      pitch: flyTarget.pitch ?? 50,
      bearing: flyTarget.bearing ?? -16,
      duration: 2100,
      essential: true,
    })
  }, [flyTarget])

  // Optional 3D Camera Orbit
  useEffect(() => {
    if (orbitFrameRef.current) {
      cancelAnimationFrame(orbitFrameRef.current)
      orbitFrameRef.current = null
    }
    if (!orbitActive || !mapRef.current) return
    const rotate = () => {
      if (mapRef.current) {
        const b = mapRef.current.getBearing()
        mapRef.current.setBearing((b + 0.14) % 360)
      }
      orbitFrameRef.current = requestAnimationFrame(rotate)
    }
    orbitFrameRef.current = requestAnimationFrame(rotate)
    return () => {
      if (orbitFrameRef.current) cancelAnimationFrame(orbitFrameRef.current)
    }
  }, [orbitActive])

  // Update GeoJSON layers, Markers, and Particle Animation when evacData changes
  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    const updateLayers = () => {
      if (!mapLoadedRef.current) return

      // Heatmap
      const heatSource = map.getSource('hazard-heatmap')
      if (heatSource) {
        const features = (evacData?.heatmap_points || []).map((p) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
          properties: { weight: p.weight },
        }))
        heatSource.setData({ type: 'FeatureCollection', features })
      }

      // Polygons
      const polySource = map.getSource('hazard-polygons')
      if (polySource) {
        const features = []
        ;(evacData?.hazard_zones || []).forEach((hz) => {
          features.push({
            type: 'Feature',
            geometry: { type: 'Polygon', coordinates: [hz.projected_polygon] },
            properties: { kind: 'projected' },
          })
          features.push({
            type: 'Feature',
            geometry: { type: 'Polygon', coordinates: [hz.core_polygon] },
            properties: { kind: 'core' },
          })
        })
        polySource.setData({ type: 'FeatureCollection', features })
      }

      // Routes
      const routeSource = map.getSource('evac-routes')
      if (routeSource) {
        const features = (evacData?.routes || []).map((r) => ({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: r.coordinates },
          properties: {
            id: r.id,
            strategy: r.strategy,
            color: r.color,
            selected: r.id === selectedRouteId || (!selectedRouteId && r.strategy === 'ai_optimal'),
          },
        }))
        routeSource.setData({ type: 'FeatureCollection', features })
      }
    }

    if (mapLoadedRef.current) {
      updateLayers()
    } else {
      map.once('load', updateLayers)
    }

    // Clear old tactical markers
    markersRef.current.forEach((m) => m.remove())
    markersRef.current = []

    // Origin Beacon Marker
    const originEl = document.createElement('div')
    originEl.className = 'relative flex items-center justify-center'
    originEl.innerHTML = `
      <div class="w-4 h-4 rounded-full bg-cyan-400 border-2 border-white origin-beacon"></div>
      <div class="absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded bg-slate-950/90 border border-cyan-400/50 text-[10px] font-mono-tech text-cyan-300 shadow-lg">
        EVAC ORIGIN
      </div>
    `
    markersRef.current.push(
      new maplibregl.Marker({ element: originEl })
        .setLngLat([origin.lon, origin.lat])
        .addTo(map)
    )

    // Hazard Epicenter Pulsing Radar Marker
    const hazEl = document.createElement('div')
    hazEl.className = 'relative flex items-center justify-center'
    hazEl.innerHTML = `
      <div class="hazard-radar-ring"></div>
      <div class="hazard-radar-ring delay"></div>
      <div class="w-4 h-4 rounded-full bg-rose-500 border-2 border-amber-200 shadow-[0_0_20px_#ff2a55]"></div>
      <div class="absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded bg-rose-950/95 border border-rose-500/60 text-[10px] font-mono-tech text-rose-200 shadow-lg">
        HAZARD CORE
      </div>
    `
    markersRef.current.push(
      new maplibregl.Marker({ element: hazEl })
        .setLngLat([hazardCenter.lon, hazardCenter.lat])
        .addTo(map)
    )

    // Safe Zone Markers
    ;(evacData?.safe_zones || []).forEach((sz) => {
      const isPrimary = sz.is_best_shelter || evacData?.selected_safe_zone?.id === sz.id
      const matchingRoute = (evacData?.routes || []).find((r) => r.target_shelter_id === sz.id && r.strategy !== 'naive_shortest')
      const el = document.createElement('div')
      el.className = 'relative flex items-center justify-center cursor-pointer group'
      el.innerHTML = isPrimary
        ? `
        <div class="absolute w-9 h-9 rounded-full border-2 border-emerald-400/80 animate-ping pointer-events-none"></div>
        <div class="w-4 h-4 rounded-sm rotate-45 bg-[#00ffaa] border-2 border-white shadow-[0_0_22px_#00ffaa]"></div>
        <div class="absolute -top-8 left-1/2 -translate-x-1/2 whitespace-nowrap px-2.5 py-0.5 rounded-md bg-emerald-950/95 border border-[#00ffaa] text-[10px] font-mono-tech font-bold text-[#00ffaa] shadow-[0_0_16px_rgba(0,255,170,0.45)] pointer-events-none">
          ★ SAFEST & SHORTEST: ${sz.name}${matchingRoute ? ` (${matchingRoute.distance_km} km)` : ''}
        </div>
      `
        : `
        <div class="w-3.5 h-3.5 rounded-sm rotate-45 ${
          matchingRoute
            ? 'bg-sky-400/90 border border-white shadow-[0_0_12px_rgba(56,189,248,0.7)]'
            : 'bg-emerald-500/60 border border-emerald-200/70'
        }"></div>
        <div class="absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded bg-slate-950/90 border ${
          matchingRoute ? 'border-sky-400/60 text-sky-200' : 'border-slate-700 text-slate-300 opacity-0 group-hover:opacity-100'
        } text-[10px] font-mono-tech transition-opacity pointer-events-none">
          ${sz.name}${matchingRoute ? ` (${matchingRoute.distance_km} km)` : ` (${sz.ai_suitability_score}%)`}
        </div>
      `
      const popup = new maplibregl.Popup({ offset: 16, closeButton: false }).setHTML(`
        <div style="background:#090e1a;color:#e2e8f0;padding:8px 10px;border-radius:8px;border:1px solid ${
          isPrimary ? '#00ffaa' : 'rgba(16,185,129,0.4)'
        };font-family:Inter,sans-serif;font-size:12px;">
          <div style="font-weight:700;color:${isPrimary ? '#00ffaa' : '#34d399'};">${isPrimary ? '★ SAFEST & SHORTEST: ' : ''}${sz.name}</div>
          <div style="color:#94a3b8;font-size:11px;margin-top:2px;">${sz.category.toUpperCase()} • ${
            matchingRoute ? `${matchingRoute.distance_km} km (${matchingRoute.duration_min} min)` : `${sz.distance_km} km`
          }</div>
          <div style="margin-top:4px;font-size:11px;">AI Score: <b style="color:#00f0ff;">${sz.ai_suitability_score}%</b> • Cap: ${sz.capacity}</div>
        </div>
      `)
      markersRef.current.push(
        new maplibregl.Marker({ element: el })
          .setLngLat([sz.lon, sz.lat])
          .setPopup(popup)
          .addTo(map)
      )
    })

    // Animate particles along AI Optimal and Contingency routes
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current)
    const activeRoutes = (evacData?.routes || []).filter((r) => r.strategy !== 'naive_shortest')
    let phase = 0
    const animateParticles = () => {
      phase = (phase + 0.0045) % 1
      if (mapLoadedRef.current && activeRoutes.length > 0) {
        const pSource = map.getSource('evac-particles')
        if (pSource) {
          const features = []
          activeRoutes.forEach((route) => {
            const count = route.strategy === 'ai_optimal' ? 7 : 4
            for (let i = 0; i < count; i++) {
              const t = (phase + i / count) % 1
              const pt = interpolateAlongLine(route.coordinates, t)
              if (pt) {
                features.push({
                  type: 'Feature',
                  geometry: { type: 'Point', coordinates: pt },
                  properties: { color: route.color },
                })
              }
            }
          })
          pSource.setData({ type: 'FeatureCollection', features })
        }
      }
      animFrameRef.current = requestAnimationFrame(animateParticles)
    }
    animFrameRef.current = requestAnimationFrame(animateParticles)

    return () => {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current)
    }
  }, [evacData, origin, hazardCenter, selectedRouteId])

  // Render Live Global Disaster Event pins
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    eventMarkersRef.current.forEach((m) => m.remove())
    eventMarkersRef.current = []

    ;(globalEvents || []).forEach((ev) => {
      const el = document.createElement('div')
      el.className = 'cursor-pointer group relative flex items-center justify-center'
      const color =
        ev.category === 'wildfire'
          ? 'bg-orange-500 shadow-[0_0_12px_#f97316]'
          : ev.category === 'flood'
          ? 'bg-sky-400 shadow-[0_0_12px_#38bdf8]'
          : ev.category === 'cyclone'
          ? 'bg-fuchsia-500 shadow-[0_0_12px_#d946ef]'
          : 'bg-rose-500 shadow-[0_0_12px_#f43f5e]'

      el.innerHTML = `
        <div class="w-3 h-3 rounded-full ${color} border border-white/80 animate-pulse"></div>
        <div class="absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded bg-slate-950/95 border border-slate-700 text-[10px] font-mono-tech text-slate-200 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-50">
          ${ev.title} (${ev.source})
        </div>
      `
      el.addEventListener('click', (e) => {
        e.stopPropagation()
        if (onSelectGlobalEvent) onSelectGlobalEvent(ev)
      })
      eventMarkersRef.current.push(
        new maplibregl.Marker({ element: el })
          .setLngLat([ev.lon, ev.lat])
          .addTo(map)
      )
    })
  }, [globalEvents, onSelectGlobalEvent])

  return (
    <div className="relative w-full h-full">
      <div ref={containerRef} className="w-full h-full" />
      {/* Subtle Vignette for HUD Contrast */}
      <div className="pointer-events-none absolute inset-0 shadow-[inset_0_0_110px_rgba(5,8,17,0.85)]" />
    </div>
  )
}

