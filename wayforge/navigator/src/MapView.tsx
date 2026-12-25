/*!
 * \file MapView.tsx
 * \brief The 3D / 2D floor map shown behind every screen
 *
 * Orthographic camera, tilted 48 degrees in 3D and straight down in 2D. North
 * is up until you rotate; the compass shows north and puts it back up.
 * Controls: left-drag / 1 finger = move, right-drag (or Shift + left-drag) =
 * rotate, 2 fingers = move + pinch zoom + twist, wheel = zoom, tap a room =
 * pick it. Labels: far away only block names (E1, W1...), closer in the room
 * names, never overlapping. Also draws the 3D campus view (block massing),
 * the route line, the you-are-here dot and the destination pin. Draws the
 * surroundings supplied by the backend (Building.surroundings): water, parks,
 * roads and paths, neighbouring buildings, trees and landmark signs. On the
 * floor plan, exterior walls have their own colour, windows are drawn as
 * glass and each doorway has a sill and a door leaf. Where WebGL is available
 * the campus view is a rendered 3D scene (Campus3D.tsx) behind the SVG, which
 * then draws only the labels, markers and routes; the scene follows this
 * map's camera. Otherwise the SVG draws the campus itself, each block in its
 * exterior finish (facades.ts) with a façade texture on every wall
 * (facadePatterns.tsx).
 *
 * Links: used by App.tsx; block outlines from massing.ts (worker in
 * massing.worker.ts); route line shape from routeline.ts; trees from
 * surroundings.ts; block finishes from facades.ts; façade textures from
 * facadePatterns.tsx; rendered campus from Campus3D.tsx.
 *
 * \author Kannan Shrinivasan (k.shrinivasan@digipen.edu.sg)
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 *
 * Contribution: Kannan Shrinivasan, Ananthan Elangovan
 *   - Kannan: map drawing, camera and controls, labels, campus view, route line
 *   - Ananthan: speed-up for large buildings (shapes projected around the floor
 *     centre, so pan and zoom only move the SVG viewBox; slabs, zones and walls
 *     are rebuilt only when the floor or the rotation changes, and the hidden
 *     SVG campus is not built while the rendered campus is shown); surroundings
 *     (ground, water, roads, trees, neighbouring buildings, landmarks); block
 *     and bridge colours; outside walls, windows and doors on the floor plan;
 *     per-block exterior finishes in the 3D campus view; rendered 3D campus
 *     behind the map; furniture paths written only for pieces on screen, map
 *     box position kept between wheel / pinch events; picture of the whole
 *     site behind the map while it is moved
 *
 * AI declaration: Claude was used as a support tool for writing and debugging code and for the comments.
 *
 * \date 2026-11-07
 * \copyright 2026 DigiPen Institute of Technology Singapore. All rights reserved.
 */

import { Suspense, lazy, memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Building, Vec2 } from './types'
import { buildMassing, massInput } from './massing'
import type { MassBlock } from './massing'
import { drawnRoute } from './routeline'
import { treesOf } from './surroundings'
import { facadeOf, wallFacades, wallPieces } from './facades'
import FacadePatterns from './facadePatterns'
import { furnish, FURN_H } from './interiors'
import type { default as Campus3DComponent } from './Campus3D'
// three.js is loaded with the campus view; if loading fails, the SVG campus drawing is used
const Campus3D = lazy(() => import('./Campus3D').catch(() => ({ default: Campus3DUnavailable })))
function Campus3DUnavailable({ onFail }: React.ComponentProps<typeof Campus3DComponent>) { useEffect(() => onFail(), [onFail]); return <></> }
import type { Facade } from './facades'

const WALL_H = 1.2 // low walls: reads like a floor plan, and nearer walls hide less of the rooms behind them
const SLAB_T = 0.45
const ROOM_LABELS_FROM = 4.5 // px per metre at which room names start to show
const MASS_ZOOM = 0.5 // zoomed out at least this far (1 = whole floor): the campus shows as 3D buildings
const FURN_FROM = 8 // px per metre at which furniture shows
const C3D_PAD = 120 // px the rendered campus reaches past each edge of the map, at the map's scale (index.css .campus3d)
const BACK_SIZE = 1600 // px, longer side of the picture of the whole site behind the map (index.css .map-back)
const TWIST_START = 0.2 // radians (~11°) two fingers must turn before a pinch also rotates the map
const ICONS_FROM = 4.2 // px per metre at which toilet / lift / stairs / food icons show
// Empty defaults for the optional route props, shared between renders so the route and wall memos keep the same
// inputs while the camera moves.
const NO_LINES: string[][] = []
const NO_VERTICAL: Vertical[] = []
// room colour by type (each room's place says what it is); classes are styled in index.css
const roomClass = (category: string, name: string) => {
  const n = name.toLowerCase(), c = category.toLowerCase()
  if (/\b(wc|toilet|restroom|washroom)/.test(n) || c === 'toilet') return 'r-toilet'
  if (/canteen|caf[eé]|food|dining|kiosk/.test(n) || c === 'food') return 'r-food'
  if (/library|bookshop/.test(n)) return 'r-lib'
  if (c === 'lift' || /\blift\b/.test(n)) return 'r-lift'
  if (c === 'stair' || c === 'stairs' || /\bstair/.test(n)) return 'r-stair'
  if (c === 'corridor' || /corridor|link bridge|walkway/.test(n)) return 'r-corr'
  if (c === 'lobby' || /lobby|foyer|entrance|atrium/.test(n)) return 'r-lobby'
  if (c === 'lab' || /\blab\b|laborator/.test(n)) return 'r-lab'
  if (c === 'office' || /office|services/.test(n)) return 'r-office'
  if (c === 'storage' || /store|storage/.test(n)) return 'r-store'
  return 'r-room'
}
const ICON_OF: Record<string, string> = { 'r-toilet': 'wf-i-toilet', 'r-lift': 'wf-i-lift', 'r-stair': 'wf-i-stair', 'r-food': 'wf-i-food' }
const LANDMARK_ICON: Record<string, string> = { mrt: 'wf-i-mrt', bus: 'wf-i-bus', food: 'wf-i-food', shop: 'wf-i-shop', park: 'wf-i-park' }
const GROUND_Y = -0.45 // height of the ground around the building, metres: the underside of the floor slab
const DOOR_OPEN = (65 * Math.PI) / 180 // opening angle of the door leaves, radians
// 3D campus buildings, worked out once per building in a background worker (massing.ts)
const massCache = new WeakMap<Building, Promise<MassBlock[]>>()
function loadMassing(b: Building, node: Map<string, { level: number; pos: Vec2 }>): Promise<MassBlock[]> {
  let p = massCache.get(b)
  if (p) return p
  const input = massInput(b, node)
  p = new Promise<MassBlock[]>(resolve => {
    const fallback = () => setTimeout(() => resolve(buildMassing(input)), 50)
    try {
      const w = new Worker(new URL('./massing.worker.ts', import.meta.url), { type: 'module' })
      w.onmessage = e => { resolve(e.data as MassBlock[]); w.terminate() }
      w.onerror = () => { w.terminate(); fallback() }
      w.postMessage(input)
    } catch { fallback() }
  })
  massCache.set(b, p)
  return p
}
const inPoly = (x: number, z: number, poly: Vec2[]) => {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j]
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}
const MAX_PIECES = 2500 // wall pieces per floor in 3D (more = better overlap, slower)
const PIECE_M = 6 // shortest piece, metres
type V3 = [number, number, number]

export type MapProps = {
  building: Building
  floor: number
  topDown?: boolean
  onTopDown?: (v: boolean) => void // shows the 3D / 2D switch on the map
  lines?: string[][] // node-id paths to draw on this floor
  done?: string[][] // paths already walked (drawn grey)
  here?: string | null // "you are here" node (blue)
  pin?: { node: string; label: string } | null // destination / next landmark (orange)
  focus?: string[] // node ids to zoom in on (e.g. the current stretch of the route)
  pad?: { l?: number; t?: number; b?: number } // px of the map hidden under floating panels: what you look at is centred in the rest
  names?: Map<string, string> // node id -> name to show (only these get room labels; corridors etc. stay unlabelled)
  onPick?: (node: string) => void // tap on a named point
  onBlock?: (block: string) => void // tap on a building in the campus view (e.g. "E3"), so the app can show a floor it has
  vertical?: Vertical[] // lifts / stairs the route uses (marked on their floor; active = the one you're heading for)
  highlight?: { kind: 'toilet' | 'stairs' | 'lift'; nodes: string[] } // Toilets / Stairs / Lifts button pressed: these places are lit up on the map at any zoom
}
export type Vertical = { node: string; kind: 'lift' | 'stairs'; up: boolean; label: string; active?: boolean }

const short = (s: string) => s.replace(/\s*\(Level \d+\)/, '')
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
// block name from a room code or id: "W1-01-15" / "W1_r185" -> "W1"
const blockOf = (s: string) => { const m = /^([A-Za-z]{1,2}\d{1,2})[-_]/.exec(s.trim())?.[1]?.toUpperCase(); return m && !/^[LBF]\d{1,2}$/.test(m) ? m : undefined } // "L1-…" is a floor, not a block

