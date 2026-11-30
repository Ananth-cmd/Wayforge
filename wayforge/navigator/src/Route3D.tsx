/*!
 * \file Route3D.tsx
 * \brief Real 3D view of a route (three.js / WebGL), loaded only when a route is shown
 *
 * Whole route: the floors the route uses, with the building opened up above
 * each of them so you can see in, the route as a glowing line and lift / stair
 * shafts joining the floors; drag to orbit, "Walk me through" flies along the
 * whole route. One stage (navigation mode): that floor solid with the floors
 * above and below see-through; the camera walks the stage at eye level or
 * follows from just behind. Overview (either mode): the whole building is
 * drawn as a see-through shell (faint floor slabs, outside walls in the finish
 * of their block, up to the next floor) so it still reads as one building, and
 * only the floors the route uses, in the blocks it passes through, are solid
 * with their insides showing (a level spans the whole campus).
 * Built from the same building data as the 2D map (rooms coloured by
 * type, walls, doors as gaps). Falls back to the 2D map if WebGL fails.
 * Floors and walls are textured (tiles, panels), exterior walls take the
 * finish of their block, windows are glass panes and each doorway has a
 * frame, a head and an open leaf. The surroundings (ground, water, roads,
 * neighbouring buildings, trees and landmark names) are placed under the
 * lowest level shown. Room and landmark names that overlap on screen are
 * hidden.
 *
 * Links: used by App.tsx (lazy loaded); stages from legs.ts; route line shape
 * from routeline.ts; trees from surroundings.ts; exterior wall colours from
 * facades.ts.
 *
 * \author Kannan Shrinivasan (k.shrinivasan@digipen.edu.sg)
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 *
 * Contribution: Kannan Shrinivasan, Ananthan Elangovan
 *   Kannan Shrinivasan
 *   - Floor, wall and shaft geometry from the building data
 *   - Route line, orbit camera and the walk-through / follow cameras
 *   - Stage view with see-through floors above and below
 *   - Overview: whole building as a see-through shell, route floors solid and opened up
 *   Ananthan Elangovan
 *   - Floor and wall textures, outside wall and link bridge colours
 *   - Exterior walls in the finish of their block
 *   - Window glass, door frames, heads and leaves
 *   - Surroundings under the floors (ground, water, roads, buildings, trees, landmarks)
 *   - Screen-space declutter of room and landmark names
 *   - Build cost of the route view: walking-view floors built on first use, plain slabs for the see-through
 *     building, grid lookup for distance to the route
 *
 * AI declaration: Claude was used as a support tool for writing and debugging code and for the comments.
 *
 * \date 2026-11-07
 * \copyright 2026 DigiPen Institute of Technology Singapore. All rights reserved.
 */

import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { Building, Vec2 } from './types'
import type { Leg } from './legs'
import { drawnRoute } from './routeline'
import { treesOf } from './surroundings'
import { wallFacades } from './facades'
import { blockOf } from './massing'
import { furnish } from './interiors'
import type { FurnKind, Furniture } from './interiors'

type Props = {
  building: Building
  legs: Leg[]
  stage?: number // navigation mode: show this stage; undefined = whole route
  start?: { node: string; title: string }
  dest?: { node: string; title: string }
  names: Map<string, string> // node id -> what to call it
  captions: string[] // one line per leg (shown while flying the whole route)
  onFail: () => void // no WebGL: the caller shows the 2D map instead
}

const WALL_H = 2.7
const EYE = 1.6
const OPEN = 7 // the building is opened this much above each floor the route uses (metres), so you can see into it
const SHELL_FLOOR = 0.18 // overview: opacity of the see-through floor slabs below the highest route floor
const SHELL_FLOOR_ABOVE = 0.025 // ... and above it (kept faint: you look down through all of them)
const SHELL_WALL = 0.3 // overview: opacity of the see-through outside walls below the highest route floor
const SHELL_WALL_ABOVE = 0.13 // ... and above it
const DOOR_H = 2.1 // door height, metres; the wall continues above it
const LANDMARK_REACH = 120 // landmark names are shown up to this far from the route, metres
const LANDMARK_GAP = 40 // minimum distance between two landmarks that both get a name, metres
const LANDMARK_MAX = 6 // most landmark names shown at once
const LANDMARK_CHARS = 24 // longest landmark name shown; longer names end in an ellipsis
const AREA: Record<string, number> = { water: 0xa8d2e8, grass: 0xd2e5bf, park: 0xc4ddaf, trees: 0xb7d5a3, plaza: 0xefe8d9 } // ground colour per area kind, as on the map
const ROOM: Record<string, number> = { room: 0xfbf7ef, corr: 0xe9ece9, lobby: 0xf1ece0, toilet: 0xcfeae5, lift: 0xd2e1f3, stair: 0xf5e0c2, food: 0xf6e8c4, lib: 0xe1ead2, lab: 0xdde7f0, office: 0xe8e4f2, store: 0xe4e7e5 }
const roomType = (category: string, name: string) => {
  const n = name.toLowerCase(), c = category.toLowerCase()
  if (/\b(wc|toilet|restroom|washroom)/.test(n) || c === 'toilet') return 'toilet'
  if (/canteen|caf[eé]|food|dining|kiosk/.test(n) || c === 'food') return 'food'
  if (/library|bookshop/.test(n)) return 'lib'
  // a lift lobby is a lobby (checked before the lifts: its name says 'Lift' too)
  if (c === 'lobby' || /lobby|foyer|atrium/.test(n)) return 'lobby'
  if (c === 'lift' || /\blift\b/.test(n)) return 'lift'
  if (c === 'stair' || c === 'stairs' || /\bstair/.test(n)) return 'stair'
  if (c === 'corridor' || /corridor|link bridge|walkway/.test(n)) return 'corr'
  if (c === 'lobby' || /lobby|foyer|entrance|atrium/.test(n)) return 'lobby'
  if (c === 'lab' || /\blab\b|laborator/.test(n)) return 'lab'
  if (c === 'office' || /office|services/.test(n)) return 'office'
  if (c === 'storage' || /store|storage/.test(n)) return 'store'
  return 'room'
}
const inPoly = (x: number, z: number, poly: Vec2[]) => {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j]
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}
const polyArea = (p: Vec2[]) => { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1] } return Math.abs(a) / 2 }
// The room a point (a place) is in: the SMALLEST outline that contains it. A corridor's outline can surround the
// rooms off it, so taking the first outline found gave a stair's place to the corridor round it.
function roomFinder(polys: Vec2[][]) {
  const box = polys.map(f => { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (const [x, z] of f) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z) } return [x0, x1, z0, z1] })
  const area = polys.map(polyArea)
  const at = (x: number, z: number) => {
    let best = -1
    for (let i = 0; i < polys.length; i++) { const q = box[i]; if (x >= q[0] && x <= q[1] && z >= q[2] && z <= q[3] && (best < 0 || area[i] < area[best]) && inPoly(x, z, polys[i])) best = i }
    return best
  }
  return { at, area }
}
// A stair or lift is never bigger than this (m2): a stair / lift place whose point lands in a bigger outline (a
// corridor round it, when its own room was not drawn) does not make that corridor a stair or a lift shaft.
const VERT_MAX = 90
const LIFT_MIN = 4 // m2: a lift room smaller than this is a sliver the engine traced, not the shaft
const LIFT_MAX = 20 // m2: and one bigger than this is not a shaft either (a lobby the lift's point landed in)
const LIFT_SIZE = 2.2 // m: the shaft drawn for such a lift
const centroid = (f: Vec2[]): Vec2 => { let x = 0, z = 0; for (const q of f) { x += q[0]; z += q[1] } return [x / f.length, z / f.length] }

// Floor tile and wall panel textures, drawn once on a 128 px canvas and repeated. Both are near white, so the vertex
// colour of each room and wall stays visible through them.
let texCache: { floor: THREE.Texture; wall: THREE.Texture } | null = null
function textures() {
  if (texCache) return texCache
  const make = (draw: (g: CanvasRenderingContext2D, n: number) => void) => {
    const c = document.createElement('canvas'), n = 128
    c.width = c.height = n
    const g = c.getContext('2d')!
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, n, n)
    let seed = 7
    for (let i = 0; i < 90; i++) { // 90 faint specks from a fixed-seed generator: the texture is identical on every load
      seed = (seed * 1103515245 + 12345) % 2147483648
      const x = seed % n, y = Math.floor(seed / n) % n
      g.fillStyle = `rgba(60, 60, 50, ${0.02 + (seed % 5) * 0.006})`; g.fillRect(x, y, 5, 5)
    }
    draw(g, n)
    const t = new THREE.CanvasTexture(c)
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4
    return t
  }
  texCache = {
    // one tile with a joint line on its border
    floor: make((g, n) => { g.strokeStyle = 'rgba(70, 80, 75, 0.2)'; g.lineWidth = 2; g.strokeRect(1, 1, n - 2, n - 2) }),
    // four vertical panels separated by joint lines, with a skirting line at the bottom
    wall: make((g, n) => { g.fillStyle = 'rgba(40, 30, 20, 0.13)'; for (let x = 0; x < n; x += n / 4) g.fillRect(x, 0, 2, n); g.fillStyle = 'rgba(40, 30, 20, 0.1)'; g.fillRect(0, n - 5, n, 5) }),
  }
  return texCache
}

// Builder for one mesh of upright boxes (walls, glass panes, door parts): position, normal, colour and uv per vertex.
function boxes() {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], uv: number[] = []
  const quad = (v: number[][], n: number[], k: THREE.Color, u: number[][]) => {
    for (const i of [0, 1, 2, 0, 2, 3]) { pos.push(v[i][0], v[i][1], v[i][2]); nor.push(n[0], n[1], n[2]); col.push(k.r, k.g, k.b); uv.push(u[i][0], u[i][1]) }
  }
  // Adds a box along a-b (scene x / z, metres) with half thickness t, from height y0 to y1. side and top are the
  // vertex colours of the vertical faces and of the top face.
  const add = (ax: number, az: number, bx: number, bz: number, t: number, y0: number, y1: number, side: THREE.Color, top: THREE.Color) => {
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz)
    if (len < 0.02 || y1 <= y0) return
    const nx = (-dz / len) * t, nz = (dx / len) * t
    const q = [[ax + nx, az + nz], [bx + nx, bz + nz], [bx - nx, bz - nz], [ax - nx, az - nz]]
    const v = (i: number, y: number) => [q[i][0], y, q[i][1]]
    const U = len / 2.4, T = (2 * t) / 2.4, V0 = y0 / WALL_H, V1 = y1 / WALL_H // uv: the wall texture spans 2.4 m horizontally and WALL_H vertically
    const long = [[0, V0], [U, V0], [U, V1], [0, V1]], end = [[0, V0], [T, V0], [T, V1], [0, V1]], flat = [[0.5, 0.5], [0.5, 0.5], [0.5, 0.5], [0.5, 0.5]]
    quad([v(0, y0), v(1, y0), v(1, y1), v(0, y1)], [nx / t, 0, nz / t], side, long)
    quad([v(2, y0), v(3, y0), v(3, y1), v(2, y1)], [-nx / t, 0, -nz / t], side, long)
    quad([v(1, y0), v(2, y0), v(2, y1), v(1, y1)], [dx / len, 0, dz / len], side, end)
    quad([v(3, y0), v(0, y0), v(0, y1), v(3, y1)], [-dx / len, 0, -dz / len], side, end)
    quad([v(0, y1), v(1, y1), v(2, y1), v(3, y1)], [0, 1, 0], top, flat)
  }
  const geometry = () => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    return g
  }
  return { add, geometry }
}

// Which part of a floor to build: true for a point (level x / z, metres) that belongs to it. Undefined = all of it.
type Keep = (x: number, z: number) => boolean
const mid = (a: Vec2, c: Vec2): [number, number] => [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2]
// True for a point within r of any of pts. The points are binned in a grid of r-sized cells, so each test looks at
// the 3 x 3 cells round the point instead of every point along the route (it is asked once per furniture piece,
// wall, window and door on a campus-wide level).
function nearPoints(pts: Vec2[], r: number): Keep {
  const cell = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768) // one number per cell
  const grid = new Map<number, Vec2[]>()
  for (const q of pts) {
    const k = cell(Math.floor(q[0] / r), Math.floor(q[1] / r))
    const list = grid.get(k)
    if (list) list.push(q); else grid.set(k, [q])
  }
  const r2 = r * r
  return (x, z) => {
    const cx = Math.floor(x / r), cz = Math.floor(z / r)
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const list = grid.get(cell(cx + i, cz + j))
      if (list) for (const q of list) if ((q[0] - x) ** 2 + (q[1] - z) ** 2 < r2) return true
    }
    return false
  }
}

// The block (E1, W3, BR1...) of a point on one floor: the block of the nearest place within BLOCK_REACH, from the
// place's code or id as in facades.ts. Undefined away from every place (outdoor paths, some large rooms).
const BLOCK_REACH = 12, BLOCK_CELL = 10
const finderCache = new WeakMap<Building, Map<number, (x: number, z: number) => string | undefined>>()
function blockFinder(b: Building, li: number) {
  let m = finderCache.get(b)
  if (!m) { m = new Map(); finderCache.set(b, m) }
  const hit = m.get(li)
  if (hit) return hit
  const pos = new Map(b.nodes.filter(n => n.level === li).map(n => [n.id, n.pos]))
  const grid = new Map<string, { x: number; z: number; bl: string }[]>()
  for (const p of b.pois) {
    const at = pos.get(p.node)
    const bl = at && (blockOf(p.code) ?? blockOf(p.id.replace(/^[^:]*:/, '')))
    if (!at || !bl) continue
    const k = `${Math.floor(at[0] / BLOCK_CELL)},${Math.floor(at[1] / BLOCK_CELL)}`
    const list = grid.get(k) ?? []
    list.push({ x: at[0], z: at[1], bl }); grid.set(k, list)
  }
  const r = Math.ceil(BLOCK_REACH / BLOCK_CELL)
  const find = (x: number, z: number) => {
    const cx = Math.floor(x / BLOCK_CELL), cz = Math.floor(z / BLOCK_CELL)
    let best: string | undefined, bd = BLOCK_REACH * BLOCK_REACH
    for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++)
      for (const p of grid.get(`${cx + i},${cz + j}`) ?? []) { const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; best = p.bl } }
    return best
  }
  m.set(li, find)
  return find
}

// The room floors of one floor, coloured by room type, cached per building and floor; with keep, only that part
// (not cached). Part of floorMesh, and used on its own for the faint slabs of the see-through building, which need
// no walls, glass or doors.
const slabCache = new WeakMap<Building, Map<number, THREE.BufferGeometry>>()
function floorSlab(b: Building, li: number, keep?: Keep): THREE.BufferGeometry {
  let m = slabCache.get(b)
  if (!m) { m = new Map(); slabCache.set(b, m) }
  const hit = keep ? undefined : m.get(li)
  if (hit) return hit
  const lvl = b.levels[li]
  // room colours from the places (each room has one), as in the 2D map
  // link bridges take the colour given in the surroundings
  const polys = lvl.floors
  const inPart = (f: Vec2[]) => { if (!keep) return true; let x = 0, z = 0; for (const q of f) { x += q[0]; z += q[1] } return keep(x / f.length, z / f.length) }
  const type: string[] = polys.map(() => (polys.length > 1 ? 'room' : 'corr'))
  const tint: (string | undefined)[] = polys.map(() => undefined)
  if (polys.length > 1) {
    const nodeAt = new Map(b.nodes.filter(n => n.level === li).map(n => [n.id, n.pos]))
    const rf = roomFinder(polys)
    const bridge = new Map((b.surroundings?.bridges ?? []).map(x => [x.room, x.colour]))
    for (const p of b.pois) {
      const pos = nodeAt.get(p.node)
      if (!pos) continue
      const i = rf.at(pos[0], pos[1])
      if (i < 0) continue
      const t = roomType(p.category ?? '', p.name ?? '')
      if (type[i] === 'room' && !((t === 'stair' || t === 'lift') && rf.area[i] > VERT_MAX)) type[i] = t
      tint[i] ??= bridge.get(p.id)
    }
  }
  const fp: number[] = [], fc: number[] = [], fu: number[] = [], col = new THREE.Color(), white = new THREE.Color(0xffffff)
  polys.forEach((f, i) => {
    if (!inPart(f)) return
    const contour = f.map(([x, z]) => new THREE.Vector2(x, -z))
    let tris: number[][]
    try { tris = THREE.ShapeUtils.triangulateShape(contour, []) } catch { return }
    if (tint[i]) col.set(tint[i]!).lerp(white, 0.55); else col.setHex(ROOM[type[i]] ?? 0xffffff)
    for (const t of tris) for (const k of t) { fp.push(contour[k].x, 0, contour[k].y); fc.push(col.r, col.g, col.b); fu.push(contour[k].x / 1.2, contour[k].y / 1.2) } // uv: one tile per 1.2 m
  })
  const floor = new THREE.BufferGeometry()
  floor.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3))
  floor.setAttribute('color', new THREE.Float32BufferAttribute(fc, 3))
  floor.setAttribute('uv', new THREE.Float32BufferAttribute(fu, 2))
  floor.computeVertexNormals()
  if (!keep) m.set(li, floor)
  return floor
}

// One floor as four geometries (coloured room floors, walls, window glass, doors), cached per building and floor.
// With keep, only that part of the floor (not cached: it depends on the route).
type FloorMesh = { floor: THREE.BufferGeometry; walls: THREE.BufferGeometry; glass: THREE.BufferGeometry; doors: THREE.BufferGeometry }
const floorCache = new WeakMap<Building, Map<number, FloorMesh>>()
function floorMesh(b: Building, li: number, keep?: Keep): FloorMesh {
  let m = floorCache.get(b)
  if (!m) { m = new Map(); floorCache.set(b, m) }
  const hit = keep ? undefined : m.get(li)
  if (hit) return hit
  const lvl = b.levels[li], floor = floorSlab(b, li, keep)
  // walls as boxes (sides light, tops darker so the plan reads from above)
  const W = boxes(), G = boxes(), D = boxes()
  const side = new THREE.Color(0xf4f1ea), top = new THREE.Color(0x8aa39a), sideOut = new THREE.Color(0xc48f70), topOut = new THREE.Color(0x8d5e46)
  // exterior walls take the finish of their block (facades.ts); colours are shared between walls of the same finish
  const finish = wallFacades(b, li), tone = new Map<string, THREE.Color>()
  const colour = (hex: string | undefined, fallback: THREE.Color) => { if (!hex) return fallback; let c = tone.get(hex); if (!c) { c = new THREE.Color(hex); tone.set(hex, c) } return c }
  // The cap of an exterior wall reads as a hard outline around the whole building. At full facade saturation that
  // outline competes with the route for attention, so it is mixed most of the way back to the interior cap colour.
  const capTone = new Map<string, THREE.Color>()
  const cap = (hex: string | undefined) => {
    if (!hex) return topOut.clone().lerp(top, 0.5)
    let c = capTone.get(hex)
    if (!c) { c = new THREE.Color(hex).lerp(top, 0.62); capTone.set(hex, c) }
    return c
  }
  for (const [i, w] of lvl.walls.entries()) {
    if (keep && !keep(...mid(w.a, w.b))) continue
    const f = w.exterior ? finish[i] : undefined
    W.add(w.a[0], -w.a[1], w.b[0], -w.b[1], Math.max(0.12, w.thickness) / 2, 0, WALL_H, w.exterior ? colour(f?.[0], sideOut) : side, w.exterior ? cap(f?.[1]) : top)
  }
  // Windows: a glass pane from sill to head, 0.03 m proud of both wall faces.
  const pane = new THREE.Color(0xffffff)
  for (const wn of lvl.windows ?? []) if (!keep || keep(...mid(wn.a, wn.b))) G.add(wn.a[0], -wn.a[1], wn.b[0], -wn.b[1], Math.max(0.12, wn.thickness) / 2 + 0.03, wn.sill, Math.min(WALL_H - 0.12, wn.sill + wn.height), pane, pane)
  // Doors: the wall continues above DOOR_H and a frame post stands at each end of the span. The leaves are not
  // here - they depend on the route, so they are built separately (doorLeaves) and this mesh stays cached.
  const frame = new THREE.Color(0x6b4a2b)
  for (const d of lvl.doors ?? []) {
    const ax = d.a[0], az = -d.a[1], bx = d.b[0], bz = -d.b[1], dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz)
    if (len < 0.5 || (keep && !keep(...mid(d.a, d.b)))) continue
    const ux = dx / len, uz = dz / len
    W.add(ax, az, bx, bz, 0.09, DOOR_H, WALL_H, side, top)
    D.add(ax - ux * 0.04, az - uz * 0.04, ax + ux * 0.05, az + uz * 0.05, 0.13, 0, DOOR_H, frame, frame)
    D.add(bx - ux * 0.05, bz - uz * 0.05, bx + ux * 0.04, bz + uz * 0.04, 0.13, 0, DOOR_H, frame, frame)
  }
  const out = { floor, walls: W.geometry(), glass: G.geometry(), doors: D.geometry() }
  if (!keep) m.set(li, out)
  return out
}