function MapView({ building, floor, topDown = false, onTopDown, lines = NO_LINES, done = NO_LINES, here, pin, focus, names, onPick, onBlock, pad, vertical = NO_VERTICAL, highlight }: MapProps) {
  const pickRef = useRef(onPick)
  // eslint-disable-next-line react-hooks/refs -- latest-value ref / one-off sync, intentional
  pickRef.current = onPick
  const lvl = building.levels[floor]
  const site = building.surroundings
  // Link bridge colours from the surroundings, keyed by place id (floor plan) and by block name (3D campus).
  const bridgeTint = useMemo(() => {
    const byPlace = new Map<string, string>(), byBlock = new Map<string, string>()
    for (const b of site?.bridges ?? []) { byPlace.set(b.room, b.colour); const bl = blockOf(b.room.replace(/^[^:]*:/, '')); if (bl) byBlock.set(bl, b.colour) }
    return { byPlace, byBlock }
  }, [site])
  const node = useMemo(() => new Map(building.nodes.map(n => [n.id, n])), [building])
  const floorNodes = useMemo(() => building.nodes.filter(n => n.level === floor), [building, floor])
  // which block (E1, W1...) each point belongs to, from the place codes / names / ids
  const blocks = useMemo(() => {
    const m = new Map<string, string>()
    for (const p of building.pois) { const bl = blockOf(p.code) ?? blockOf(p.name.replace(/^Room\s+/, '')); if (bl) m.set(p.node, bl) }
    for (const n of building.nodes) if (!m.has(n.id)) { const bl = blockOf(n.id.replace(/^[^:]*:/, '')) ?? blockOf(n.label.replace(/^Room\s+/, '')); if (bl) m.set(n.id, bl) }
    return m
  }, [building])

  // container size
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 300, h: 200, ready: false })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: Math.max(50, el.clientWidth), h: Math.max(50, el.clientHeight), ready: true }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const centre = useMemo<V3>(() => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const f of lvl.floors) for (const p of f) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]) }
    return [(x0 + x1) / 2, 0, (z0 + z1) / 2]
  }, [lvl])

  const defYaw = 0 // north up in 3D and 2D
  const pitch = ((topDown ? 90 : 48) * Math.PI) / 180
  const basis = (yawDeg: number) => {
    const psi = (yawDeg * Math.PI) / 180
    const right: V3 = [Math.cos(psi), 0, -Math.sin(psi)]
    const fwdH: V3 = [Math.sin(psi), 0, Math.cos(psi)]
    const fwd: V3 = [Math.cos(pitch) * fwdH[0], -Math.sin(pitch), Math.cos(pitch) * fwdH[2]]
    const up: V3 = [Math.sin(pitch) * fwdH[0], Math.cos(pitch), Math.sin(pitch) * fwdH[2]]
    return { right, fwdH, fwd, up }
  }

  // 3D campus buildings (only when the backend sent room outlines; otherwise the floor plan as before)
  const hasRooms = building.levels.some(l => l.floors.length > 1)
  const [mass, setMass] = useState<MassBlock[] | null>(null)
  // rendered campus state: 'ready' after its first frame, 'failed' when WebGL or the module is unavailable (SVG drawing used)
  const [campus3d, setCampus3d] = useState<'off' | 'ready' | 'failed'>('off')
  useEffect(() => {
    let live = true
    setMass(null) // eslint-disable-line react-hooks/set-state-in-effect -- a new building: drop the old outlines
    if (hasRooms) void loadMassing(building, node).then(m => { if (live) setMass(m) })
    return () => { live = false }
  }, [building, hasRooms, node])
  const massTop = mass ? Math.max(...mass.map(m => m.top)) : 0

  // The whole building fits at zoom 1 (worked out at the default rotation, so rotating never changes the zoom). It is
  // measured over every level, not just the one shown, so a zoom means the same scale on every level: with a size per
  // level, changing level changed what the camera's zoom meant, and the change of level jumped instead of flying.
  const fit = useMemo(() => {
    const { right: r0, up: u0 } = basis(defYaw)
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const L of building.levels) for (const f of L.floors) for (const p of f) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]) }
    const cx = Number.isFinite(x0) ? (x0 + x1) / 2 : 0, cz = Number.isFinite(z0) ? (z0 + z1) / 2 : 0
    let mx = 1, my = 1
    for (const L of building.levels) for (const f of L.floors) for (const p of f) for (const y of [-SLAB_T, Math.max(WALL_H, massTop * 0.8)]) {
      const r: V3 = [p[0] - cx, y, p[1] - cz]
      mx = Math.max(mx, Math.abs(dot(r, r0))); my = Math.max(my, Math.abs(dot(r, u0)))
    }
    return { mx: mx * 1.08, my: my * 1.12 }
  }, [building, topDown, massTop]) // eslint-disable-line
  const aspect = size.w / size.h
  const baseVh = Math.max(fit.my * 2, (fit.mx * 2) / aspect)

  // view that frames the focus points (or the whole floor)
  const focusKey = (focus ?? []).filter(id => node.get(id)?.level === floor).join('|')
  const framed = () => {
    const ids = focusKey ? focusKey.split('|') : []
    const { right: r0, up: u0, fwdH: f0 } = basis(defYaw)
    // the part of the map you can see (floating panels cover the rest)
    const pl = pad?.l ?? 0, pt = pad?.t ?? 0, pb = pad?.b ?? 0
    const visW = Math.max(120, size.w - pl), visH = Math.max(120, size.h - pt - pb)
    const kFit = Math.max((2 * fit.mx) / visW, (2 * fit.my) / visH) // metres per px for the whole floor
    let c: V3 = centre, k = kFit
    if (ids.length) {
      const ps = ids.map(id => node.get(id)!.pos)
      c = [ps.reduce((s, p) => s + p[0], 0) / ps.length, 0, ps.reduce((s, p) => s + p[1], 0) / ps.length]
      let mx = 10, my = 10 // at least ~20 m across
      for (const p of ps) { const r: V3 = [p[0] - c[0], 0, p[1] - c[2]]; mx = Math.max(mx, Math.abs(dot(r, r0))); my = Math.max(my, Math.abs(dot(r, u0))) }
      k = Math.min(kFit, Math.max((my * 2 * 1.5) / visH, (mx * 2 * 1.35) / visW))
    }
    const zoom = Math.max(0.02, (k * size.h) / baseVh)
    // move the camera so that point sits in the middle of the visible part
    const ox = pl / 2, oy = (pt - pb) / 2, sp = Math.sin(pitch)
    const t: V3 = [c[0] - r0[0] * ox * k + (f0[0] * oy * k) / sp, 0, c[2] - r0[2] * ox * k + (f0[2] * oy * k) / sp]
    return { t, zoom, yaw: defYaw }
  }
  type Cam = { t: V3; zoom: number; yaw: number }
  const [cam, setCamState] = useState<Cam>(framed)
  // Zooming and panning glide. A wheel step or a drag does not re-render the map: it moves the camera held in
  // liveCam and slides / scales the picture already drawn (a CSS transform on the SVG and on the 3D campus canvas,
  // done by the GPU). The map is redrawn at the new camera once the gesture pauses (or every 0.6 s during a long
  // one). Re-rendering every element of a big floor on every wheel step was what made zooming into a floor lag;
  // it also means crossing between the 3D campus and a floor plan costs one redraw, not one per step.
  const liveCam = useRef<Cam>(cam)
  const glide = useRef({ dirty: false, since: 0, timer: 0, zoomed: false })
  // a camera flight in progress (flyTo, below): its frame request and where it is going
  const flight = useRef<{ raf: number; to: Cam | null }>({ raf: 0, to: null })
  const stopFlight = () => {
    if (flight.current.raf) cancelAnimationFrame(flight.current.raf)
    flight.current.raf = 0; flight.current.to = null
    ref.current?.querySelector('svg[role="img"]')?.classList.remove('flying') // a gesture took over: names and icons come straight back
  }
  // flyTo is built further down (it needs the projection); this forwards to it, so reset and the effects can use it
  const flyRef = useRef<(f: Cam | ((c: Cam) => Cam), minBump?: number, together?: boolean) => void>(() => {})
  const flyTo = (f: Cam | ((c: Cam) => Cam), minBump = 0, together = false) => flyRef.current(f, minBump, together)
  // every other camera change (rotation, the borders moving) starts from where the glide or a flight got to, at once
  const setCam = (f: Cam | ((c: Cam) => Cam)) => {
    stopFlight()
    const g = glide.current
    if (g.timer) { clearTimeout(g.timer); g.timer = 0 }
    g.dirty = false; g.since = 0; g.zoomed = false
    // liveCam is always the latest camera (as shown, or about to be): updated here at once, so a flight started in the
    // same moment (a level change right after the borders moved) starts from it and not from the last frame drawn
    const next = typeof f === 'function' ? f(liveCam.current) : f
    liveCam.current = next
    setCamState(next)
  }
  const { t: target, zoom, yaw } = cam
  const { right, fwdH, fwd, up } = basis(yaw)

  // Zoom-out stops at the borders of the map, and the view cannot be moved off it. The borders are measured from
  // what is actually drawn - the floor outlines, and the campus around them (ground, water, roads, neighbouring
  // buildings, trees and landmarks) when the backend sent surroundings - and not from the site's declared bounds,
  // which cover more ground than the drawing and left dead space around the map. Measured on screen at the current
  // rotation, so the limit still holds after you turn the map.
  const contentBox = useMemo(() => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    const add = (x: number, y: number, z: number) => {
      const r: V3 = [x - centre[0], y, z - centre[2]], a = dot(r, right), b = -dot(r, up)
      if (a < x0) x0 = a
      if (a > x1) x1 = a
      if (b < y0) y0 = b
      if (b > y1) y1 = b
    }
    const high = topDown ? 0 : Math.max(WALL_H, massTop)
    for (const f of lvl.floors) for (const p of f) { add(p[0], -SLAB_T, p[1]); add(p[0], high, p[1]) }
    if (site) {
      for (const a of site.areas) for (const p of a.polygon) add(p[0], GROUND_Y, p[1])
      for (const r of site.roads) for (const p of r.points) add(p[0], GROUND_Y, p[1])
      for (const bd of site.buildings) { const h = topDown ? 0 : Math.min(16, bd.levels * 3.2); for (const p of bd.polygon) { add(p[0], GROUND_Y, p[1]); add(p[0], GROUND_Y + h, p[1]) } }
      for (const t of treesOf(building)) add(t[0], GROUND_Y + (topDown ? 0 : 3.4), t[1])
      for (const m of site.landmarks) add(m.pos[0], GROUND_Y, m.pos[1])
    }
    return Number.isFinite(x0) ? { x0, x1, y0, y1 } : { x0: -1, x1: 1, y0: -1, y1: 1 }
  }, [lvl, site, building, massTop, topDown, centre, yaw]) // eslint-disable-line
  // The borders use the whole window: the panels float over the map (the side panel on the desktop, the top and bottom
  // panels on a phone), so the map runs under them to the window's edges instead of stopping at a panel and leaving a
  // blank strip of background behind it. Framing a place still uses the panel margins, so it lands between the panels.
  const visW = Math.max(120, size.w), visH = Math.max(120, size.h)
  const zoomFit = useMemo(() => {
    // the map still covers the view: zooming out stops when its borders reach the edges, so there is never a band of
    // empty background around it. The campus is far wider than it is deep, so at that point the far ends of it are
    // off screen and you pan to them.
    const cw = contentBox.x1 - contentBox.x0, ch = contentBox.y1 - contentBox.y0
    return Math.max(0.02, (Math.min(cw / visW, ch / visH) * size.h) / baseVh)
  }, [contentBox, visW, visH, size.h, baseVh])
  // The zoom at which the campus turns into the 3D scene. On a tall, narrow phone screen the zoom-out limit above
  // comes before MASS_ZOOM, so the scene was never reached: the phone stayed on one floor plan. There it starts a little
  // before the limit instead, so the phone opens on the whole campus and zooming out shows it. Screens that reach
  // MASS_ZOOM keep it.
  const massAt = zoomFit >= MASS_ZOOM ? MASS_ZOOM : zoomFit * 0.8
  // Keep the view inside those borders. When the map is smaller than the view in one direction it is centred in it
  // instead, so zooming right out never leaves the map off to one side.
  const clampView = (t: V3, z: number): V3 => {
    const vh = baseVh * z, vw = vh * aspect, sp = Math.sin(pitch)
    const w = vw, h = vh // the whole window (see visW above)
    const ox = 0, oy = 0
    const rt: V3 = [t[0] - centre[0], 0, t[2] - centre[2]]
    let vx = dot(rt, right) + ox, vy = -dot(rt, up) + oy
    vx = w >= contentBox.x1 - contentBox.x0 ? (contentBox.x0 + contentBox.x1) / 2 : Math.min(contentBox.x1 - w / 2, Math.max(contentBox.x0 + w / 2, vx))
    vy = h >= contentBox.y1 - contentBox.y0 ? (contentBox.y0 + contentBox.y1) / 2 : Math.min(contentBox.y1 - h / 2, Math.max(contentBox.y0 + h / 2, vy))
    const a = vx - ox, b = -(vy - oy) / sp
    return [centre[0] + right[0] * a + fwdH[0] * b, 0, centre[2] + right[2] * a + fwdH[2] * b]
  }
  // back to the starting view, but never further out than the zoom-out limit the - button stops at (framing the whole
  // floor could ask for more than that, so reset used to show the map smaller than zooming out ever could)
  // Flown to (zoomed out and in) unless the view itself changes (2D <-> 3D, another building), which can only be redrawn.
  const reset = (snap = false, bump = 0) => { const f = framed(), z = Math.min(f.zoom, zoomFit), to = { ...f, zoom: z, t: clampView(f.t, z) }; if (snap) setCam(to); else flyTo(to, bump) }
  // the borders moved (window resized, a panel opened, 3D <-> 2D, map turned): pull the view back inside them
  useEffect(() => {
    const fit = (c: Cam) => { const z = Math.min(c.zoom, zoomFit), t = clampView(c.t, z); return z === c.zoom && t[0] === c.t[0] && t[2] === c.t[2] ? c : { ...c, zoom: z, t } }
    if (flight.current.to) flyTo(fit) // mid-flight (a tapped block switching level): keep flying, to a target inside the borders
    else setCam(fit)
  }, [zoomFit, contentBox]) // eslint-disable-line
  // changing level keeps the view: same spot, same scale, same rotation (the levels share one plan), so you stay on
  // the building you were looking at. it still reframes when the new level has something to show (a route stretch,
  // a picked place) or nothing near where you were looking (that block has no such level)
  const seen = useRef({ building, floor, topDown, vh: 0 })
  useEffect(() => {
    const s = seen.current
    seen.current = { ...s, building, floor, topDown }
    // where the camera is (or is flying to: a tapped block flies in and switches level on the way)
    const at = flight.current.to ?? liveCam.current, vh = flight.current.to ? baseVh * flight.current.to.zoom : s.vh
    const levelChange = s.floor !== floor && s.building === building && s.topDown === topDown
    if (vh > 0 && levelChange && !focusKey) {
      const half = Math.max(10, (vh * aspect) / 2) // metres either side of where you were looking
      const near = lvl.floors.some(f => f.some(p => Math.abs(p[0] - at.t[0]) < half && Math.abs(p[1] - at.t[2]) < half))
      // same spot and scale, with a short zoom out and back in so the change of level reads as a transition
      if (near) { flyTo(c => { const z = Math.min(zoomFit, Math.max(0.02, vh / baseVh)); return { ...c, zoom: z, t: clampView(c.t, z) } }, 0.1); return }
    }
    // a new view (2D <-> 3D, another building, the first frame) is drawn at once; a picked place or a new level flies
    reset(s.building !== building || s.topDown !== topDown || s.vh === 0, levelChange ? 0.1 : 0)
  }, [centre, floor, topDown, focusKey, size.ready]) // eslint-disable-line
  useEffect(() => { seen.current.vh = baseVh * zoom }, [baseVh, zoom]) // the scale you were at, for the next level change

  const projAt = (p: V3, t: V3): Vec2 => { const r: V3 = [p[0] - t[0], p[1] - t[1], p[2] - t[2]]; return [dot(r, right), -dot(r, up)] }
  const proj = (p: V3) => projAt(p, centre) // fixed around the floor centre
  const view = projAt(target, centre) // where the camera looks, in the same units (moves the viewBox only)
  const pt = (p: V3) => proj(p).join(',')
  const at = (id: string, y = 0): Vec2 => { const n = node.get(id)!; return proj([n.pos[0], y, n.pos[1]]) }

  const vh = baseVh * zoom
  const vw = vh * aspect
  const k = vh / size.h // metres per screen pixel
  const pxPerM = 1 / k
  const massMode = !!mass && mass.filter(m => m.levels.some(l => l.elev <= 0.01)).length >= 2 && !topDown && zoom >= massAt // a campus (2+ blocks on the ground); one building stays a floor plan
  // While the rendered 3D campus is showing, the floor plan underneath (slabs, walls, windows, rooms, SVG ground) is
  // hidden by the stylesheet. It is built in the background once the campus has been still for a moment (planWarm,
  // below), so zooming in to a floor only has to show it instead of building the whole floor in that one frame. While
  // the campus is being turned it is not kept up to date (every frame would rebuild thousands of hidden shapes); it is
  // built again, in the background, once the turning stops.
  const [turning, setTurning] = useState(false) // the map is being turned
  const [planWarm, setPlanWarm] = useState(false)
  const hidePlan = massMode && campus3d === 'ready' && (!planWarm || turning)
  // Toilet / lift / stairs / food markers and entrance diamonds are floor detail. They stay off while the campus is
  // on screen, and only come in once you are zoomed into a floor, so they don't carpet the map before you have even
  // picked a building. Landmarks outside the buildings (MRT, buses, shops) are orientation, so they are not gated.
  const showIcons = !massMode && pxPerM >= ICONS_FROM
  // markers sit on their floor (memoised: the label pass depends on it, and a new function every render re-ran that pass)
  const lift = useCallback((id: string) => (massMode ? building.levels[node.get(id)?.level ?? floor]?.elevation ?? 0 : 0), [massMode, building, node, floor])

  // floor slab (top + visible edges)
  const slab = useMemo(() => hidePlan ? [] : lvl.floors.map(f => {
    const sides: V3[][] = []
    if (!topDown) for (let i = 0; i < f.length; i++) {
      const p = f[i], q = f[(i + 1) % f.length]
      const cx = (p[0] + q[0]) / 2 - centre[0], cz = (p[1] + q[1]) / 2 - centre[2]
      if (dot([cx, 0, cz], fwd) >= 0) continue
      sides.push([[p[0], 0, p[1]], [q[0], 0, q[1]], [q[0], -SLAB_T, q[1]], [p[0], -SLAB_T, p[1]]])
    }
    return { top: f.map(p => [p[0], 0, p[1]] as V3), sides }
  }), [lvl, centre, yaw, topDown, hidePlan]) // eslint-disable-line

  // Blocks with no floor at the level being looked at (E4 has 1 storey, E3 has 4): the floor plan only draws this level,
  // so without this they vanished as soon as you zoomed in from the 3D campus. They are drawn as a grey outline of
  // their roof on the ground, under this level's floors, and labelled with the floors they do have.
  const shorter = useMemo(() => {
    if (massMode || !mass) return []
    return mass.filter(m => !/^BR/i.test(m.name) && m.levels.length && !m.levels.some(L => L.level === floor)).map(m => {
      const top = m.levels[m.levels.length - 1], first = m.levels[0].level + 1, last = top.level + 1
      const d = top.rings.map(r => `M${r.map(p => pt([p[0], 0, p[1]])).join('L')}Z`).join('')
      return { name: m.name, d, centre: m.centre, note: first === last ? `Level ${first} only` : `Levels ${first}–${last}` }
    })
  }, [mass, massMode, floor, yaw, topDown]) // eslint-disable-line

  // walls as boxes, far to near. In 3D long walls are cut into short pieces first: sorting whole walls by their
  // middle drew long walls over the short walls they cross (angled blocks looked like floors stacked on each other).
  // The number of pieces is capped (MAX_PIECES) so big floors stay quick to draw, and while you're turning the map
  // whole walls are used (as fast as before); the pieces come back when you let go.
  // Doors a person is not going to walk through stay shut. A door is drawn open when the route passes close to it,
  // or when it belongs to where they are standing or heading - so an open door means "this one is yours", instead of
  // every room on the floor hanging open at once.
  const routeRuns = useMemo(() => {
    const cache = new Map<string, Vec2[][]>()
    for (const ids of [...lines, ...done]) {
      const key = ids.join('|')
      if (cache.has(key)) continue
      const runs: string[][] = []
      let cur: string[] = []
      for (const id of ids) { if (node.get(id)?.level === floor) cur.push(id); else if (cur.length) { runs.push(cur); cur = [] } }
      if (cur.length) runs.push(cur)
      cache.set(key, runs.filter(r => r.length > 1).map(r => drawnRoute(building, floor, r.map(id => node.get(id)!.pos), r.map(id => node.get(id)!.kind !== 'turn'))))
    }
    return cache
  }, [lines, done, building, floor, node])
  // Every stretch of route drawn on this floor, as plain segments, so a door can ask whether the route goes
  // through it rather than merely passes nearby.
  const routeSegs = useMemo(() => {
    const segs: [Vec2, Vec2][] = []
    for (const runs of routeRuns.values()) for (const r of runs) for (let i = 1; i < r.length; i++) segs.push([r[i - 1], r[i]])
    return segs
  }, [routeRuns])
  const turningRef = useRef(false)
  // build the hidden floor plan in the background: 0.5 s after the campus last moved, as an interruptible (transition)
  // render, so a touch that comes in meanwhile is handled first
  useEffect(() => {
    if (!massMode || campus3d !== 'ready') return
    if (turning) { if (planWarm) setPlanWarm(false); return } // eslint-disable-line react-hooks/set-state-in-effect
    if (planWarm) return
    const id = window.setTimeout(() => startTransition(() => setPlanWarm(true)), 500)
    return () => clearTimeout(id)
  }, [massMode, campus3d, turning, planWarm, cam])
  // the flat picture of the whole site behind the map (placeBack): added once the map itself is on screen
  const [backOn, setBackOn] = useState(false)
  useEffect(() => { const id = window.setTimeout(() => startTransition(() => setBackOn(true)), 250); return () => clearTimeout(id) }, [])
  const walls = useMemo(() => {
    const out: { depth: number; x?: [string, string]; polys: { pts: V3[]; shade: number; cls?: string }[] }[] = []
    if (hidePlan) return out
    let total = 0
    for (const wl of lvl.walls) total += Math.hypot(wl.b[0] - wl.a[0], wl.b[1] - wl.a[1])
    const cap = size.w * size.h > 480000 ? MAX_PIECES : Math.round(MAX_PIECES * 0.36)
    const piece = topDown || turning ? Infinity : Math.max(PIECE_M, total / cap)
    const finish = wallFacades(building, floor) // exterior wall colours [side, top] per wall, from its block
    for (const [wi, wl] of lvl.walls.entries()) {
      const dx = wl.b[0] - wl.a[0], dz = wl.b[1] - wl.a[1], len = Math.hypot(dx, dz) || 1
      const ux = dx / len, uz = dz / len, t = wl.thickness / 2, nx = -uz * t, nz = ux * t
      const n = Math.max(1, Math.ceil(len / piece))
      for (let k = 0; k < n; k++) {
        // piece from s0 to s1 along the wall (the real ends stick out by half the thickness, like before)
        const s0 = k === 0 ? -t : (k * len) / n - 0.01, s1 = k === n - 1 ? len + t : ((k + 1) * len) / n + 0.01
        const A: Vec2 = [wl.a[0] + ux * s0, wl.a[1] + uz * s0], B: Vec2 = [wl.a[0] + ux * s1, wl.a[1] + uz * s1]
        const c: Vec2[] = [[A[0] + nx, A[1] + nz], [B[0] + nx, B[1] + nz], [B[0] - nx, B[1] - nz], [A[0] - nx, A[1] - nz]]
        const mid: Vec2 = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2]
        const polys: { pts: V3[]; shade: number }[] = []
        if (!topDown) for (let i = 0; i < 4; i++) {
          if ((i === 1 && k < n - 1) || (i === 3 && k > 0)) continue // inner cut ends are hidden by the next piece
          const p = c[i], q = c[(i + 1) % 4]
          const mx = (p[0] + q[0]) / 2 - mid[0], mz = (p[1] + q[1]) / 2 - mid[1]
          if (dot([mx, 0, mz], fwd) >= 0) continue
          polys.push({ pts: [[p[0], 0, p[1]], [q[0], 0, q[1]], [q[0], WALL_H, q[1]], [p[0], WALL_H, p[1]]], shade: dot([mx, 0, mz], right) < 0 ? 1 : 2 })
        }
        polys.push({ pts: c.map(p => [p[0], WALL_H, p[1]] as V3), shade: n > 1 ? 3 : 0 }) // 3 = top of a cut piece (no outline, so no seams)
        out.push({ depth: dot([mid[0], 0, mid[1]], fwd), x: wl.exterior ? finish[wi] ?? ['', ''] : undefined, polys })
      }
    }
    // Doors: one leaf per doorway, hinged at the start of the span and opened by DOOR_OPEN. A span wider than
    // 1.5 m gets two leaves, one hinged at each end.
    // A door opens only when the route goes through it: the drawn line has to cross the doorway itself. Passing
    // along a corridor leaves the doors down that corridor shut, because the line runs parallel to their spans
    // instead of across them. Closed is the default and costs nothing to decide when no route is on this floor.
    const side = (a: Vec2, c: Vec2, q: Vec2) => (c[0] - a[0]) * (q[1] - a[1]) - (c[1] - a[1]) * (q[0] - a[0])
    const crosses = (a: Vec2, c: Vec2, q: Vec2, r: Vec2) => side(a, c, q) * side(a, c, r) < 0 && side(q, r, a) * side(q, r, c) < 0
    for (const dr of lvl.doors ?? []) {
      const dx = dr.b[0] - dr.a[0], dz = dr.b[1] - dr.a[1], len = Math.hypot(dx, dz)
      if (len < 0.5) continue
      // the span reaches a little past each jamb, so a line that stops on the threshold still counts as through
      const ex2 = (dx / len) * 0.15, ez2 = (dz / len) * 0.15
      const spanA: Vec2 = [dr.a[0] - ex2, dr.a[1] - ez2], spanB: Vec2 = [dr.b[0] + ex2, dr.b[1] + ez2]
      const open = routeSegs.some(([q, r]) => crosses(spanA, spanB, q, r))
      const swing = open ? DOOR_OPEN : 0 // a shut leaf lies along its own doorway
      const ux = dx / len, uz = dz / len, ca = Math.cos(swing), sa = Math.sin(swing)
      const leaves: [Vec2, number, number][] = len > 1.5 ? [[dr.a, 1, len / 2], [dr.b, -1, len / 2]] : [[dr.a, 1, len]]
      for (const [h, dir, w] of leaves) {
        const ex = h[0] + (ux * dir * ca - uz * sa) * w, ez = h[1] + (uz * dir * ca + ux * sa) * w
        const pts: V3[] = topDown ? [[h[0], 0.05, h[1]], [ex, 0.05, ez]] : [[h[0], 0, h[1]], [ex, 0, ez], [ex, WALL_H * 0.95, ez], [h[0], WALL_H * 0.95, h[1]]]
        out.push({ depth: dot([(h[0] + ex) / 2, 0, (h[1] + ez) / 2], fwd) - 0.2, polys: [{ pts, shade: 0, cls: `m-door${open ? ' open' : ''}` }] })
      }
    }
    return out.sort((a, b) => b.depth - a.depth)
  }, [lvl, topDown, yaw, turning, building, floor, routeSegs, size.w, size.h, hidePlan]) // eslint-disable-line

  const zone = (id: string, half: number, cls: string) => {
    const n = node.get(id)!, [x, z] = n.pos
    return <polygon key={`z-${id}`} className={cls} points={[[x - half, z - half], [x + half, z - half], [x + half, z + half], [x - half, z + half]].map(p => pt([p[0], 0.02, p[1]])).join(' ')} />
  }
  // slabs, stair / lift zones and walls: rebuilt only when the floor or the rotation changes (not on pan / zoom)
  const under = useMemo(() => <>
    {slab.map((s, i) => <g key={i}>
      {s.sides.map((sd, j) => <polygon key={j} className="m-slab-side" points={sd.map(pt).join(' ')} />)}
      <polygon className="m-slab" points={s.top.map(pt).join(' ')} />
    </g>)}
    {floorNodes.filter(n => n.kind === 'stairs').map(n => zone(n.id, 2.2, 'm-zone stairs'))}
    {floorNodes.filter(n => n.kind === 'lift').map(n => zone(n.id, 2.2, 'm-zone lift'))}
  </>, [slab, floorNodes]) // eslint-disable-line
  // exterior walls pass their block colours to the stylesheet as --xs (side) and --xt (top)
  const wallShapes = useMemo(() => walls.map((w, i) => w.polys.map((p, j) => <polygon key={`${i}-${j}`} className={p.cls ?? `m-wall s${p.shade}${w.x ? ' x' : ''}`}
    style={!p.cls && w.x && w.x[0] ? { '--xs': w.x[0], '--xt': w.x[1] } as React.CSSProperties : undefined} points={p.pts.map(pt).join(' ')} />)),
    [walls, centre]) // eslint-disable-line
  // ---- surroundings: areas (water, green, plaza), roads and paths, neighbouring buildings, trees ----
  const ground = useMemo(() => {
    if (!site || hidePlan) return null
    const G = (p: Vec2, y = GROUND_Y) => pt([p[0], y, p[1]])
    const out: React.ReactElement[] = []
    site.areas.forEach((a, i) => out.push(<polygon key={`a${i}`} className={`g-area g-${a.kind}`} points={a.polygon.map(p => G(p)).join(' ')} />))
    // Roads: every casing is drawn before any surface, so the casing of one road does not cross the surface of
    // another at a junction.
    site.roads.forEach((r, i) => { if (r.kind === 'road') out.push(<polyline key={`re${i}`} className="g-road-edge" points={r.points.map(p => G(p)).join(' ')} strokeWidth={r.width + 1.6} />) })
    site.roads.forEach((r, i) => out.push(<polyline key={`r${i}`} className={r.kind === 'road' ? 'g-road' : r.kind === 'cycle' ? 'g-cycle' : 'g-path'} points={r.points.map(p => G(p)).join(' ')} strokeWidth={r.width} />))
    // Neighbouring buildings: extruded to at most 16 m and drawn far to near. Only the faces towards the camera
    // are drawn.
    const mid = (poly: Vec2[]): V3 => [poly.reduce((a, p) => a + p[0], 0) / poly.length, 0, poly.reduce((a, p) => a + p[1], 0) / poly.length]
    const blds = site.buildings.map(b => ({ b, d: dot(mid(b.polygon), fwd) })).sort((p, q) => q.d - p.d)
    blds.forEach(({ b }, bi) => {
      const poly = b.polygon, h = topDown ? 0 : Math.min(16, b.levels * 3.2), y1 = GROUND_Y + h
      const ccw = poly.reduce((a, p, i) => { const q = poly[(i + 1) % poly.length]; return a + p[0] * q[1] - q[0] * p[1] }, 0) > 0
      const faces: { d: number; el: React.ReactElement }[] = []
      if (h > 0) poly.forEach((p, i) => {
        const q = poly[(i + 1) % poly.length], dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz)
        if (len < 0.3) return
        const nx = ((ccw ? dz : -dz) / len), nz = ((ccw ? -dx : dx) / len) // outward normal of the edge
        if (dot([nx, 0, nz], fwd) >= 0) return
        faces.push({ d: dot([(p[0] + q[0]) / 2, 0, (p[1] + q[1]) / 2], fwd), el: <polygon key={i} className={`g-bld-face ${dot([nx, 0, nz], right) < 0 ? 'a' : 'b'}`} points={[G(p), G(q), G(q, y1), G(p, y1)].join(' ')} /> })
      })
      faces.sort((a, c) => c.d - a.d)
      out.push(<g key={`b${bi}`}>{faces.map(f => f.el)}<polygon className="g-bld-roof" points={poly.map(p => G(p, y1)).join(' ')} /></g>)
    })
    // Trees, far to near: a ground shadow (3D only) and a crown circle raised by the crown height.
    const crown = topDown ? 0 : 3.4
    const trees = treesOf(building).map(t => ({ t, d: dot([t[0], 0, t[1]], fwd) })).sort((p, q) => q.d - p.d)
    trees.forEach(({ t }, i) => {
      const [gx, gy] = proj([t[0], GROUND_Y, t[1]]), [cx, cy] = proj([t[0], GROUND_Y + crown, t[1]])
      out.push(<g key={`t${i}`}>{!topDown && <ellipse className="g-tree-shadow" cx={gx + 1.4} cy={gy + 0.3} rx={3.2} ry={1.7} />}<circle className="g-tree" cx={cx} cy={cy} r={3} /><circle className="g-tree-hi" cx={cx - 0.8} cy={cy - 0.9} r={1.5} /></g>)
    })
    return <g className="ground">{out}</g>
  }, [site, building, yaw, topDown, centre, hidePlan]) // eslint-disable-line
  // Door sills: a strip 0.28 m wide on the floor across each door span. One path per floor.
  const sills = useMemo(() => {
    if (hidePlan) return null
    let d = ''
    for (const dr of lvl.doors ?? []) {
      const dx = dr.b[0] - dr.a[0], dz = dr.b[1] - dr.a[1], len = Math.hypot(dx, dz) || 1, nx = (-dz / len) * 0.14, nz = (dx / len) * 0.14
      d += 'M' + [[dr.a[0] + nx, dr.a[1] + nz], [dr.b[0] + nx, dr.b[1] + nz], [dr.b[0] - nx, dr.b[1] - nz], [dr.a[0] - nx, dr.a[1] - nz]].map(q => pt([q[0], 0.015, q[1]])).join('L') + 'Z'
    }
    return d ? <path className="m-sill" d={d} /> : null
  }, [lvl, centre, yaw, topDown, hidePlan]) // eslint-disable-line
  // Windows: glass over the wall top and, in 3D, over the wall face towards the camera. Two paths per floor, drawn
  // after the walls so that the wall tops do not cover them.
  const glass = useMemo(() => {
    if (hidePlan) return null
    let top = '', side = ''
    for (const wn of lvl.windows ?? []) {
      const dx = wn.b[0] - wn.a[0], dz = wn.b[1] - wn.a[1], len = Math.hypot(dx, dz) || 1
      const t = wn.thickness / 2 + 0.04, nx = (-dz / len) * t, nz = (dx / len) * t
      const c: Vec2[] = [[wn.a[0] + nx, wn.a[1] + nz], [wn.b[0] + nx, wn.b[1] + nz], [wn.b[0] - nx, wn.b[1] - nz], [wn.a[0] - nx, wn.a[1] - nz]]
      top += 'M' + c.map(q => pt([q[0], WALL_H + 0.01, q[1]])).join('L') + 'Z'
      if (topDown) continue
      for (const i of [0, 2]) {
        const a = c[i], b = c[i + 1]
        if (dot([i === 0 ? nx : -nx, 0, i === 0 ? nz : -nz], fwd) >= 0) continue // face away from the camera
        side += 'M' + [pt([a[0], WALL_H * 0.3, a[1]]), pt([b[0], WALL_H * 0.3, b[1]]), pt([b[0], WALL_H * 0.92, b[1]]), pt([a[0], WALL_H * 0.92, a[1]])].join('L') + 'Z'
      }
    }
    return <>{side && <path className="m-glass side" d={side} />}{top && <path className="m-glass" d={top} />}</>
  }, [lvl, centre, yaw, topDown, hidePlan]) // eslint-disable-line
  // ---- rooms coloured by type: the backend sends each room's outline as a floor polygon, and each room has a place ----
  const rooms = useMemo(() => {
    const polys = lvl.floors
    if (polys.length < 2) return null // one big slab: nothing to colour
    const box = polys.map(f => { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (const [x, z] of f) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z) } return [x0, x1, z0, z1] })
    // the room a point is in: the smallest outline round it (a corridor's outline can surround the rooms off it)
    const area = polys.map(f => { let a = 0; for (let i = 0; i < f.length; i++) { const q = f[(i + 1) % f.length]; a += f[i][0] * q[1] - q[0] * f[i][1] } return Math.abs(a) / 2 })
    const which = (x: number, z: number) => { let best = -1; for (let i = 0; i < polys.length; i++) { const b = box[i]; if (x >= b[0] && x <= b[1] && z >= b[2] && z <= b[3] && (best < 0 || area[i] < area[best]) && inPoly(x, z, polys[i])) best = i } return best }
    const cls: string[] = polys.map(() => 'r-room')
    const names: string[] = polys.map(() => '')
    const tint: (string | undefined)[] = polys.map(() => undefined) // per room: link bridge colour, if any
    const icons: { id: string; icon: string }[] = []
    for (const p of building.pois) {
      const n = node.get(p.node)
      if (!n || n.level !== floor) continue
      const c = roomClass(p.category ?? '', p.name ?? ''), i = which(n.pos[0], n.pos[1])
      // a stair / lift place does not make a big outline (a corridor round it) a stair or a lift
      if (i >= 0 && cls[i] === 'r-room' && !((c === 'r-stair' || c === 'r-lift') && area[i] > 90)) cls[i] = c
      if (i >= 0 && !names[i]) names[i] = p.name ?? ''
      if (ICON_OF[c]) icons.push({ id: p.node, icon: ICON_OF[c] })
    }
    // Link bridges: the room that contains the bridge's place node takes the bridge colour.
    for (const p of building.pois) {
      const colour = bridgeTint.byPlace.get(p.id), n = node.get(p.node)
      if (!colour || !n || n.level !== floor) continue
      const i = which(n.pos[0], n.pos[1])
      if (i >= 0) tint[i] = colour
    }
    return { cls, names, tint, which, icons }
  }, [building, floor, lvl, node, bridgeTint])
  const roomShapes = useMemo(() => !hidePlan && rooms && lvl.floors.map((f, i) => <polygon key={`rm-${i}`} className={`m-room ${rooms.cls[i]}`} style={rooms.tint[i] ? { fill: `color-mix(in srgb, ${rooms.tint[i]} 34%, #fff)` } : undefined} points={f.map(p => pt([p[0], 0.01, p[1]])).join(' ')} />),
    [rooms, lvl, centre, yaw, topDown, hidePlan]) // eslint-disable-line
  // ---- furniture (interiors.ts): laid out once per floor, projected once per rotation, and drawn as one path per
  // kind (plus one for the shadows) from only the rooms on screen - so even a floor full of desks is a dozen
  // elements. Shown once you are zoomed in to rooms, and left out while the map is being turned.
  const furnWorld = useMemo(() => rooms ? furnish(lvl.floors, rooms.cls, rooms.names) : null, [rooms, lvl])
  const showFurn = !!furnWorld && !massMode && pxPerM >= FURN_FROM && !turning
  // projected once you first zoom in to rooms, and kept while the floor and rotation stay the same, so zooming back
  // and forth across FURN_FROM only hides and shows it instead of rebuilding it
  const [furnWanted, setFurnWanted] = useState(false)
  if (showFurn && !furnWanted) setFurnWanted(true)
  useEffect(() => { setFurnWanted(false) }, [lvl, yaw, topDown]) // eslint-disable-line react-hooks/set-state-in-effect
  // Per piece: kind, outline, height and its centre on screen (for culling). The path strings of a piece (top
  // outline and shadow) are made the first time it comes on screen and kept: a level spans the whole campus, and
  // writing out every piece on it at once stalled the zoom-in to rooms for a few hundred milliseconds.
  const furnProj = useMemo(() => {
    if (!furnWanted || !furnWorld) return null
    const f2 = (p: V3) => { const q = proj(p); return q[0].toFixed(2) + ',' + q[1].toFixed(2) }
    const pieces: { kind: string; s: Vec2[]; h: number; x: number; y: number }[] = []
    for (const [kind, list] of furnWorld) {
      const h = topDown ? 0.03 : FURN_H[kind]
      for (const s of list) {
        const c = proj([s[0][0], 0, s[0][1]])
        pieces.push({ kind, s, h, x: c[0], y: c[1] })
      }
    }
    const made: ([string, string] | undefined)[] = []
    // top outline and shadow outline of piece i
    const paths = (i: number) => {
      let p = made[i]
      if (!p) {
        const { s, h } = pieces[i]
        p = made[i] = ['M' + s.map(q => f2([q[0], h, q[1]])).join('L') + 'Z', topDown ? '' : 'M' + s.map(q => f2([q[0], 0.02, q[1]])).join('L') + 'Z']
      }
      return p
    }
    return { pieces, paths }
  }, [furnWanted, furnWorld, centre, yaw, topDown]) // eslint-disable-line
  const furnShapes = useMemo(() => {
    if (!furnProj || !showFurn) return null
    const x0 = view[0] - vw, x1 = view[0] + vw, y0 = view[1] - vh, y1 = view[1] + vh // the view and half a view round it
    const d = new Map<string, string>()
    let sh = ''
    furnProj.pieces.forEach((f, i) => {
      if (!(f.x > x0 && f.x < x1 && f.y > y0 && f.y < y1)) return
      const [top, shadow] = furnProj.paths(i)
      d.set(f.kind, (d.get(f.kind) ?? '') + top); sh += shadow
    })
    return <g className="m-furn">{sh && <path className="f-shadow" d={sh} />}{[...d].map(([kind, p]) => <path key={kind} className={`f-${kind}`} d={p} />)}</g>
  }, [furnProj, showFurn, view[0], view[1], vw, vh]) // eslint-disable-line
  // ---- 3D campus: blocks far to near, each floor a slab with walls, window bands and a roof ----
  const massShapes = useMemo(() => {
    // Built only while it is drawn: the rendered campus (Campus3D) takes its place once ready.
    if (!massMode || !mass || campus3d === 'ready') return null
    const out: React.ReactElement[] = []
    const blocks = [...mass].sort((a, b) => dot([b.centre[0], 0, b.centre[1]], fwd) - dot([a.centre[0], 0, a.centre[1]], fwd))
    for (const m of blocks) for (const L of m.levels) {
      // a colour picked in the Studio replaces the block's finish
      const own = building.blockColours?.[m.name]
      const y0 = L.elev, y1 = L.elev + L.h - 0.15, fc = own ? undefined : facadeOf(m.name, building)
      const faces: { d: number; el: React.ReactElement }[] = []
      L.rings.forEach((r, ri) => r.forEach((p, i) => {
        const q = r[(i + 1) % r.length], dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz)
        if (len < 0.3) return
        const nx = dz / len, nz = -dx / len // outward (the filled side is on the left)
        if (dot([nx, 0, nz], fwd) >= 0) return // faces away from the camera
        const shade = dot([nx, 0, nz], right) < 0 ? 'a' : 'b'
        const d = dot([(p[0] + q[0]) / 2, 0, (p[1] + q[1]) / 2], fwd)
        const pts = [pt([p[0], y0, p[1]]), pt([q[0], y0, q[1]]), pt([q[0], y1, q[1]]), pt([p[0], y1, p[1]])].join(' ')
        const detail = faceDetail(fc, p, dx / len, dz / len, len, y0, y1)
        // with a finish the wall polygon is drawn over the texture: outline, plus shading on walls facing away from the light
        faces.push({ d, el: fc ? <g key={`${ri}-${i}`}>{detail}<polygon className={`m-face ${shade}`} points={pts} /></g>
          : <g key={`${ri}-${i}`}><polygon className={`m-face ${shade}`} points={pts} />{detail}</g> })
      }))
      faces.sort((a, b) => b.d - a.d)
      const roof = L.rings.map(r => 'M' + r.map(p => pt([p[0], y1, p[1]])).join('L') + 'Z').join('')
      const state = L.level === floor ? ' cur' : L.level > floor ? ' above' : ''
      const top = L === m.levels[m.levels.length - 1] // the roof of the top level carries the solar panels
      // Colour family: link bridges (br), west blocks (w), east blocks (e). A block with a finish passes its colours
      // to the stylesheet as CSS variables (--fe, --fr, --frim, --frw); a bridge with a known colour passes it as --bc.
      // A colour picked for the block in the Studio wins over all of these (class "tint", also passed as --bc).
      const fam = /^BR/i.test(m.name) ? 'br' : /^W/i.test(m.name) ? 'w' : 'e', bc = own ?? bridgeTint.byBlock.get(m.name)
      const style = (bc ? { '--bc': bc } : fc ? { '--fe': fc.edge, '--fr': fc.roof, '--frim': fc.rim, '--frw': fc.rimWidth } : undefined) as React.CSSProperties | undefined
      // SIT sign: on the top level, near the top right of the widest face towards the camera
      let sign: React.ReactElement | null = null
      if (fc?.sign && top) {
        let best: [Vec2, Vec2] | null = null, bl = 8
        for (const r of L.rings) r.forEach((p, i) => {
          const q = r[(i + 1) % r.length], len = Math.hypot(q[0] - p[0], q[1] - p[1])
          if (len > bl && dot([(q[1] - p[1]) / len, 0, -(q[0] - p[0]) / len], fwd) < 0) { bl = len; best = [p, q] }
        })
        if (best) {
          const [p, q] = best as [Vec2, Vec2], t = 1 - 5 / bl, [sx, sy] = proj([p[0] + (q[0] - p[0]) * t, y1 - 2, p[1] + (q[1] - p[1]) * t])
          sign = <g className="m-sign" transform={`translate(${sx} ${sy})`}><rect x={-3.5} y={-1.5} width={7} height={3} rx={0.4} /><text y={0.85} fontSize={2.4}>SIT</text></g>
        }
      }
      out.push(<g key={`${m.name}-${L.level}`} className={`m-mass fam-${fam}${fc ? ` fc fc-${fc.key}` : ''}${state}${own ? ' tint' : ''}`} style={style}>{faces.map(f => f.el)}<path className={`m-roof${top ? ' top' : ''}`} d={roof} fillRule="evenodd" />{sign}</g>)
    }
    return out
  }, [massMode, mass, campus3d, yaw, centre, floor, bridgeTint, building.blockColours, building.blockFacades]) // eslint-disable-line
  // One wall of a block in the 3D campus view, from corner p along (ux, uz) for len metres, between heights y0 and
  // y1. A block with a finish gets its texture (facadePatterns.tsx), drawn in wall coordinates through a matrix that
  // maps metres along the wall and height to the screen, so windows stay on the wall and line up floor by floor; then
  // the other finishes of the wall (wallPieces). Blocks without a finish (link bridges) get a
  // glass band with a vertical fin every 3 m.
  function faceDetail(fc: Facade | undefined, p: Vec2, ux: number, uz: number, len: number, y0: number, y1: number) {
    if (!fc) {
      if (len < 3 || y1 - y0 < 2.5) return null
      const at = (s: number, y: number) => pt([p[0] + ux * s, y, p[1] + uz * s])
      const a = 0.6, b = len - 0.6, wy0 = y0 + 1.1, wy1 = y1 - 0.7
      let fins = ''
      for (let s2 = a + 1.5; s2 < b - 0.5; s2 += 3) fins += `M${at(s2, wy0)}L${at(s2, wy1)}`
      return <><polygon className="m-win" points={[at(a, wy0), at(b, wy0), at(b, wy1), at(a, wy1)].join(' ')} />{fins && <path className="m-fin" d={fins} />}</>
    }
    const u: V3 = [ux, 0, uz], [e, f] = proj([p[0], 0, p[1]]), h = y1 - y0
    const m = `matrix(${dot(u, right).toFixed(5)} ${(-dot(u, up)).toFixed(5)} ${right[1].toFixed(5)} ${(-up[1]).toFixed(5)} ${e.toFixed(3)} ${f.toFixed(3)})`
    const pieces = wallPieces(fc, p, [p[0] + ux * len, p[1] + uz * len], fc.key)
    return <g transform={m}>
      {pieces.map(([s0, s1, k]) => <rect key={s0} x={s0} y={y0} width={s1 - s0} height={h} fill={k.startsWith('plain:') ? k.split(':')[1] : k === 'described' ? fc.wall[0] : `url(#wf-fc-${k})`} />)}
    </g>
  }
  const pinNode = pin && node.get(pin.node)?.level === floor ? pin : null
  const pinRoom = pinNode && rooms ? rooms.which(node.get(pinNode.node)!.pos[0], node.get(pinNode.node)!.pos[1]) : -1
  const entrances = useMemo(() => floorNodes.filter(n => /\bentrance\b/i.test(names?.get(n.id) ?? n.label)), [floorNodes, names])
  const hereNode = here && node.get(here)?.level === floor ? here : null
  // the route line on this floor: each unbroken stretch drawn down the middle of the corridors, through doorways and
  // round the corners (routeline.ts; the route itself is findRoute's, unchanged)
  const runsOf = (ids: string[]) => routeRuns.get(ids.join('|')) ?? []
  const onFloor = (ids: string[]) => { const y = 0.15 + (ids[0] ? lift(ids.find(id => node.get(id)?.level === floor) ?? ids[0]) : 0); return runsOf(ids).map(r => r.map(p => proj([p[0], y, p[1]]).join(',')).join(' ')) }
  // lifts / stairs on the route: the room lit up, and a lift / stairs sign over it saying where it takes you
  // (the one you're heading for pulses). Drawn at screen size, in px around the point.
  const vts = vertical.filter(v => node.get(v.node)?.level === floor)
  const vtMarker = (v: Vertical) => {
    const [x, y] = at(v.node, 0.15 + lift(v.node)), w = v.label ? v.label.length * 7.1 + 22 : 0, sk = k * 1.2
    const left = x - view[0] + (24 + w) * sk > vw / 2 - 64 * k
    return <g key={`vt-${v.node}`} className={`m-vt ${v.kind}${v.active ? ' on' : ''}`} transform={`translate(${x} ${y}) scale(${sk})`}>
      {v.active && <circle className="m-vt-pulse" r="14" />}
      <circle className="m-vt-foot" r="4" />
      <path className="m-vt-sign" d="M-15 -45h30a4 4 0 0 1 4 4v26a4 4 0 0 1-4 4H5l-5 6-5-6h-10a4 4 0 0 1-4-4v-26a4 4 0 0 1 4-4z" />
      <use href={v.kind === 'lift' ? '#wf-i-lift' : '#wf-i-stair'} x="-12" y="-40" width="24" height="24" />
      {v.label && <g transform={`translate(${left ? -22 - w : 22} -40)`}>
        <rect className="m-vt-tag" width={w} height="24" rx="7" />
        <text className="m-vt-tag-t" x="10" y="16" fontSize="12">{v.label}</text>
      </g>}
    </g>
  }
  // "you are here" sits on the drawn line (the nearest point of it), not off to the side where the graph point is
  const hereAt = (id: string): Vec2 => {
    const p = node.get(id)!.pos
    let best: Vec2 = p, d = 3.5
    for (const ids of lines) for (const r of runsOf(ids)) for (let i = 1; i < r.length; i++) {
      const a = r[i - 1], c = r[i], ex = c[0] - a[0], ez = c[1] - a[1], L2 = ex * ex + ez * ez || 1
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ez) / L2)), q: Vec2 = [a[0] + ex * t, a[1] + ez * t]
      const e = Math.hypot(q[0] - p[0], q[1] - p[1])
      if (e < d) { d = e; best = q }
    }
    return proj([best[0], 0.15 + lift(id), best[1]])
  }

  // ---- labels: never overlapping; block names when far, room names when close ----
  // Choosing which labels fit is by far the most expensive thing the map does: it walks every named point on the
  // floor, sorts them and collision-tests each one. It used to run on every pointer event, which is what made
  // panning feel heavy on a big floor. It does not need to: every label is placed in world coordinates, so while
  // you drag, the labels ride the viewBox and stay on their rooms. Only the choice of which ones fit depends on
  // where the camera is, and that can wait until you let go. So the pass runs off a settled copy of the camera,
  // a moment after it stops moving. Rotation is different - turning the map changes where everything projects to -
  // so yaw stays a live input and the pass re-runs with it.
  const [settled, setSettled] = useState({ t: cam.t, zoom: cam.zoom })
  useEffect(() => {
    const id = setTimeout(() => setSettled({ t: cam.t, zoom: cam.zoom }), 40)
    return () => clearTimeout(id)
  }, [cam.t, cam.zoom])

  type Lab = { x: number; y: number; text: string; cls: string; size: number }
  const { labels, marks } = useMemo(() => {
    const labels: Lab[] = []
    const marks: { x: number; y: number; icon: string; kind: string }[] = [] // landmark signs to draw
    const sView = projAt(settled.t, centre)
    const sK = (baseVh * settled.zoom) / size.h
    const sPxPerM = 1 / sK
    const sShowIcons = !massMode && sPxPerM >= ICONS_FROM
    const taken: [number, number, number, number][] = [] // boxes in px around the centre
    const free = (cx: number, cy: number, w: number, h: number) => {
      for (const [x0, y0, x1, y1] of taken) if (cx - w / 2 < x1 && cx + w / 2 > x0 && cy - h / 2 < y1 && cy + h / 2 > y0) return false
      return true
    }
    const size_w2 = size.w / 2, size_h2 = size.h / 2
    const tryAdd = (sx: number, sy: number, text: string, cls: string, size: number) => {
      const px = (sx - sView[0]) / sK, py = (sy - sView[1]) / sK, w = text.length * size * 0.56 + 8, h = size + 6
      if (Math.abs(px) > size_w2 + w || Math.abs(py) > size_h2 + h) return // off screen
      if (!free(px, py, w, h)) return
      taken.push([px - w / 2, py - h / 2, px + w / 2, py + h / 2])
      labels.push({ x: sx, y: sy, text, cls, size })
    }
    const keep = (sx: number, sy: number, r: number) => { const X = (sx - sView[0]) / sK, Y = (sy - sView[1]) / sK; taken.push([X - r, Y - r, X + r, Y + r]) }
    // keep the space around the pin / you markers clear
    for (const id of [pinNode?.node, hereNode]) if (id) { const [x, y] = at(id, 0.15); keep(x, y, 16) }
    if (pinNode) { const [x, y] = at(pinNode.node, 0.15), X = (x - sView[0]) / sK, Y = (y - sView[1]) / sK; const w = short(pinNode.label).length * 6.6 + 24; taken.push([X + 14, Y - 16, X + 18 + w, Y + 16]) }
    // keep the toilet / lift / stairs / food icons clear
    const iconAt = new Set<string>()
    if (rooms && sShowIcons) for (const { id } of rooms.icons) { iconAt.add(id); const [x, y] = at(id, 0.1); keep(x, y, 10) }
    if (highlight) for (const id of highlight.nodes) if (node.get(id)?.level === floor) { const [x, y] = at(id, 0.1 + lift(id)); keep(x, y, 15) }
    const nameOf = (id: string) => names ? names.get(id) : node.get(id)!.kind !== 'turn' ? node.get(id)!.label : undefined
    // entrances always get a label (people orient by them)
    // (only once zoomed in to a block; far out the block names come first and the diamonds mark the entrances)
    if (sShowIcons) for (const n of entrances) { const [sx, sy] = proj([n.pos[0], 0.1, n.pos[1]]); tryAdd(sx, sy + 16 * sK, short(nameOf(n.id) ?? 'Entrance'), 'm-label ent', 11) }
    // Landmarks: an icon with its name below. Skipped when off screen or when the icon would overlap a label
    // already placed.
    if (sShowIcons) for (const m of site?.landmarks ?? []) {
      const [sx, sy] = proj([m.pos[0], GROUND_Y, m.pos[1]]), X = (sx - sView[0]) / sK, Y = (sy - sView[1]) / sK
      if (Math.abs(X) > size_w2 + 20 || Math.abs(Y) > size_h2 + 20 || !free(X, Y, 24, 24)) continue
      taken.push([X - 12, Y - 12, X + 12, Y + 12])
      marks.push({ x: sx, y: sy, icon: LANDMARK_ICON[m.kind] ?? 'wf-i-park', kind: m.kind })
      tryAdd(sx, sy + 22 * sK, m.name, 'm-label lm', 10.5)
    }
    // blocks without this floor: their name and the floors they have, so it's clear why there's no floor plan there
    for (const s of shorter) { const [sx, sy] = proj([s.centre[0], 0, s.centre[1]]); tryAdd(sx, sy, `${s.name} · ${s.note}`, 'm-label other', 12) }
    if (sPxPerM >= ROOM_LABELS_FROM) {
      // Only the points that can carry a label, prepared once: the entrance test used to run down the whole
      // entrance list for every node on the floor.
      const isEntrance = new Set(entrances.map(n => n.id))
      const named: { n: typeof floorNodes[number]; sx: number; sy: number; d: number }[] = []
      for (const n of floorNodes) {
        if (isEntrance.has(n.id) || !nameOf(n.id)) continue
        const [sx, sy] = proj([n.pos[0], 0.1, n.pos[1]])
        named.push({ n, sx, sy, d: (sx - sView[0]) ** 2 + (sy - sView[1]) ** 2 })
      }
      // nearest to the middle of the view first, so the labels you're looking at win
      named.sort((a, b) => a.d - b.d)
      for (const { n, sx, sy } of named.slice(0, 400)) tryAdd(sx, sy + (iconAt.has(n.id) ? 19 : 12) * sK, short(nameOf(n.id)!), n.kind === 'room' ? 'm-label' : 'm-label vert', 10.5)
    } else if (massMode) {
      // 3D campus: block names on the roofs (raised link bridges stay unlabelled)
      for (const m of mass!) if (!(m.levels.length === 1 && m.levels[0].elev > 0)) { const [sx, sy] = proj([m.centre[0], m.top + 1, m.centre[1]]); tryAdd(sx, sy, m.name, 'm-block', 15) }
    } else {
      // far away: one label per block, at the middle of its rooms
      const groups = new Map<string, [number, number, number]>()
      for (const n of floorNodes) { const bl = blocks.get(n.id); if (!bl) continue; const g = groups.get(bl) ?? [0, 0, 0]; g[0] += n.pos[0]; g[1] += n.pos[1]; g[2]++; groups.set(bl, g) }
      for (const [bl, [x, z, c]] of groups) { const [sx, sy] = proj([x / c, WALL_H, z / c]); tryAdd(sx, sy, bl, 'm-block', 15) }
    }
    return { labels, marks }
  }, [settled, yaw, centre, baseVh, size.w, size.h, floor, floorNodes, entrances, names, node, rooms, highlight, massMode, mass, site, shorter, blocks, pinNode, hereNode, lift]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- gestures ----
  const svgRef = useRef<SVGSVGElement>(null)
  const backRef = useRef<HTMLDivElement>(null), backScene = useRef<HTMLCanvasElement>(null)
  const backW = contentBox.x1 - contentBox.x0, backH = contentBox.y1 - contentBox.y0, backK = Math.max(backW, backH) / BACK_SIZE // backK: metres per px
  const sceneShown = massMode && campus3d === 'ready'
  const sinp = Math.sin(pitch)
  const live = useRef({ sinp, right, fwdH, zoomFit, clampView, baseVh, w: size.w, h: size.h, view, k, projAt, centre, contentBox, backK, sceneShown, massAt })
  // Updated once the drawing is on screen, not while rendering: React can render a new level a moment before it shows
  // it, and a flight frame in between scaled the old picture by the new level's numbers (one frame far too big).
  useLayoutEffect(() => {
    live.current = { sinp, right, fwdH, zoomFit, clampView, baseVh, w: size.w, h: size.h, view, k, projAt, centre, contentBox, backK, sceneShown, massAt }
  })
  // The map and the rendered campus are drawn only a little past the edges of the view. Behind them lies one small
  // picture of the whole site, which fills whatever a gesture brings on screen before the next redraw. The camera has no
  // perspective, so that picture fits every position and zoom and only has to be moved to liveCam. It has two versions:
  // the flat ground, and the rendered campus (painted by Campus3D, `hidden` while it does not match the rotation).
  const placeBack = () => {
    const back = backRef.current, svg = svgRef.current
    if (!back) return
    const L = live.current, c = liveCam.current, kl = (L.baseVh * c.zoom) / L.h, v = L.projAt(c.t, L.centre)
    back.style.transform = `translate(${(L.contentBox.x0 - v[0]) / kl + L.w / 2}px, ${(L.contentBox.y0 - v[1]) / kl + L.h / 2}px) scale(${L.backK / kl})`
    const scene = !!backScene.current && !backScene.current.hidden && (L.sceneShown || c.zoom >= L.massAt)
    back.classList.toggle('scene', scene)
    svg?.classList.toggle('away', scene && !L.sceneShown) // zoomed out from a floor plan to the campus: the plan makes way for the picture
  }
  // move the picture last drawn (at cam) onto liveCam
  const applyGlide = () => {
    const L = live.current, c = liveCam.current, kl = (L.baseVh * c.zoom) / L.h, v = L.projAt(c.t, L.centre)
    const tf = `translate(${(L.view[0] - v[0]) / kl}px, ${(L.view[1] - v[1]) / kl}px) scale(${L.k / kl})`
    const svg = svgRef.current, c3 = ref.current?.querySelector<HTMLElement>('.campus3d')
    if (svg) { svg.style.transform = tf; svg.classList.add('gliding') } // drawn past its edges while moved (index.css)
    if (c3) c3.style.transform = tf
    placeBack()
  }
  // ---- camera flights: building, level and room changes, the zoom buttons and reset ease there (zooming out and back
  // in on the way when they travel far) instead of jumping. Like a gesture, a flight only moves the picture already
  // drawn (applyGlide), so it costs nothing per frame; the map is redrawn once, where it lands. Turning the map, or a
  // phone set to reduce motion, still goes straight there.
  const reduceMotion = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  // eslint-disable-next-line react-hooks/refs -- latest-value ref, read only from event handlers and effects
  flyRef.current = (f: Cam | ((c: Cam) => Cam), minBump = 0, together = false) => {
    // from what is on screen: the picture as drawn, or where a gesture / flight has moved it
    const from = liveCam.current, to = typeof f === 'function' ? f(flight.current.to ?? from) : f
    const L = live.current, dist = Math.hypot(to.t[0] - from.t[0], to.t[2] - from.t[2]), span = L.baseVh * Math.max(from.zoom, to.zoom)
    const zr = Math.abs(Math.log(to.zoom / from.zoom))
    if (to.yaw !== from.yaw || reduceMotion || (dist < span * 0.005 && zr < 0.01 && !minBump)) { setCam(to); return }
    stopFlight()
    const g = glide.current
    if (g.timer) { clearTimeout(g.timer); g.timer = 0 }
    const bump = Math.max(minBump, Math.min(0.45, (dist / span) * 0.6)) // how far it pulls out on the way
    const D = Math.min(1000, 450 + 350 * Math.min(1, dist / span + zr / 2)) // ms
    const t0 = performance.now(), lz0 = Math.log(from.zoom), lz1 = Math.log(to.zoom), zoomIn = lz1 < lz0
    const ease = (x: number) => x * x * x * (x * (6 * x - 15) + 10) // smootherstep: starts and stops gently
    flight.current.to = to
    g.dirty = true; g.zoomed = true
    // Names and icons fade out for the flight and back in where it lands: they are part of the picture being moved,
    // so they grew and shrank with it and then jumped to their new places - most of what looked wonky.
    svgRef.current?.classList.add('flying')
    const step = (now: number) => {
      // (a frame's timestamp is when the frame began, which can be just before the flight started: never below 0, or
      // the first frame eased backwards - a jump the wrong way)
      const e = Math.max(0, Math.min(1, (now - t0) / D)), k = ease(e)
      // Going in, it travels first and closes in after; going out, it pulls back first and travels after. Doing both
      // at once made a far building slide across the screen faster than you could follow (half the view per frame).
      // (a zoom about a point - the buttons, double-click - moves and scales together, so that point stays put)
      // (the two overlap most of the way, so it reads as one move rather than a slide and then a zoom)
      const kp = together ? k : ease(zoomIn ? Math.min(1, e / 0.85) : Math.max(0, (e - 0.15) / 0.85)), kz = together ? k : ease(zoomIn ? Math.max(0, (e - 0.15) / 0.85) : Math.min(1, e / 0.85))
      const zoom = Math.exp(lz0 + (lz1 - lz0) * kz) * (1 + bump * Math.sin(Math.PI * k))
      liveCam.current = { yaw: to.yaw, zoom, t: [from.t[0] + (to.t[0] - from.t[0]) * kp, 0, from.t[2] + (to.t[2] - from.t[2]) * kp] }
      applyGlide()
      if (e < 1) { flight.current.raf = requestAnimationFrame(step); return }
      flight.current.raf = 0; flight.current.to = null
      g.dirty = false; g.since = 0; g.zoomed = false
      liveCam.current = to
      setCamState(to)
      // back in once the map has been redrawn and the names placed (they are chosen a moment after the camera settles)
      window.setTimeout(() => { if (!flight.current.to) svgRef.current?.classList.remove('flying') }, 90)
    }
    flight.current.raf = requestAnimationFrame(step)
  }
  useEffect(() => () => stopFlight(), [])
  // the zoom buttons and double-click: a short flight, about the middle of the view (or the point clicked)
  const zoomBy = (factor: number, px = 0, py = 0) => flyTo(c => {
    const { sinp, right, fwdH, clampView, zoomFit, baseVh, h } = live.current
    const k = (baseVh * c.zoom) / h, z = Math.min(zoomFit, Math.max(0.02, c.zoom * factor)), r = z / c.zoom
    const t: V3 = [c.t[0] + right[0] * px * k * (1 - r) + (fwdH[0] * py * k * (r - 1)) / sinp, 0, c.t[2] + right[2] * px * k * (1 - r) + (fwdH[2] * py * k * (r - 1)) / sinp]
    return { ...c, zoom: z, t: clampView(t, z) }
  }, 0, true)
  // after each redraw: the picture now matches the camera, so the glide transform comes off (the 3D canvas redraws
  // on the next frame, so its transform comes off then). A gesture still going on keeps gliding from the new picture.
  // (also when the drawing's own scale or centre changes under a flight - a new level has a new base scale - or that
  // frame showed the new floor with the old transform)
  useLayoutEffect(() => {
    if (glide.current.dirty) { applyGlide(); return }
    liveCam.current = cam
    const svg = svgRef.current
    if (svg) { svg.style.transform = ''; svg.classList.remove('gliding') }
    placeBack()
  }, [cam, baseVh, centre, size.w, size.h, contentBox, sceneShown]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (glide.current.dirty) return
    const id = requestAnimationFrame(() => { const c3 = ref.current?.querySelector<HTMLElement>('.campus3d'); if (c3 && !glide.current.dirty) c3.style.transform = '' })
    return () => cancelAnimationFrame(id)
  }, [cam])
  // Pointer and wheel events arrive faster than the screen redraws - on a 120 Hz phone, twice per frame - and each
  // one used to be its own camera update and its own render. They are now added up and applied once per frame.
  const queue = useRef({ dx: 0, dy: 0, f: 1, px: 0, py: 0, turn: 0, raf: 0 })
  useEffect(() => () => { if (queue.current.raf) cancelAnimationFrame(queue.current.raf) }, [])
  const flush = () => {
    const q = queue.current
    const dx = q.dx, dy = q.dy, f = q.f, px = q.px, py = q.py, turn = q.turn
    q.dx = 0; q.dy = 0; q.f = 1; q.turn = 0
    stopFlight() // a gesture takes over from a flight where it is
    const { sinp, right, fwdH, clampView, zoomFit, baseVh, h } = live.current
    const c = liveCam.current, k = (baseVh * c.zoom) / h
    const move = (t: V3, a: number, b: number): V3 => [t[0] + right[0] * a + fwdH[0] * b, 0, t[2] + right[2] * a + fwdH[2] * b]
    let t = c.t, zoom = c.zoom
    if (dx || dy) t = move(t, -dx * k, (dy * k) / sinp)
    if (f !== 1) {
      const z = Math.min(zoomFit, Math.max(0.02, zoom * f)), r = z / zoom
      t = move(t, px * k * (1 - r), (py * k * (r - 1)) / sinp)
      zoom = z
    }
    liveCam.current = { yaw: c.yaw, zoom, t: clampView(t, zoom) }
    // Turning cannot glide (the view itself changes), so it redraws - once per frame, with this frame's pan and zoom
    if (turn) { setCam(c2 => ({ ...c2, yaw: c2.yaw + turn })); return }
    const g = glide.current, now = performance.now()
    g.dirty = true
    if (!g.since) g.since = now
    if (f !== 1) g.zoomed = true
    applyGlide()
    if (g.timer) clearTimeout(g.timer)
    // A pan is redrawn every 0.6 s while it goes on, to fill in the ground it brings on screen. A zoom is not: the
    // whole picture is drawn, so scaling it shows everything already, and a redraw at a new scale makes the browser
    // paint the entire floor again - doing that mid-zoom was what still made zooming heavier than panning.
    const wait = g.zoomed ? 180 : Math.max(0, Math.min(140, 600 - (now - g.since)))
    g.timer = window.setTimeout(() => { g.timer = 0; g.dirty = false; g.since = 0; g.zoomed = false; setCamState(liveCam.current) }, wait)
  }
  useEffect(() => () => clearTimeout(glide.current.timer), [])
  const schedule = () => { if (!queue.current.raf) queue.current.raf = requestAnimationFrame(() => { queue.current.raf = 0; flush() }) }
  const panBy = (dx: number, dy: number) => { queue.current.dx += dx; queue.current.dy += dy; schedule() }
  const zoomAt = (factor: number, px = 0, py = 0) => { queue.current.f *= factor; queue.current.px = px; queue.current.py = py; schedule() }
  const turnBy = (deg: number) => { if (!turningRef.current) { turningRef.current = true; setTurning(true) } queue.current.turn += deg; schedule() }
  // Where the map box is on the page, read once and kept until the map is resized. Reading it on every wheel step or
  // pinch move made the browser restyle the whole drawing each time first (the glide had just changed its transform).
  const boxAt = useRef<DOMRect | null>(null)
  useEffect(() => { boxAt.current = null }, [size.w, size.h])
  const fromCentre = (x: number, y: number) => {
    const r = boxAt.current ??= (ref.current ?? svgRef.current!).getBoundingClientRect() // the box, not the svg: the svg is moved while gliding
    return [x - r.left - r.width / 2, y - r.top - r.height / 2] as Vec2
  }
  useEffect(() => {
    const el = svgRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const [px, py] = fromCentre(e.clientX, e.clientY)
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
      zoomAt(Math.exp(Math.max(-60, Math.min(60, dy)) * (e.ctrlKey ? 0.01 : 0.002)), px, py)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, []) // eslint-disable-line

  const ptrs = useRef(new Map<number, Vec2>())
  // acc: how far the two fingers have turned since the pinch began; rot: past TWIST_START, so the pinch also rotates
  const pinch = useRef<{ d: number; m: Vec2; a: number; acc: number; rot: boolean } | null>(null)
  const panMode = useRef(false)
  const tap = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const onDown = (e: React.PointerEvent) => {
    ptrs.current.set(e.pointerId, [e.clientX, e.clientY])
    tap.current = ptrs.current.size === 1 && e.button === 0 ? { x: e.clientX, y: e.clientY, moved: false } : null // right-click never picks a room
    panMode.current = !(e.button === 2 || (e.button === 0 && e.shiftKey && e.pointerType === 'mouse')) // right mouse rotates, left moves
    pinch.current = null
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
  }
  const onUp = (e: React.PointerEvent) => {
    // taps are read against what is on screen now
    const view = projAt(liveCam.current.t, centre), k = (baseVh * liveCam.current.zoom) / size.h
    ptrs.current.delete(e.pointerId); pinch.current = null
    if (ptrs.current.size === 0) { turningRef.current = false; setTurning(false) }
    const t = tap.current; tap.current = null
    if (!t || t.moved || e.type !== 'pointerup') return
    if (massMode && mass) { // tap a building: zoom in to its floor plan
      const [px, py] = fromCentre(e.clientX, e.clientY)
      let hit: MassBlock | null = null, hd = Infinity
      for (const m of mass) {
        if (m.levels.length === 1 && m.levels[0].elev > 0) continue
        const [sx, sy] = proj([m.centre[0], m.top / 2, m.centre[1]]), d = ((sx - view[0]) / k - px) ** 2 + ((sy - view[1]) / k - py) ** 2
        const reach = Math.max(m.box[1] - m.box[0], m.box[3] - m.box[2]) / 2 / k + 20
        if (d < reach * reach && d < hd) { hd = d; hit = m }
      }
      if (hit) {
        const span = Math.max(hit.box[1] - hit.box[0], hit.box[3] - hit.box[2]) * 1.25
        flyTo(c => ({ ...c, t: [hit!.centre[0], 0, hit!.centre[1]], zoom: Math.min(massAt * 0.8, zoomFit, Math.max(0.02, span / aspect / baseVh)) }))
        // the floor plan only shows the floor being looked at: tell the app which block, so it can switch to a floor
        // that block has (a 4-storey block looked at on Level 6 would otherwise show nothing at all)
        onBlock?.(hit.name)
      }
      return
    }
    if (!pickRef.current) return
    // nearest named point within ~22 px of the tap
    const [px, py] = fromCentre(e.clientX, e.clientY)
    let best = '', bd = 22 * 22
    for (const n of floorNodes) {
      if (!(names ? names.has(n.id) : n.kind !== 'turn')) continue
      const [sx, sy] = at(n.id, 0.1), dx = (sx - view[0]) / k - px, dy = (sy - view[1]) / k - py, d = dx * dx + dy * dy
      if (d < bd) { bd = d; best = n.id }
    }
    if (best) pickRef.current(best)
  }
  const onMove = (e: React.PointerEvent) => {
    const prev = ptrs.current.get(e.pointerId)
    if (!prev) return
    ptrs.current.set(e.pointerId, [e.clientX, e.clientY])
    if (ptrs.current.size >= 2) {
      tap.current = null
      const [a, b] = [...ptrs.current.values()]
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]), m: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], ang = Math.atan2(b[1] - a[1], b[0] - a[0])
      const p = pinch.current
      let acc = p?.acc ?? 0, rot = p?.rot ?? false
      if (p && d > 10) {
        panBy(m[0] - p.m[0], m[1] - p.m[1])
        const [px, py] = fromCentre(m[0], m[1])
        zoomAt(p.d / d, px, py)
        // Twist two fingers to rotate (the map turns with your fingers). Fingers always drift a fraction of a degree
        // in a pinch, and a turn redraws the whole map and campus (it cannot glide like a zoom or a pan), so a pinch
        // only starts turning once the fingers have clearly turned (TWIST_START); after that it follows them.
        let da = ang - p.a
        if (da > Math.PI) da -= 2 * Math.PI; else if (da < -Math.PI) da += 2 * Math.PI
        acc += da
        if (!rot && Math.abs(acc) > TWIST_START) rot = true
        if (rot && Math.abs(da) > 0.002) turnBy(-(da * 180) / Math.PI)
      }
      pinch.current = { d, m, a: ang, acc, rot }
      return
    }
    const dx = e.clientX - prev[0], dy = e.clientY - prev[1]
    if (tap.current && Math.hypot(e.clientX - tap.current.x, e.clientY - tap.current.y) > 6) tap.current.moved = true
    if (tap.current && !tap.current.moved) return
    if (panMode.current) panBy(dx, dy)
    else turnBy(dx * 0.4) // drag right = turn the building right
  }

  return (
    <div className={`mapview${topDown ? ' flat' : ''}${site ? ' has-site' : ''}${sceneShown ? ' on-scene' : ''}`} ref={ref}>
      {site && <div className="map-back" ref={backRef} style={{ width: backW / backK, height: backH / backK }} aria-hidden>
        {backOn && ground && <svg viewBox={`${contentBox.x0} ${contentBox.y0} ${backW} ${backH}`}>{ground}{slab.map((s, i) => <polygon key={i} className="m-slab" points={s.top.map(pt).join(' ')} />)}</svg>}
        <canvas ref={backScene} hidden />
      </div>}
      {mass && campus3d !== 'failed' && <Suspense fallback={null}>
        <Campus3D building={building} mass={mass} floor={floor} visible={massMode} width={size.w + 2 * C3D_PAD} height={size.h + 2 * C3D_PAD}
          view={{ centre, right, up, fwd, at: view, vw: vw + 2 * C3D_PAD * k, vh: vh + 2 * C3D_PAD * k }} backdrop={backScene} area={contentBox}
          onReady={() => setCampus3d('ready')} onFail={() => setCampus3d('failed')} />
      </Suspense>}
      <svg ref={svgRef} className={[onPick ? 'pickable' : '', rooms ? 'has-rooms' : '', pxPerM < 2 ? 'far' : '', massMode ? 'mass' : '', sceneShown ? 'over-scene' : ''].filter(Boolean).join(' ') || undefined} viewBox={`${view[0] - vw / 2} ${view[1] - vh / 2} ${vw} ${vh}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onContextMenu={e => e.preventDefault()} onDoubleClick={e => { const [px, py] = fromCentre(e.clientX, e.clientY); zoomBy(0.6, px, py) }} role="img" aria-label={`${lvl.name} map`}>
        <defs>
          <FacadePatterns />
          <symbol id="wf-i-toilet" viewBox="0 0 24 24"><g fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="8" cy="5" r="1.6" /><circle cx="16" cy="5" r="1.6" /><path d="M8 9v11M16 9l-3 7h6zM16 16v4" /></g></symbol>
          <symbol id="wf-i-lift" viewBox="0 0 24 24"><g fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="9" width="16" height="12.5" rx="1.5" /><path d="M12 9v12.5" /><path d="M9 1.8 6.6 5h4.8zM15 5.4l2.4-3.2h-4.8z" fill="#fff" strokeWidth="1.2" /></g></symbol>
          <symbol id="wf-i-stair" viewBox="0 0 24 24"><g fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19h5v-5h5V9h6" /></g></symbol>
          <symbol id="wf-i-food" viewBox="0 0 24 24"><g fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 21V3c-2.5 1.5-3.5 4-3.5 7.5H17" /></g></symbol>
          <symbol id="wf-i-mrt" viewBox="0 0 24 24"><g fill="none" stroke="#fff" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><rect x="6" y="3" width="12" height="14" rx="3" /><path d="M6 10.5h12M9.5 14h.01M14.5 14h.01M9 21l1.5-4M15 21l-1.5-4" /></g></symbol>
          <symbol id="wf-i-bus" viewBox="0 0 24 24"><g fill="none" stroke="#fff" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="4" width="16" height="13" rx="2.5" /><path d="M4 11h16M8 14.2h.01M16 14.2h.01M8 17v2.5M16 17v2.5" /></g></symbol>
          <symbol id="wf-i-shop" viewBox="0 0 24 24"><g fill="none" stroke="#fff" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="M6 8h12l-1 12H7zM9 8V6a3 3 0 0 1 6 0v2" /></g></symbol>
          <symbol id="wf-i-park" viewBox="0 0 24 24"><g fill="none" stroke="#fff" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="M12 21v-6.5M12 14.5c-3.6 0-5.5-2.4-5.5-5.4S8.6 3 12 3s5.5 3.1 5.5 6.1-1.9 5.4-5.5 5.4z" /></g></symbol>
        </defs>
        {!(massMode && campus3d === 'ready') && ground}
        {shorter.map(s => <path key={`sb-${s.name}`} className="m-other-block" d={s.d} fillRule="evenodd" strokeWidth={1.2 * k} />)}
        <g className="m-plan">{under}</g>
        {!massMode && roomShapes}
        {furnShapes}
        {!massMode && sills}
        {!(massMode && campus3d === 'ready') && massShapes}
        {pinRoom >= 0 ? <polygon className="m-room r-dest" points={lvl.floors[pinRoom].map(p => pt([p[0], 0.02, p[1]])).join(' ')} strokeWidth={2 * k} />
          : pinNode && node.get(pinNode.node)!.kind === 'room' && zone(pinNode.node, 2.6, 'm-zone dest')}
        {vts.map(v => { const ri = rooms ? rooms.which(node.get(v.node)!.pos[0], node.get(v.node)!.pos[1]) : -1
          return ri >= 0 ? <polygon key={`vr-${v.node}`} className={`m-vt-room ${v.kind}${v.active ? ' on' : ''}`} points={lvl.floors[ri].map(p => pt([p[0], 0.03, p[1]])).join(' ')} strokeWidth={2.5 * k} />
            : <g key={`vr-${v.node}`}>{zone(v.node, 2.4, `m-vt-room ${v.kind}${v.active ? ' on' : ''}`)}</g> })}
        <g className="m-plan">{wallShapes}{glass}</g>
        {done.map((ids, i) => onFloor(ids).map((r, j) => <polyline key={`d-${i}-${j}`} className="m-done" points={r} strokeWidth={6 * k} />))}
        {lines.map((ids, i) => onFloor(ids).map((r, j) => <g key={`r-${i}-${j}`}>
          <polyline className="m-route-casing" points={r} strokeWidth={9 * k} />
          <polyline className="m-route" points={r} strokeWidth={6 * k} />
        </g>))}
        {rooms && showIcons && rooms.icons.map(({ id, icon }) => { const [x, y] = at(id, 0.1), r = 9 * k; return <g key={`ic-${id}`} className={`m-icon ${icon}`}><circle cx={x} cy={y} r={r} strokeWidth={1.5 * k} /><use href={`#${icon}`} x={x - r * 0.62} y={y - r * 0.62} width={r * 1.24} height={r * 1.24} /></g> })}
        {highlight && highlight.nodes.filter(id => node.get(id)?.level === floor).map(id => { const [x, y] = at(id, 0.12 + lift(id)), r = 13 * k, icon = highlight.kind === 'toilet' ? 'wf-i-toilet' : highlight.kind === 'lift' ? 'wf-i-lift' : 'wf-i-stair'
          return <g key={`hi-${id}`} className={`m-hi ${highlight.kind}`}><circle className="m-hi-halo" cx={x} cy={y} r={r * 1.9} /><circle className="m-hi-dot" cx={x} cy={y} r={r} strokeWidth={2 * k} /><use href={`#${icon}`} x={x - r * 0.62} y={y - r * 0.62} width={r * 1.24} height={r * 1.24} /></g> })}
        {showIcons && entrances.map(n => { const [x, y] = at(n.id, 0.15); return <rect key={`e-${n.id}`} x={x - 6 * k} y={y - 6 * k} width={12 * k} height={12 * k} rx={3 * k} className="m-entrance" strokeWidth={2 * k} transform={`rotate(45 ${x} ${y})`} /> })}
        {marks.map((m, i) => { const r = 10 * k; return <g key={`lm-${i}`} className={`m-lm ${m.kind}`}><circle cx={m.x} cy={m.y} r={r} strokeWidth={1.6 * k} /><use href={`#${m.icon}`} x={m.x - r * 0.62} y={m.y - r * 0.62} width={r * 1.24} height={r * 1.24} /></g> })}
        {labels.map((l, i) => <text key={`l-${i}`} x={l.x} y={l.y} fontSize={l.size * k} className={l.cls}>{l.text}</text>)}
        {vts.map(v => vtMarker(v))}
        {hereNode && (() => { const [x, y] = hereAt(hereNode); return <g><circle cx={x} cy={y} r={15 * k} className="m-here-halo" /><circle cx={x} cy={y} r={8 * k} className="m-here" strokeWidth={2.5 * k} /></g> })()}
        {pinNode && !vts.some(v => v.node === pinNode.node) && (() => {
          const [x, y] = at(pinNode.node, 0.15 + lift(pinNode.node)), label = short(pinNode.label), w = (label.length * 6.6 + 24) * k
          const left = x - view[0] + 16 * k + w > vw / 2 - 64 * k // flip the callout so it stays clear of the edge and the zoom buttons
          const rx = left ? x - 16 * k - w : x + 16 * k
          return <g>
            <rect x={rx} y={y - 15 * k} width={w} height={30 * k} rx={8 * k} className="m-callout" />
            <text x={rx + 12 * k} y={y + 4 * k} fontSize={12 * k} className="m-callout-t">{label}</text>
            <circle cx={x} cy={y} r={12 * k} className="m-pin" />
            <circle cx={x} cy={y - 1 * k} r={3.5 * k} className="m-pin-dot" />
          </g>
        })()}
      </svg>
      <button className="compass" onClick={() => setCam(c => ({ ...c, yaw: 0 }))} aria-label="North up" title="North up">
        <svg viewBox="0 0 32 32" style={{ transform: `rotate(${-yaw}deg)` }}><text x="16" y="9" className="t">N</text><path d="M16 10.5 20 18h-8z" className="n" /><path d="M16 26 12 18h8z" className="s" /></svg>
      </button>
      {onTopDown && (
        <div className="view-toggle" role="group" aria-label="Map view">
          <button className={!topDown ? 'on' : ''} aria-pressed={!topDown} onClick={() => onTopDown(false)}>3D</button>
          <button className={topDown ? 'on' : ''} aria-pressed={topDown} onClick={() => onTopDown(true)}>2D</button>
        </div>
      )}
      <div className="map-ctrl">
        <button aria-label="Zoom in" onClick={() => zoomBy(1 / 1.5)}>+</button>
        <button aria-label="Zoom out" onClick={() => zoomBy(1.5)}>−</button>
        <button aria-label="Reset view" onClick={() => reset()} title="Reset view">⟲</button>
      </div>
    </div>
  )
}

// Don't redraw the map while typing elsewhere on the page: only when what it shows changes.
const same = (a: MapProps, b: MapProps) =>
  a.pad?.l === b.pad?.l && a.pad?.t === b.pad?.t && a.pad?.b === b.pad?.b &&
  a.building === b.building && a.floor === b.floor && !!a.topDown === !!b.topDown && !!a.onTopDown === !!b.onTopDown &&
  a.highlight?.kind === b.highlight?.kind && (a.highlight?.nodes ?? []).join('|') === (b.highlight?.nodes ?? []).join('|') &&
  a.here === b.here && a.pin?.node === b.pin?.node && a.pin?.label === b.pin?.label && a.names === b.names && !!a.onPick === !!b.onPick &&
  (a.focus ?? []).join('|') === (b.focus ?? []).join('|') &&
  (a.lines ?? []).map(l => l.join(',')).join('|') === (b.lines ?? []).map(l => l.join(',')).join('|') &&
  (a.done ?? []).map(l => l.join(',')).join('|') === (b.done ?? []).map(l => l.join(',')).join('|') &&
  JSON.stringify(a.vertical ?? []) === JSON.stringify(b.vertical ?? [])

export default memo(MapView, same)