// Furniture for one floor (the same layouts as the 2D map, from interiors.ts), as one mesh of upright prisms at real
// heights: desks, chairs, benches, shelves, tables, plants, boards, sofas, cubicle walls, basins and counters.
// The layout is worked out once per floor and cached; the mesh is built only for the part of the floor kept (the
// rooms near the route), so a walk-through draws the furniture you pass, not every desk on a campus-wide level.
const FURN3D: Record<FurnKind, { y0: number; y1: number; side: number; top: number }> = {
  desk: { y0: 0, y1: 0.75, side: 0xc9a979, top: 0xe8d6b2 }, chair: { y0: 0, y1: 0.46, side: 0x6f8aa3, top: 0x8fa8bf },
  bench: { y0: 0, y1: 0.9, side: 0xb9c6d0, top: 0xe8edf1 }, shelf: { y0: 0, y1: 1.8, side: 0x9b764f, top: 0xb48c62 },
  table: { y0: 0, y1: 0.74, side: 0xc9ad7c, top: 0xefe3c8 }, plant: { y0: 0, y1: 1.0, side: 0x5d9159, top: 0x7db47a },
  board: { y0: 0.9, y1: 2.0, side: 0xdfe5e8, top: 0xffffff }, sofa: { y0: 0, y1: 0.45, side: 0xa97f6d, top: 0xc9a08e },
  stall: { y0: 0.15, y1: 1.9, side: 0x9fb4b0, top: 0xb7c8c4 }, sink: { y0: 0.8, y1: 0.92, side: 0xd8e4e2, top: 0xffffff },
  counter: { y0: 0, y1: 0.9, side: 0xb8a582, top: 0xd9c9aa },
}
const furnCache = new WeakMap<Building, Map<number, Furniture>>()
// the furniture layout of one floor: each room's type and name from its place, as the 2D map picks them, so both
// views draw the same layout
// each room's type ('r-stair', 'r-lab'...) and name on one floor, from its place, as the 2D map picks them
const kindCache = new WeakMap<Building, Map<number, { kind: string[]; names: string[] }>>()
function roomKinds(b: Building, li: number) {
  let m = kindCache.get(b)
  if (!m) { m = new Map(); kindCache.set(b, m) }
  const hit = m.get(li)
  if (hit) return hit
  const polys = b.levels[li].floors
  const kind: string[] = polys.map(() => 'r-room'), names: string[] = polys.map(() => '')
  if (polys.length > 1) {
    const nodeAt = new Map(b.nodes.filter(n => n.level === li).map(n => [n.id, n.pos]))
    const rf = roomFinder(polys)
    for (const p of b.pois) {
      const pos = nodeAt.get(p.node)
      if (!pos) continue
      const i = rf.at(pos[0], pos[1])
      if (i < 0) continue
      const t = roomType(p.category ?? '', p.name ?? '')
      if (kind[i] === 'r-room' && !((t === 'stair' || t === 'lift') && rf.area[i] > VERT_MAX)) kind[i] = 'r-' + t
      if (!names[i]) names[i] = p.name ?? ''
    }
  }
  const out = { kind, names }
  m.set(li, out)
  return out
}
function floorFurniture(b: Building, li: number): Furniture {
  let m = furnCache.get(b)
  if (!m) { m = new Map(); furnCache.set(b, m) }
  const hit = m.get(li)
  if (hit) return hit
  const polys = b.levels[li].floors, { kind, names } = roomKinds(b, li)
  const out: Furniture = polys.length > 1 ? furnish(polys, kind, names) : new Map()
  m.set(li, out)
  return out
}

// Stairs and lifts as 3D models in their rooms. A stair room gets a dog-leg stair up to the next floor (two flights
// side by side with a half landing at the far end; a straight flight when the room is too narrow); the top floor's
// stair rooms have none, as nothing goes up from them. A lift room gets its shaft, one storey high, with a pair of
// sliding doors on the side facing the room's doorway. Built in the room's own frame (along its longest wall), so
// rooms in angled blocks work too. Cached per building and floor like floorMesh; with keep, only that part.
// Two meshes: the stairs (solid) and the lift shafts (drawn see-through, so the route, the lobby and you stay
// visible through them).
type Vert = { stairs: THREE.BufferGeometry; lifts: THREE.BufferGeometry }
const vertCache = new WeakMap<Building, Map<number, Vert>>()
function stairsAndLifts(b: Building, li: number, keep?: Keep): Vert {
  let m = vertCache.get(b)
  if (!m) { m = new Map(); vertCache.set(b, m) }
  const hit = keep ? undefined : m.get(li)
  if (hit) return hit
  const lvl = b.levels[li], polys = lvl.floors, next = b.levels[li + 1]
  // which rooms are stairs and lifts: from the places' category (a 'Lift Lobby' is a lobby, not a lift shaft), in
  // the smallest outline round each, and never one bigger than VERT_MAX
  const kind: string[] = polys.map(() => ''), rf = roomFinder(polys), lone: Vec2[] = []
  const nodeAt = new Map(b.nodes.filter(n => n.level === li).map(n => [n.id, n.pos]))
  const other = new Set<number>(), lifts: [number, Vec2][] = []
  for (const p of b.pois) {
    const pos = nodeAt.get(p.node)
    if (!pos) continue
    const c = (p.category ?? '').toLowerCase(), i = rf.at(pos[0], pos[1])
    if (c === 'lift') lifts.push([i, pos])
    else if (c === 'stair' || c === 'stairs') { if (i >= 0 && rf.area[i] <= VERT_MAX) kind[i] = 'r-stair' }
    else if (i >= 0) other.add(i) // a lobby, a corridor...: never filled with a shaft
  }
  // A lift fills its room only when that room is a real shaft: small (LIFT_MIN..LIFT_MAX) and holding nothing but
  // lifts. Otherwise - the engine traced the shaft as a sliver, or the lift's point lands in the lobby - it is drawn
  // as a standard shaft at the lift itself (a lobby used to be filled with one, hiding you and the route).
  for (const [i, pos] of lifts) {
    if (i >= 0 && rf.area[i] >= LIFT_MIN && rf.area[i] <= LIFT_MAX && !other.has(i) && kind[i] !== 'r-stair') kind[i] = 'r-lift'
    else lone.push(i >= 0 && rf.area[i] < LIFT_MIN ? centroid(polys[i]) : pos)
  }
  const rise = next ? Math.min(8, Math.max(2.4, next.elevation - lvl.elevation)) : 0
  const B = boxes(), BL = boxes() // stairs, lifts
  const treadTop = new THREE.Color(0xe9d7b3), treadSide = new THREE.Color(0xbf9f6e), landing = new THREE.Color(0xddc9a2)
  const rail = new THREE.Color(0x7b8a90), shaft = new THREE.Color(0xc3ccd4), shaftTop = new THREE.Color(0x8d99a5), door = new THREE.Color(0x8a98a6)
  const doorMids = (lvl.doors ?? []).map(d => mid(d.a, d.b))
  polys.forEach((f, i) => {
    const k = kind[i]
    if ((k !== 'r-stair' && k !== 'r-lift') || f.length < 3 || (k === 'r-lift' && rf.area[i] < LIFT_MIN)) return // sliver lifts: drawn below
    let cx = 0, cz = 0; for (const q of f) { cx += q[0]; cz += q[1] } cx /= f.length; cz /= f.length
    if (keep && !keep(cx, cz)) return
    // the room's frame: u along its longest edge, v across it; a, c are distances along u, v from the corner
    let best = 0, ux = 1, uz = 0
    for (let j = 0; j < f.length; j++) { const p = f[j], q = f[(j + 1) % f.length], d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d > best) { best = d; ux = (q[0] - p[0]) / d; uz = (q[1] - p[1]) / d } }
    const vx = -uz, vz = ux
    let a0 = Infinity, a1 = -Infinity, c0 = Infinity, c1 = -Infinity
    for (const [x, z] of f) { const a = x * ux + z * uz, c = x * vx + z * vz; a0 = Math.min(a0, a); a1 = Math.max(a1, a); c0 = Math.min(c0, c); c1 = Math.max(c1, c) }
    const L = a1 - a0, W = c1 - c0
    if (L < 1.2 || W < 1) return
    const ox = ux * a0 + vx * c0, oz = uz * a0 + vz * c0
    const P = (a: number, c: number): [number, number] => [ox + ux * a + vx * c, -(oz + uz * a + vz * c)] // scene x / z
    // a box from (a1, c) to (a2, c) of half width hw, between heights y0 and y1
    const bar = (aa: number, ab: number, c: number, hw: number, y0: number, y1: number, side: THREE.Color, top: THREE.Color) => { const p = P(aa, c), q = P(ab, c); B.add(p[0], p[1], q[0], q[1], hw, y0, y1, side, top) }
    const lbar = (aa: number, ab: number, c: number, hw: number, y0: number, y1: number, side: THREE.Color, top: THREE.Color) => { const p = P(aa, c), q = P(ab, c); BL.add(p[0], p[1], q[0], q[1], hw, y0, y1, side, top) }
    if (k === 'r-stair') {
      if (!rise) return
      const edge = 0.15
      if (W >= 2.2 && L >= 3) {
        // dog-leg: up along one side, half landing at the far end, back along the other side
        const fw = (W - 2 * edge - 0.1) / 2, start = Math.min(1, L * 0.2), land = Math.min(1.4, Math.max(1, fw)), end = L - edge - land
        const half = rise / 2, n = Math.max(4, Math.ceil(half / 0.17)), run = (end - start) / n
        const cA = edge + fw / 2, cB = W - edge - fw / 2
        for (let s = 0; s < n; s++) {
          const y = (half * (s + 1)) / n
          bar(start + s * run, start + (s + 1) * run, cA, fw / 2, 0, y, treadSide, treadTop) // first flight, going away
          bar(end - (s + 1) * run, end - s * run, cB, fw / 2, half, half + y, treadSide, treadTop) // second, coming back
        }
        bar(end, L - edge, W / 2, W / 2 - edge, half - 0.15, half, treadSide, landing) // half landing
        bar(start, end, W / 2, 0.05, 0, half + 1, rail, rail) // the wall between the flights
      } else {
        const fw = Math.min(1.4, W - 2 * edge), start = Math.min(0.6, L * 0.1), end = L - Math.min(0.6, L * 0.1)
        const n = Math.max(4, Math.ceil(rise / 0.17)), run = (end - start) / n
        for (let s = 0; s < n; s++) bar(start + s * run, start + (s + 1) * run, W / 2, fw / 2, 0, (rise * (s + 1)) / n, treadSide, treadTop)
      }
    } else {
      // lift shaft filling the room (a little in from its walls), doors on the face towards the nearest doorway
      const inset = 0.2
      lbar(inset, L - inset, W / 2, W / 2 - inset, 0, WALL_H, shaft, shaftTop)
      let dm: [number, number] | undefined, dd = Infinity
      for (const q of doorMids) { const d = (q[0] - cx) ** 2 + (q[1] - cz) ** 2; if (d < dd) { dd = d; dm = q } }
      const lx = dm ? (dm[0] - ox) * ux + (dm[1] - oz) * uz : L / 2, lc = dm ? (dm[0] - ox) * vx + (dm[1] - oz) * vz : 0
      const faces = [Math.abs(lc), Math.abs(W - lc), Math.abs(lx), Math.abs(L - lx)]
      const face = faces.indexOf(Math.min(...faces)), dw = Math.min(0.55, (face < 2 ? L : W) / 4), dh = Math.min(2.1, WALL_H - 0.3), t = 0.025
      if (face < 2) { // doors on a long side (c = inset or W - inset)
        const c = face === 0 ? inset - t : W - inset + t, am = L / 2
        lbar(am - dw - 0.01, am - 0.01, c, t, 0, dh, door, door); lbar(am + 0.01, am + dw + 0.01, c, t, 0, dh, door, door)
      } else { // on an end (a = inset or L - inset)
        const a = face === 2 ? inset - t : L - inset + t, cm = W / 2
        lbar(a - t, a + t, cm - dw / 2 - 0.01, dw / 2, 0, dh, door, door); lbar(a - t, a + t, cm + dw / 2 + 0.01, dw / 2, 0, dh, door, door)
      }
    }
  })
  // the lifts with no proper room: a 2.2 m shaft lined up with the nearest wall
  const walls = lvl.walls
  for (const [x, z] of lone) {
    if (keep && !keep(x, z)) continue
    let ux = 1, uz = 0, bd = Infinity
    for (const w of walls) {
      const dx = w.b[0] - w.a[0], dz = w.b[1] - w.a[1], l2 = dx * dx + dz * dz
      if (l2 < 0.25) continue
      const t = Math.max(0, Math.min(1, ((x - w.a[0]) * dx + (z - w.a[1]) * dz) / l2)), d = (w.a[0] + dx * t - x) ** 2 + (w.a[1] + dz * t - z) ** 2
      if (d < bd) { bd = d; const l = Math.sqrt(l2); ux = dx / l; uz = dz / l }
    }
    const h = LIFT_SIZE / 2
    BL.add(x - ux * h, -(z - uz * h), x + ux * h, -(z + uz * h), h, 0, WALL_H, shaft, shaftTop)
  }
  const g = { stairs: B.geometry(), lifts: BL.geometry() }
  if (!keep) m.set(li, g)
  return g
}
function furnitureMesh(b: Building, li: number, keep?: Keep): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], col: number[] = []
  const tone = new Map<number, THREE.Color>(), c = (hex: number) => { let t = tone.get(hex); if (!t) { t = new THREE.Color(hex); tone.set(hex, t) } return t }
  for (const [k, list] of floorFurniture(b, li)) {
    const h = FURN3D[k], side = c(h.side), top = c(h.top)
    for (const s of list) {
      let cx = 0, cz = 0; for (const q of s) { cx += q[0]; cz += q[1] }
      if (keep && !keep(cx / s.length, cz / s.length)) continue
      const v = s.map(([x, z]) => [x, -z]) // scene x / z
      // wind the outline so the side normals point outwards
      let a = 0; for (let i = 0; i < v.length; i++) { const q = v[(i + 1) % v.length]; a += v[i][0] * q[1] - q[0] * v[i][1] }
      if (a > 0) v.reverse()
      for (let i = 0; i < v.length; i++) {
        const p0 = v[i], p1 = v[(i + 1) % v.length], dx = p1[0] - p0[0], dz = p1[1] - p0[1], l = Math.hypot(dx, dz) || 1
        const n = [-dz / l, 0, dx / l]
        for (const [x, y, z] of [[p0[0], h.y0, p0[1]], [p1[0], h.y0, p1[1]], [p1[0], h.y1, p1[1]], [p0[0], h.y0, p0[1]], [p1[0], h.y1, p1[1]], [p0[0], h.y1, p0[1]]]) { pos.push(x, y, z); nor.push(n[0], n[1], n[2]); col.push(side.r, side.g, side.b) }
      }
      for (let i = 1; i + 1 < v.length; i++) for (const q of [v[0], v[i], v[i + 1]]) { pos.push(q[0], h.y1, q[1]); nor.push(0, 1, 0); col.push(top.r, top.g, top.b) }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  return g
}

// The outside walls of one floor for the see-through building in the overview: one box per exterior wall in the
// finish of its block, 1 m high (the mesh is stretched to the storey height), no inside walls, doors or glass.
// Cached per building and floor like floorMesh; with keep, only that part of the floor (not cached).
const shellCache = new WeakMap<Building, Map<number, THREE.BufferGeometry>>()
function shellMesh(b: Building, li: number, keep?: Keep): THREE.BufferGeometry {
  let m = shellCache.get(b)
  if (!m) { m = new Map(); shellCache.set(b, m) }
  const hit = keep ? undefined : m.get(li)
  if (hit) return hit
  const S = boxes(), finish = wallFacades(b, li), plain = new THREE.Color(0xc48f70), tone = new Map<string, THREE.Color>()
  for (const [i, w] of b.levels[li].walls.entries()) {
    if (!w.exterior || (keep && !keep(...mid(w.a, w.b)))) continue
    const hex = finish[i]?.[0]
    let c = plain
    if (hex) { c = tone.get(hex) ?? new THREE.Color(hex); tone.set(hex, c) }
    S.add(w.a[0], -w.a[1], w.b[0], -w.b[1], Math.max(0.12, w.thickness) / 2, 0, 1, c, c)
  }
  const out = S.geometry()
  if (!keep) m.set(li, out)
  return out
}

// The door leaves for one floor. A leaf swings open only where the route actually crosses its doorway; every
// other door on the floor stays shut, so an open door means "this one is on your way" rather than "this is a
// door". Walking down a corridor leaves the doors along it closed, because the line runs parallel to their spans.
// Cheap to rebuild, so it is not cached with the floor.
function doorLeaves(b: Building, li: number, segs: [Vec2, Vec2][], keep?: Keep): THREE.BufferGeometry {
  const lvl = b.levels[li]
  const D = boxes(), leaf = new THREE.Color(0xb07a45), swing = (72 * Math.PI) / 180
  const side = (a: Vec2, c: Vec2, q: Vec2) => (c[0] - a[0]) * (q[1] - a[1]) - (c[1] - a[1]) * (q[0] - a[0])
  const crosses = (a: Vec2, c: Vec2, q: Vec2, r: Vec2) => side(a, c, q) * side(a, c, r) < 0 && side(q, r, a) * side(q, r, c) < 0
  for (const d of lvl.doors ?? []) {
    const dx = d.b[0] - d.a[0], dy = d.b[1] - d.a[1], len = Math.hypot(dx, dy)
    if (len < 0.5 || (keep && !keep(...mid(d.a, d.b)))) continue
    // the span reaches a little past each jamb, so a line that stops on the threshold still counts as through
    const ex = (dx / len) * 0.15, ey = (dy / len) * 0.15
    const spanA: Vec2 = [d.a[0] - ex, d.a[1] - ey], spanB: Vec2 = [d.b[0] + ex, d.b[1] + ey]
    const ang = segs.some(([q, r]) => crosses(spanA, spanB, q, r)) ? swing : 0
    const ax = d.a[0], az = -d.a[1], bx = d.b[0], bz = -d.b[1], ux = (bx - ax) / len, uz = (bz - az) / len
    const leaves: [number, number, number, number][] = len > 1.5 ? [[ax, az, 1, len / 2], [bx, bz, -1, len / 2]] : [[ax, az, 1, len]]
    for (const [hx, hz, dir, w] of leaves) {
      const lx = ux * dir * Math.cos(ang) - uz * Math.sin(ang), lz = uz * dir * Math.cos(ang) + ux * Math.sin(ang)
      D.add(hx, hz, hx + lx * (w - 0.04), hz + lz * (w - 0.04), 0.025, 0, DOOR_H - 0.05, leaf, leaf)
    }
  }
  return D.geometry()
}

// a text label that stays the same size on screen
function label(text: string, bg: string, fg: string, screen = true, px = 40) {
  const c = document.createElement('canvas'), g = c.getContext('2d')!
  g.font = `700 ${px}px Manrope, system-ui, sans-serif`
  const w = Math.ceil(g.measureText(text).width) + px, h = Math.ceil(px * 1.7)
  c.width = w; c.height = h
  g.font = `700 ${px}px Manrope, system-ui, sans-serif`
  g.fillStyle = bg; g.beginPath(); g.roundRect(0, 0, w, h, h / 2.6); g.fill()
  g.fillStyle = fg; g.textBaseline = 'middle'; g.fillText(text, px / 2, h / 2 + 1)
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace
  // screen = always on top (you, destination, floors); otherwise a room name, hidden behind walls. Both keep their size.
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: !screen, transparent: true, sizeAttenuation: false }))
  s.renderOrder = screen ? 10 : 1
  const k = screen ? 0.042 : 0.03
  s.scale.set((k * w) / h, k, 1)
  s.center.set(0.5, 0)
  return s
}

// a lift / stairs sign: the icon (and where it goes), always drawn on top at the same size on screen
const ICON_PATH = { lift: 'M4 9h16v12.5H4zM12 9v12.5M9 1.8 6.6 5h4.8zM15 5.4l2.4-3.2h-4.8z', stairs: 'M4 19h5v-5h5V9h6' }
function badge(kind: 'lift' | 'stairs', text: string) {
  const px = 36, h = Math.ceil(px * 1.9), c = document.createElement('canvas'), g = c.getContext('2d')!
  const bg = kind === 'lift' ? '#3c6fb0' : '#c9852f'
  g.font = `700 ${px}px Manrope, system-ui, sans-serif`
  const w = text ? h + Math.ceil(g.measureText(text).width) + px * 0.8 : h
  c.width = w; c.height = h
  g.fillStyle = bg; g.beginPath(); g.roundRect(0, 0, w, h, h / 4); g.fill()
  g.strokeStyle = '#ffffff'; g.lineWidth = 4; g.beginPath(); g.roundRect(2, 2, w - 4, h - 4, h / 4 - 2); g.stroke()
  g.save(); g.translate(h * 0.16, h * 0.16); g.scale((h * 0.68) / 24, (h * 0.68) / 24)
  g.lineWidth = 2.2; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#ffffff'; g.fillStyle = '#ffffff'
  const path = new Path2D(ICON_PATH[kind]); g.stroke(path); if (kind === 'lift') g.fill(new Path2D('M9 1.8 6.6 5h4.8zM15 5.4l2.4-3.2h-4.8z'))
  g.restore()
  if (text) { g.font = `700 ${px}px Manrope, system-ui, sans-serif`; g.fillStyle = '#ffffff'; g.textBaseline = 'middle'; g.fillText(text, h, h / 2 + 1) }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }))
  s.renderOrder = 11
  const k = text ? 0.05 : 0.045
  s.scale.set((k * w) / h, k, 1)
  s.center.set(0.5, 0)
  return s
}

export default function Route3D({ building, legs, stage, start, dest, names, captions, onFail }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const api = useRef<{ play: () => void; pause: (p: boolean) => void; view: (v: 'eye' | 'follow' | 'orbit') => void } | null>(null)
  const [mode, setMode] = useState<'eye' | 'follow' | 'orbit'>('orbit')
  const [playing, setPlaying] = useState(false)
  const [paused, setPaused] = useState(false) // walk-through stopped part way (Resume carries on from there)
  const [caption, setCaption] = useState('')
  const failRef = useRef(onFail)
  failRef.current = onFail // eslint-disable-line react-hooks/refs -- latest callback

  const key = `${building.id}|${stage ?? 'all'}|${legs.map(l => l.nodes.join(',')).join('/')}`
  useEffect(() => {
    const el = host.current
    if (!el || !legs.length) return
    let renderer: THREE.WebGLRenderer
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false }) } catch { failRef.current(); return }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    el.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0xdcebf2)
    scene.add(new THREE.HemisphereLight(0xffffff, 0xc9d3ce, 2.6))
    const sun = new THREE.DirectionalLight(0xfff8ee, 1.1); sun.position.set(-40, 80, 30); scene.add(sun)
    const camera = new THREE.PerspectiveCamera(stage === undefined ? 45 : 70, 1, 0.1, 3000)
    const node = new Map(building.nodes.map(n => [n.id, n]))
    const whole = stage === undefined
    const liftStage = !whole && legs[stage!].kind !== 'walk'
    // which floors: the route's floors (whole route) or this stage's floor(s) plus the ones above and below
    const shown = new Map<number, boolean>() // level -> solid?
    const use = whole ? legs : [legs[stage!]]
    for (const l of use) { if (l.kind === 'walk') shown.set(l.level, true); else { shown.set(l.from, true); shown.set(l.to, true) } }
    if (!whole && !liftStage) for (const li of [...shown.keys()]) for (const d of [-1, 1]) if (building.levels[li + d] && !shown.has(li + d)) shown.set(li + d, false)

    // Heights: every floor at its real height, plus OPEN metres for each solid (route) floor below it. The building
    // stays in one piece but opens up above each floor you use, so you can see into that floor from the side and
    // the follow camera has room above it.
    const realElev = (li: number) => building.levels[li]?.elevation ?? li * building.floorHeight
    const solidAt = [...shown].filter(([, v]) => v).map(([k]) => realElev(k))
    const elev = (li: number) => { const e = realElev(li); return e + OPEN * solidAt.filter(s => s < e - 0.01).length }
    const storey = (li: number) => Math.max(WALL_H, building.levels[li + 1] ? realElev(li + 1) - realElev(li) : building.floorHeight || WALL_H)
    const groundY = Math.min(...building.levels.map((_, i) => elev(i))) - 0.6 // surroundings sit under the lowest floor of the building
    const P = (id: string, dy = 0) => { const n = node.get(id)!; return new THREE.Vector3(n.pos[0], elev(n.level) + dy, -n.pos[1]) }
    const mats: THREE.Material[] = [], geos: THREE.BufferGeometry[] = [] // freed when the view closes (floors stay cached)
    const mat = <T extends THREE.Material>(m: T) => { mats.push(m); return m }
    const geo = <T extends THREE.BufferGeometry>(g: T) => { geos.push(g); return g }
    const tex = textures()
    const solidFloor = mat(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, map: tex.floor }))
    const solidWall = mat(new THREE.MeshLambertMaterial({ vertexColors: true, map: tex.wall }))
    const ghostFloor = mat(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0.22, depthWrite: false }))
    const ghostWall = mat(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.12, depthWrite: false }))
    const glassMat = mat(new THREE.MeshLambertMaterial({ color: 0x9fd4ee, emissive: 0x4a90b8, emissiveIntensity: 0.35, transparent: true, opacity: 0.82 }))
    const doorMat = mat(new THREE.MeshLambertMaterial({ vertexColors: true }))
    const furnMat = mat(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }))
    // lift shafts: see-through, so the route, the lobby and you stay visible through them
    const liftMat = mat(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide, emissive: 0x3c6fb0, emissiveIntensity: 0.12 }))
    // the walked line on each floor, as segments, so each door can ask whether the route goes through it
    const walkSegs = new Map<number, [Vec2, Vec2][]>()
    for (const l of use) {
      if (l.kind !== 'walk' || l.nodes.length < 2) continue
      const ps = drawnRoute(building, l.level, l.nodes.map(id => node.get(id)!.pos), l.nodes.map(id => node.get(id)!.kind !== 'turn'))
      const arr = walkSegs.get(l.level) ?? []
      for (let i = 1; i < ps.length; i++) arr.push([ps[i - 1], ps[i]])
      walkSegs.set(l.level, arr)
    }
    // Furniture is drawn only in the rooms near the route (within FURN_NEAR of the walked line or a lift / stair
    // point): that is all a walk-through passes, and drawing every desk on a campus-wide level was most of its cost.
    const FURN_NEAR = 22
    const nearRoute = (li: number): Keep => {
      const pts: Vec2[] = []
      for (const [a, c] of walkSegs.get(li) ?? []) {
        const n = Math.max(1, Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / 4))
        for (let i = 0; i <= n; i++) pts.push([a[0] + ((c[0] - a[0]) * i) / n, a[1] + ((c[1] - a[1]) * i) / n])
      }
      for (const l of use) for (const id of l.nodes) { const n = node.get(id); if (n && n.level === li) pts.push(n.pos) }
      return nearPoints(pts, FURN_NEAR)
    }
    const topSolid = Math.max(...[...shown].filter(([, v]) => v).map(([k]) => k))
    const above: THREE.Object3D[] = [] // floors above the route: hidden in Follow (they would block the view from behind you)
    const detail: THREE.Object3D[] = [] // see-through floors next to this stage, with their inside walls: Eye level / Follow only
    const fullSolid: THREE.Object3D[] = [] // route floors across the whole level: Eye level / Follow only (the overview shows only the blocks used)
    // The walking views' floors (the whole route floors and the see-through floors next to them) are hidden in the
    // overview, so they are built the first time Eye level or Follow is shown, as the shell below is for the overview.
    let stagesBuilt = false
    const buildStages = () => {
      if (stagesBuilt) return
      stagesBuilt = true
      for (const [li, solid] of shown) {
        const g = floorMesh(building, li), y = elev(li)
        const f = new THREE.Mesh(g.floor, solid ? solidFloor : ghostFloor); f.position.y = y; scene.add(f)
        const w = new THREE.Mesh(g.walls, solid ? solidWall : ghostWall); w.position.y = y; scene.add(w)
        if (li > topSolid) above.push(f, w)
        if (!solid) { detail.push(f, w); continue } // ghost levels show the floor and the walls only
        const d = new THREE.Mesh(g.doors, doorMat); d.position.y = y; scene.add(d)
        const lf = new THREE.Mesh(geo(doorLeaves(building, li, walkSegs.get(li) ?? [])), doorMat); lf.position.y = y; scene.add(lf)
        if (li > topSolid) above.push(lf)
        const gl = new THREE.Mesh(g.glass, glassMat); gl.position.y = y; gl.renderOrder = 2; scene.add(gl)
        const fu = new THREE.Mesh(geo(furnitureMesh(building, li, nearRoute(li))), furnMat); fu.position.y = y; scene.add(fu)
        const vg = stairsAndLifts(building, li)
        const sl = new THREE.Mesh(vg.stairs, doorMat); sl.position.y = y; scene.add(sl)
        const lt = new THREE.Mesh(vg.lifts, liftMat); lt.position.y = y; lt.renderOrder = 2; scene.add(lt)
        if (li > topSolid) above.push(d, gl, fu, sl, lt)
        fullSolid.push(f, w, d, lf, gl, fu, sl, lt)
      }
    }

    // The part of a route floor the overview shows solid. A level spans the whole campus, so only the blocks the
    // route passes through on that level (from its walked line and its lift / stair points) are kept; something
    // with no block (outdoor paths, some large rooms) is kept when it is within ROUTE_NEAR of the route.
    const ROUTE_NEAR = 15
    const routeKeep = (li: number): Keep => {
      const find = blockFinder(building, li), pts: Vec2[] = []
      for (const [a, c] of walkSegs.get(li) ?? []) {
        const n = Math.max(1, Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / 3))
        for (let i = 0; i <= n; i++) pts.push([a[0] + ((c[0] - a[0]) * i) / n, a[1] + ((c[1] - a[1]) * i) / n])
      }
      for (const l of use) for (const id of l.nodes) { const n = node.get(id); if (n && n.level === li) pts.push(n.pos) }
      const blocks = new Set<string>()
      for (const q of pts) { const bl = find(q[0], q[1]); if (bl) blocks.add(bl) }
      const near = nearPoints(pts, ROUTE_NEAR)
      return (x, z) => { const bl = find(x, z); return bl ? blocks.has(bl) : near(x, z) }
    }
    // height of the see-through outside walls of a floor: up to the next floor, including any opening above it, so
    // the blocks the route does not use stay whole
    const span = (li: number) => building.levels[li + 1] ? Math.max(WALL_H, elev(li + 1) - elev(li)) : storey(li)

    // Overview: the rest of the building as a see-through shell - every floor that is not solid gets a faint slab
    // and its outside walls stretched to the full storey height, so the building reads as one block with the route
    // floors solid inside it. Built the first time the overview is shown (a walking stage may never need it).
    const shell: THREE.Object3D[] = []
    let shellBuilt = false
    const buildShell = () => {
      if (shellBuilt) return
      shellBuilt = true
      const slab = mat(new THREE.MeshLambertMaterial({ color: 0xf4f1ea, side: THREE.DoubleSide, transparent: true, opacity: SHELL_FLOOR, depthWrite: false }))
      const slabAbove = mat(new THREE.MeshLambertMaterial({ color: 0xf4f1ea, side: THREE.DoubleSide, transparent: true, opacity: SHELL_FLOOR_ABOVE, depthWrite: false }))
      const skin = mat(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: SHELL_WALL, depthWrite: false }))
      const skinAbove = mat(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: SHELL_WALL_ABOVE, depthWrite: false }))
      for (const li of building.levels.keys()) {
        const y = elev(li)
        if (shown.get(li)) {
          // a route floor: solid in the blocks the route uses, see-through everywhere else on that level
          const keep = routeKeep(li), rest: Keep = (x, z) => !keep(x, z), near = nearRoute(li)
          const g = floorMesh(building, li, keep)
          for (const k of Object.values(g)) geo(k)
          const vk = stairsAndLifts(building, li, keep)
          const parts = [new THREE.Mesh(g.floor, solidFloor), new THREE.Mesh(g.walls, solidWall), new THREE.Mesh(g.doors, doorMat),
            new THREE.Mesh(geo(doorLeaves(building, li, walkSegs.get(li) ?? [], keep)), doorMat), new THREE.Mesh(g.glass, glassMat),
            new THREE.Mesh(geo(furnitureMesh(building, li, (x, z) => near(x, z) && keep(x, z))), furnMat), // near first: it rules out most pieces cheaply
            new THREE.Mesh(geo(vk.stairs), doorMat), new THREE.Mesh(geo(vk.lifts), liftMat)]
          parts[4].renderOrder = parts[7].renderOrder = 2 // glass and lift shafts: see-through, drawn last
          const f = new THREE.Mesh(geo(floorSlab(building, li, rest)), slab)
          const w = new THREE.Mesh(geo(shellMesh(building, li, rest)), skin); w.scale.y = span(li)
          f.renderOrder = w.renderOrder = 1
          for (const o of [...parts, f, w]) { o.position.y = y; scene.add(o); shell.push(o) }
          continue
        }
        const f = new THREE.Mesh(floorSlab(building, li), li > topSolid ? slabAbove : slab); f.position.y = y
        const w = new THREE.Mesh(shellMesh(building, li), li > topSolid ? skinAbove : skin); w.position.y = y; w.scale.y = span(li)
        f.renderOrder = w.renderOrder = 1
        scene.add(f, w); shell.push(f, w)
      }
    }

    // Surroundings, placed 0.6 m below the lowest floor of the building: ground and areas, roads, neighbouring buildings
    // and trees.
    const site = building.surroundings
    if (site) {
      const y0 = groundY
      const gp: number[] = [], gc: number[] = [], tone = new THREE.Color()
      const flat = (poly: Vec2[], hex: number, y: number) => {
        const contour = poly.map(([x, z]) => new THREE.Vector2(x, -z))
        let tris: number[][]
        try { tris = THREE.ShapeUtils.triangulateShape(contour, []) } catch { return }
        tone.setHex(hex)
        for (const t of tris) for (const k of t) { gp.push(contour[k].x, y, contour[k].y); gc.push(tone.r, tone.g, tone.b) }
      }
      const [bx0, bz0, bx1, bz1] = site.bounds
      flat([[bx0, bz0], [bx1, bz0], [bx1, bz1], [bx0, bz1]], 0xe6eadf, y0 - 0.2)
      site.areas.forEach((a, i) => flat(a.polygon, AREA[a.kind] ?? AREA.grass, y0 - 0.16 + i * 0.004))
      for (const r of site.roads) { // roads and paths as flat strips; an octagon at each vertex closes the gap between two strips
        const hex = r.kind === 'road' ? 0xf7f7f3 : r.kind === 'cycle' ? 0xe6dcc3 : 0xf3ecdb, y = y0 - (r.kind === 'road' ? 0.06 : 0.03), h = r.width / 2
        for (let i = 1; i < r.points.length; i++) {
          const a = r.points[i - 1], c = r.points[i], dx = c[0] - a[0], dz = c[1] - a[1], len = Math.hypot(dx, dz)
          if (len < 0.05) continue
          const nx = (-dz / len) * h, nz = (dx / len) * h
          flat([[a[0] + nx, a[1] + nz], [c[0] + nx, c[1] + nz], [c[0] - nx, c[1] - nz], [a[0] - nx, a[1] - nz]], hex, y)
          flat(Array.from({ length: 8 }, (_, j) => [c[0] + Math.cos((j * Math.PI) / 4) * h, c[1] + Math.sin((j * Math.PI) / 4) * h] as Vec2), hex, y)
        }
      }
      const ground = geo(new THREE.BufferGeometry())
      ground.setAttribute('position', new THREE.Float32BufferAttribute(gp, 3))
      ground.setAttribute('color', new THREE.Float32BufferAttribute(gc, 3))
      scene.add(new THREE.Mesh(ground, mat(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }))))
      // Neighbouring buildings: grey prisms, height capped at 14 m to keep the levels shown in view.
      const N = boxes(), grey = new THREE.Color(0xd2d6cf), roofTone = new THREE.Color(0xe6e9e3), rp: number[] = [], rc: number[] = []
      for (const nb of site.buildings) {
        const h = Math.min(14, nb.levels * 3.2)
        nb.polygon.forEach((a, i) => { const c = nb.polygon[(i + 1) % nb.polygon.length]; N.add(a[0], -a[1], c[0], -c[1], 0.15, 0, h, grey, roofTone) })
        const contour = nb.polygon.map(([x, z]) => new THREE.Vector2(x, -z))
        try { for (const t of THREE.ShapeUtils.triangulateShape(contour, [])) for (const k of t) { rp.push(contour[k].x, h, contour[k].y); rc.push(roofTone.r, roofTone.g, roofTone.b) } } catch { /* outline cannot be triangulated: no roof */ }
      }
      const nbWalls = new THREE.Mesh(geo(N.geometry()), doorMat); nbWalls.position.y = y0; scene.add(nbWalls)
      const roofs = geo(new THREE.BufferGeometry())
      roofs.setAttribute('position', new THREE.Float32BufferAttribute(rp, 3))
      roofs.setAttribute('color', new THREE.Float32BufferAttribute(rc, 3))
      const roofMesh = new THREE.Mesh(roofs, mat(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }))); roofMesh.position.y = y0; scene.add(roofMesh)
      // trees: one trunk and one crown instance per tree position
      const trees = treesOf(building)
      if (trees.length) {
        const crowns = new THREE.InstancedMesh(geo(new THREE.SphereGeometry(2.7, 10, 7)), mat(new THREE.MeshLambertMaterial({ color: 0x6aa364 })), trees.length)
        const trunks = new THREE.InstancedMesh(geo(new THREE.CylinderGeometry(0.28, 0.4, 2.6, 6)), mat(new THREE.MeshLambertMaterial({ color: 0x8a6b4a })), trees.length)
        const tm = new THREE.Matrix4()
        trees.forEach(([x, z], i) => { crowns.setMatrixAt(i, tm.makeTranslation(x, y0 + 4.4, -z)); trunks.setMatrixAt(i, tm.makeTranslation(x, y0 + 1.3, -z)) })
        scene.add(crowns, trunks)
      }
    }

    // the route: one line through every stage (lifts / stairs go straight up between the floors)
    const pts: THREE.Vector3[] = [], legAt: number[] = []
    for (const [i, l] of use.entries()) {
      // walking: down the middle of the corridors and through the doorways (routeline.ts; the route is unchanged)
      const ps = l.kind === 'walk' && l.nodes.length > 1
        ? drawnRoute(building, l.level, l.nodes.map(id => node.get(id)!.pos), l.nodes.map(id => node.get(id)!.kind !== 'turn')).map(q => new THREE.Vector3(q[0], elev(l.level) + 0.35, -q[1]))
        : l.nodes.map(id => P(id, 0.35))
      for (const p of ps) if (!pts.length || pts[pts.length - 1].distanceTo(p) > 0.01) { pts.push(p); legAt.push(whole ? i : stage!) }
    }
    if (pts.length < 2) pts.push(pts[0].clone().add(new THREE.Vector3(0.01, 0, 0)))
    if (whole) {
      const byLevel = new Map<number, THREE.Box3>()
      for (const l of legs) if (l.kind === 'walk') { const bx = byLevel.get(l.level) ?? new THREE.Box3(); for (const id of l.nodes) bx.expandByPoint(P(id)); byLevel.set(l.level, bx) }
      for (const [li, bx] of byLevel) { const t = label(building.levels[li].name, '#12302c', '#ffffff'); t.position.set(bx.min.x - 6, elev(li) + WALL_H + 1, (bx.min.z + bx.max.z) / 2); t.center.set(1, 0.5); scene.add(t) }
    }
    const cum = [0]
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]))
    const total = cum[cum.length - 1]
    const at = (s: number, out = new THREE.Vector3()) => {
      s = Math.max(0, Math.min(total, s))
      let i = 1; while (i < cum.length - 1 && cum[i] < s) i++
      const t = (s - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1])
      return out.copy(pts[i - 1]).lerp(pts[i], t)
    }
    const legOf = (s: number) => { let i = 1; while (i < cum.length - 1 && cum[i] < s) i++; return legAt[i] }
    const path = new THREE.CurvePath<THREE.Vector3>()
    for (let i = 1; i < pts.length; i++) path.add(new THREE.LineCurve3(pts[i - 1], pts[i]))
    const bb = new THREE.Box3().setFromPoints(pts), centre = bb.getCenter(new THREE.Vector3()), size = bb.getSize(new THREE.Vector3())
    // Landmark names near the route: within LANDMARK_REACH of the route's bounding box, nearest first, at most
    // LANDMARK_MAX, and none within LANDMARK_GAP of one already taken. Long names are cut to LANDMARK_CHARS.
    const landmarkLabels: THREE.Sprite[] = []
    if (site) {
      const gy = groundY + 6.6
      const near = site.landmarks.map(lm => {
        const dx = Math.max(bb.min.x - lm.pos[0], 0, lm.pos[0] - bb.max.x), dz = Math.max(bb.min.z + lm.pos[1], 0, -lm.pos[1] - bb.max.z)
        return { lm, d: Math.hypot(dx, dz) }
      }).filter(x => x.d <= LANDMARK_REACH).sort((p, q) => p.d - q.d)
      const taken: Vec2[] = []
      for (const { lm } of near) {
        if (taken.length >= LANDMARK_MAX || taken.some(q => Math.hypot(q[0] - lm.pos[0], q[1] - lm.pos[1]) < LANDMARK_GAP)) continue
        taken.push(lm.pos)
        const name = lm.name.length > LANDMARK_CHARS ? lm.name.slice(0, LANDMARK_CHARS - 1).trimEnd() + '\u2026' : lm.name
        const t = label(name, 'rgba(255,255,255,0.86)', '#52635d', false, 30)
        t.scale.multiplyScalar(0.8); t.position.set(lm.pos[0], gy, -lm.pos[1]); scene.add(t); landmarkLabels.push(t)
      }
    }
    const tubeR = 0.2, K = liftStage ? 2.5 : Math.max(1, Math.min(5, size.length() / 90)) // overview: everything K times bigger
    const routeMat = mat(new THREE.MeshLambertMaterial({ color: 0x0b7a6b, emissive: 0x0b7a6b, emissiveIntensity: 0.55 }))
    const thin = new THREE.Mesh(geo(new THREE.TubeGeometry(path, Math.min(2000, pts.length * 6), tubeR, 10, false)), routeMat)
    const thick = new THREE.Mesh(geo(new THREE.TubeGeometry(path, Math.min(2000, pts.length * 6), tubeR * K * 1.6, 10, false)), routeMat)
    scene.add(thin, thick)
    // lift / stair shafts (whole route)
    for (const l of use) if (l.kind !== 'walk') {
      const a = P(l.nodes[0]), top = Math.max(elev(l.from), elev(l.to)) + WALL_H, bot = Math.min(elev(l.from), elev(l.to))
      const shaft = new THREE.Mesh(geo(new THREE.BoxGeometry(3, top - bot, 3)), mat(new THREE.MeshLambertMaterial({ color: l.kind === 'lift' ? 0x3c6fb0 : 0xc9852f, transparent: true, opacity: 0.22, depthWrite: false })))
      shaft.position.set(a.x, (top + bot) / 2, a.z); scene.add(shaft)
    }
    // moving arrows along the route
    const arrowGeo = geo(new THREE.ConeGeometry(tubeR * 2.2, tubeR * 5, 12))
    const nArrows = Math.max(1, Math.min(160, Math.floor(total / (whole ? 9 : 3))))
    const arrows = new THREE.InstancedMesh(arrowGeo, mat(new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x9ff0dc, emissiveIntensity: 0.6 })), nArrows)
    scene.add(arrows)
    // markers
    const ends: THREE.Object3D[] = [], scaled: THREE.Object3D[] = [], keep: THREE.Sprite[] = [] // keep = labels inside scaled markers
    const you = new THREE.Group()
    if (start && node.has(start.node)) {
      const ball = new THREE.Mesh(geo(new THREE.SphereGeometry(0.35, 24, 16)), mat(new THREE.MeshLambertMaterial({ color: 0x2563eb, emissive: 0x2563eb, emissiveIntensity: 0.35 })))
      ball.position.y = 0.6
      const ring = new THREE.Mesh(geo(new THREE.RingGeometry(0.5, 0.75, 32)), mat(new THREE.MeshBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.35, side: THREE.DoubleSide })))
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.05
      const t = label(whole ? `You · ${start.title}` : 'You', '#2563eb', '#ffffff'); t.position.y = 1.2; t.userData.pri = 0; keep.push(t)
      you.add(ball, ring, t); you.position.copy(P(start.node)); scene.add(you); scaled.push(you)
    }
    const endNode = whole ? dest?.node : legs[stage!].nodes[legs[stage!].nodes.length - 1]
    const nextV = whole ? undefined : legs[stage! + 1], goes = !!nextV && nextV.kind !== 'walk' && legs[stage!].kind === 'walk'
    const endName = whole ? dest?.title : legs[stage!].kind === 'walk' && (legs[stage!] as Extract<Leg, { kind: 'walk' }>).final ? dest?.title : goes ? undefined : names.get(endNode ?? '') // walking to a lift / stairs: its sign says it
    if (endNode && node.has(endNode)) {
      const pin = new THREE.Group(), r = 0.5
      const pm = mat(new THREE.MeshLambertMaterial({ color: 0xf2a15a, emissive: 0xe8892f, emissiveIntensity: 0.4 }))
      const head = new THREE.Mesh(geo(new THREE.SphereGeometry(r, 24, 16)), pm); head.position.y = r * 3.2
      const stem = new THREE.Mesh(geo(new THREE.ConeGeometry(r * 0.8, r * 2.6, 16)), pm); stem.rotation.x = Math.PI; stem.position.y = r * 1.4
      pin.add(head, stem)
      if (endName) { const t = label(endName, '#ffffff', '#0b5f53'); t.position.y = r * 4.6; t.userData.pri = 1; keep.push(t); pin.add(t) }
      pin.position.copy(P(endNode)); scene.add(pin); ends.push(head); scaled.push(pin)
    }
    // lifts / stairs on the way: a lift / stairs sign (always on top, so nothing pokes through walls) saying where it
    // goes, and a pulsing ring on the floor at the one you're heading for / taking
    const rings: THREE.Mesh[] = [], labelled = new Set<string>()
    const vNear = whole ? [...legs.keys()] : [stage! - 1, stage!, stage! + 1]
    for (const j of vNear) {
      const l = legs[j]
      if (!l || l.kind === 'walk') continue
      const up = l.to > l.from, live = whole || j === stage || j === stage! + 1
      for (const [id, side] of [[l.nodes[0], -1], [l.nodes[l.nodes.length - 1], 1]] as const) {
        const nd = node.get(id)
        if (!nd || !shown.get(nd.level)) continue
        const g = new THREE.Group()
        g.position.copy(P(id))
        if (side < 0 && live) {
          const ring = new THREE.Mesh(geo(new THREE.RingGeometry(0.9, 1.25, 40)), mat(new THREE.MeshBasicMaterial({ color: l.kind === 'lift' ? 0x3c6fb0 : 0xe0902e, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false })))
          ring.rotation.x = -Math.PI / 2; ring.position.y = 0.06; g.add(ring); rings.push(ring)
        }
        labelled.add(id) // both ends: the badge names it, so no second white label next to the icon
        const t = badge(l.kind, side < 0 ? `${names.get(id) ?? (l.kind === 'lift' ? 'Lift' : 'Stairs')} · ${up ? '↑' : '↓'} ${building.levels[l.to]?.name ?? ''}` : '')
        // anchored to the left of the point rather than centred on it, so the chip sits beside the route line
        // instead of lying across it
        if (side < 0) t.center.set(0, 0)
        t.position.y = side < 0 ? 3.4 : 2.2
        t.userData.pri = side < 0 && live ? 2 : 4
        keep.push(t); g.add(t)
        scene.add(g); scaled.push(g)
      }
    }
    // room names near the route (only on solid floors, at most 40); the whole-route view only names the lifts / stairs used
    const roomLabels: THREE.Sprite[] = []
    const changes = new Set(legs.filter(l => l.kind !== 'walk').flatMap(l => [l.nodes[0], l.nodes[l.nodes.length - 1]]))
    // these were added to the scene but never registered with the declutter pass, so they drew straight over the
    // lift and stair badges
    if (whole) for (const id of changes) { const title = names.get(id); if (title && node.has(id) && !labelled.has(id)) { const t = label(title, 'rgba(255,255,255,0.92)', '#3b4f4a', false, 34); t.position.copy(P(id, WALL_H + 0.3)); scene.add(t); roomLabels.push(t) } }
    if (!whole) {
      let n = 0
      const seen = new Set<string>()
      for (const nd of building.nodes) {
        if (n >= 40 || !shown.get(nd.level)) continue
        const title = names.get(nd.id)
        if (!title || seen.has(title + nd.level) || nd.id === endNode || labelled.has(nd.id)) continue
        const p = P(nd.id)
        let near = false
        for (let i = 0; i < pts.length && !near; i += Math.max(1, Math.floor(pts.length / 200))) near = Math.abs(pts[i].y - p.y - 0.35) < 1 && Math.hypot(pts[i].x - p.x, pts[i].z - p.z) < (whole ? 14 : 9)
        if (!near) continue
        seen.add(title + nd.level); n++
        const t = label(title, 'rgba(255,255,255,0.92)', '#3b4f4a', false, 34); t.position.copy(P(nd.id, WALL_H + 0.3)); scene.add(t); roomLabels.push(t)
      }
    }

    // camera: orbit around the route, or travel along it
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.49; controls.screenSpacePanning = false
    // same as the 2D map: left-drag / one finger moves, right-drag rotates, two fingers zoom + turn
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
    controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE }
    renderer.domElement.addEventListener('contextmenu', e => e.preventDefault())
    const orbitHome = () => {
      const aspect = (el.clientWidth || 300) / (el.clientHeight || 200)
      const r = (liftStage ? Math.max(45, size.y * 2.2) : Math.max(30, size.length() * 1.05)) * Math.max(1, 1.25 / aspect) // tall phone screens: step back
      controls.target.copy(centre)
      camera.position.copy(centre).add(new THREE.Vector3(r * 0.55, r * 0.75, r * 0.65))
      controls.update()
    }
    let view: 'eye' | 'follow' | 'orbit' = 'orbit'
    let s = 0, speed = 0, flying = false, held = false, arrowK = 1
    const hold = (p: boolean) => { held = p && flying; setPaused(held); if (!held) speed = 0 } // resume eases back up to speed
    const look = new THREE.Vector3(), want = new THREE.Vector3(), tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3()
    const place = (snap: boolean) => {
      const p = at(s, tmp)
      // look ahead along the route, level with the eye (so going up a lift you still look where you'll come out)
      let a = s + 6
      at(Math.min(total, a), tmp2)
      while (a < total && Math.hypot(tmp2.x - p.x, tmp2.z - p.z) < 2.5) { a += 1; at(Math.min(total, a), tmp2) }
      let dx = tmp2.x - p.x, dz = tmp2.z - p.z
      const d = Math.hypot(dx, dz)
      if (d < 0.01) { dx = look.x - camera.position.x; dz = look.z - camera.position.z }
      const k = 1 / (Math.hypot(dx, dz) || 1); dx *= k; dz *= k
      if (view === 'eye') { want.set(p.x, p.y - 0.35 + EYE, p.z); look.lerp(tmp2.set(p.x + dx * 8, want.y - 0.25, p.z + dz * 8), snap ? 1 : 0.1) }
      else { want.set(p.x - dx * 5.5, p.y + 6, p.z - dz * 5.5); look.lerp(tmp2.set(p.x + dx * 5, p.y - 0.2, p.z + dz * 5), snap ? 1 : 0.12) }
      you.position.set(p.x, p.y - 0.35, p.z)
      camera.position.lerp(want, snap ? 1 : 0.12)
      camera.lookAt(look)
    }
    const setView = (v: 'eye' | 'follow' | 'orbit') => {
      view = v; setMode(v)
      controls.enabled = v === 'orbit'
      const big = v === 'orbit' && (whole || liftStage)
      thick.visible = big; thin.visible = !big
      for (const o of scaled) o.scale.setScalar(big ? K : 1)
      for (const t of keep) { const b0 = (t.userData.base ??= t.scale.clone()) as THREE.Vector3; t.scale.set(b0.x / (big ? K : 1), b0.y / (big ? K : 1), 1) }
      arrowK = big ? K : 1
      you.visible = v !== 'eye' // at eye level you are the camera
      for (const o of above) o.visible = v !== 'follow' // the floor above would block the view from behind you
      // Overview: the see-through building replaces the ghost floors next to the stage; walking views go back to those
      if (v === 'orbit') buildShell(); else buildStages()
      for (const o of shell) o.visible = v === 'orbit'
      for (const o of fullSolid) o.visible = v !== 'orbit'
      for (const o of detail) o.visible = v === 'eye' || (v === 'follow' && !above.includes(o))
      if (v === 'orbit') { s = 0; const p0 = at(0, tmp); you.position.set(p0.x, p0.y - 0.35, p0.z) }
      if (v === 'orbit') { flying = false; hold(false); setPlaying(false); setCaption(''); camera.fov = 45; camera.updateProjectionMatrix(); orbitHome() }
      else { camera.fov = v === 'eye' ? 72 : 60; camera.updateProjectionMatrix(); place(true) }
    }
    const play = () => {
      if (view === 'orbit') setView('follow')
      s = 0; flying = true; hold(false); setPlaying(true); place(true)
    }
    api.current = { play, pause: hold, view: setView }
    const walkStage = !whole && legs[stage!].kind === 'walk'
    if (!walkStage) setView('orbit'); else { setView('follow'); setTimeout(() => { if (api.current) play() }, 700) }

    // size
    const resize = () => { const w = el.clientWidth || 300, h = el.clientHeight || 200; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix() }
    const ro = new ResizeObserver(resize); ro.observe(el); resize()

    // Label declutter in screen space. Everything competes for room, in priority order: you, then the destination,
    // then the lift or stairs you are heading for, then the rest of the signs, then room names, then landmarks.
    // Signs used to be exempt and always drawn, which is why two of them could sit on top of each other.
    const signs: THREE.Sprite[] = []
    scene.traverse(o => { if (o instanceof THREE.Sprite && o.renderOrder >= 10) signs.push(o) })
    signs.sort((a, b) => ((a.userData.pri as number) ?? 3) - ((b.userData.pri as number) ?? 3))
    const at3 = new THREE.Vector3(), size3 = new THREE.Vector3()
    // rectangle of a fixed-size sprite in normalised device coordinates [x0, y0, x1, y1]; null when outside the depth range
    const rectOf = (sp: THREE.Sprite): number[] | null => {
      sp.getWorldPosition(at3).project(camera)
      if (at3.z < -1 || at3.z > 1) return null
      sp.getWorldScale(size3)
      const w = size3.x * camera.projectionMatrix.elements[0], h = size3.y * camera.projectionMatrix.elements[5]
      const x0 = at3.x - sp.center.x * w, y0 = at3.y - sp.center.y * h
      return [x0, y0, x0 + w, y0 + h]
    }
    const declutter = () => {
      const used: number[][] = []
      const place = (sp: THREE.Sprite, always = false) => {
        const r = rectOf(sp)
        if (always) { sp.visible = !!r; if (r) used.push(r); return }
        sp.visible = !!r && !used.some(q => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1])
        if (sp.visible) used.push(r!)
      }
      for (const sp of signs) {
        if (sp.parent?.visible === false) continue
        place(sp, ((sp.userData.pri as number) ?? 3) === 0) // you are never hidden
      }
      for (const sp of roomLabels) if (sp.visible) place(sp) // room names already hidden by distance stay hidden
      for (const sp of landmarkLabels) place(sp)
    }

    // loop
    let raf = 0, last = performance.now(), phase = 0, shownCap = '', frame = 0
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1)
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      const dt = Math.min(0.05, (now - last) / 1000); last = now
      if (document.hidden) return
      phase = (phase + dt * (whole ? 9 : 3.5)) % (total / nArrows)
      for (let i = 0; i < nArrows; i++) {
        const sa = (phase + (i * total) / nArrows) % total
        at(sa, tmp); at(Math.min(total, sa + 0.5), tmp2); dir.subVectors(tmp2, tmp)
        if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0)
        q.setFromUnitVectors(up, dir.normalize()); m4.compose(tmp, q, one.setScalar(arrowK)); arrows.setMatrixAt(i, m4)
      }
      arrows.instanceMatrix.needsUpdate = true
      for (const e of ends) e.rotation.y += dt * 0.8
      const pz = ((now / 1000) % 1.6) / 1.6
      for (const r of rings) { r.scale.setScalar(1 + pz * 0.9); (r.material as THREE.MeshBasicMaterial).opacity = 0.65 * (1 - pz) }
      if (++frame % 10 === 0) for (const t of roomLabels) t.visible = view === 'orbit' || t.position.distanceTo(camera.position) < 28
      if (frame % 10 === 0) declutter()
      if (flying && held) place(false) // paused: stay put (Eye level / Follow still switch)
      else if (flying) {
        at(s, tmp); at(Math.min(total, s + 1), tmp2)
        const vertical = Math.abs(tmp2.y - tmp.y) > 0.5
        const target = vertical ? 4 : view === 'eye' ? 4.2 : 7
        speed += (target - speed) * Math.min(1, dt * 2)
        s += speed * dt
        if (whole) { const c = captions[legOf(s)] ?? ''; if (c !== shownCap) { shownCap = c; setCaption(c) } }
        if (s >= total) { s = total; flying = false; setPlaying(false); if (whole) setTimeout(() => api.current?.view('orbit'), 1200) }
        place(false)
      } else if (view === 'orbit') controls.update()
      renderer.render(scene, camera)
    }
    raf = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(raf); ro.disconnect(); controls.dispose(); api.current = null
      scene.traverse(o => { if (o instanceof THREE.Sprite) { o.material.map?.dispose(); o.material.dispose() } })
      for (const g of geos) g.dispose()
      for (const m of mats) m.dispose()
      renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove()
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="r3d" ref={host}>
      {caption && <div className="r3d-cap" aria-live="polite">{caption}</div>}
      <div className="r3d-bar" role="group" aria-label="3D view">
        {playing
          ? <button className="r3d-play" onClick={() => api.current?.pause(!paused)} aria-pressed={!paused} aria-label={paused ? 'Resume walk-through' : 'Pause walk-through'}>{paused ? '▶ Play' : '❚❚ Stop'}</button>
          : <button className="r3d-play" onClick={() => api.current?.play()}>{stage === undefined ? '▶ Walk me through' : '▶ Replay'}</button>}
        {playing && paused && <button className="r3d-restart" onClick={() => api.current?.play()} aria-label="Start the walk-through again">↺ Restart</button>}
        <div className="r3d-seg">
          <button className={mode === 'eye' ? 'on' : ''} aria-pressed={mode === 'eye'} onClick={() => api.current?.view('eye')}>Eye level</button>
          <button className={mode === 'follow' ? 'on' : ''} aria-pressed={mode === 'follow'} onClick={() => api.current?.view('follow')}>Follow</button>
          <button className={mode === 'orbit' ? 'on' : ''} aria-pressed={mode === 'orbit'} onClick={() => api.current?.view('orbit')}>Overview</button>
        </div>
      </div>
    </div>
  )
}
