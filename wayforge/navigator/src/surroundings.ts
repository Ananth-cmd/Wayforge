/*!
 * \file surroundings.ts
 * \brief Trees for the green areas around a building, shared by the map and the 3D route view
 *
 * Building.surroundings (supplied by the backend) lists the areas, roads,
 * neighbouring buildings and landmarks around the building. treesOf() places
 * trees in the areas of kind "trees" and "park": one candidate per cell of a
 * grid, offset inside the cell by a hash of the cell indices, so the result
 * is identical on every load. Candidates on the building, on a neighbouring
 * building or within CLEAR of a road are dropped. The result is cached per
 * building.
 *
 * The rendered campus has a denser planting of its own, plantingOf(), and reads
 * the main roads, junctions, bus stops, courts and gardens from here as well.
 *
 * Links: used by MapView.tsx (tree crowns on the map), Route3D.tsx (trees in
 * the 3D view), Campus3D.tsx and landmarks/roadDetails.ts; data from types.ts
 * (Site).
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 *
 * Contribution: Ananthan Elangovan 100%
 *   - Tree placement over the green areas
 *   - Planting, main roads, junctions, bus stops, courts and gardens of the 3D campus
 *
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 *
 * \date 2026-11-16
 * \copyright 2026 DigiPen Institute of Technology Singapore. All rights reserved.
 */

import type { MassBlock } from './massing'
import type { Building, Site, Vec2 } from './types'

export const inPoly = (x: number, z: number, poly: Vec2[]) => {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j]
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

const MAX_TREES = 450
const CLEAR = 3 // clearance around buildings and roads, metres
const cache = new WeakMap<Building, Vec2[]>()

// Returns a test for positions unsuitable for a tree: on the building or a neighbour, or within CLEAR of a road.
function blockedIn(b: Building, site: Site) {
  const solid = [...(b.levels[0]?.floors ?? []), ...site.buildings.map(x => x.polygon)]
  const box = solid.map(f => { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (const [x, z] of f) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z) } return [x0 - CLEAR, x1 + CLEAR, z0 - CLEAR, z1 + CLEAR] })
  const roads = site.roads.filter(r => r.kind === 'road')
  const blocked = (x: number, z: number) => {
    for (let i = 0; i < solid.length; i++) {
      const q = box[i]
      if (x < q[0] || x > q[1] || z < q[2] || z > q[3]) continue
      if (inPoly(x, z, solid[i]) || inPoly(x + CLEAR, z, solid[i]) || inPoly(x - CLEAR, z, solid[i]) || inPoly(x, z + CLEAR, solid[i]) || inPoly(x, z - CLEAR, solid[i])) return true
    }
    for (const r of roads) for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1], c = r.points[i], ex = c[0] - a[0], ez = c[1] - a[1]
      const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[1]) * ez) / (ex * ex + ez * ez || 1)))
      if (Math.hypot(x - a[0] - ex * t, z - a[1] - ez * t) < r.width / 2 + CLEAR) return true
    }
    return false
  }
  return blocked
}

// Tree positions as [x, z] in level coordinates, metres. At most MAX_TREES.
export function treesOf(b: Building): Vec2[] {
  const hit = cache.get(b)
  if (hit) return hit
  const site = b.surroundings, out: Vec2[] = []
  if (site) {
    const blocked = blockedIn(b, site)
    const frac = (v: number) => v - Math.floor(v)
    for (const a of site.areas) {
      const step = a.kind === 'trees' ? 13 : a.kind === 'park' ? 17 : 0 // grid cell size, metres
      if (!step) continue
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
      for (const [x, z] of a.polygon) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z) }
      // one candidate per grid cell, offset inside the cell by a hash of the cell indices
      for (let gx = Math.floor(x0 / step); gx * step <= x1; gx++) for (let gz = Math.floor(z0 / step); gz * step <= z1; gz++) {
        const x = (gx + frac(Math.sin(gx * 127.1 + gz * 311.7) * 43758.5453) * 0.8) * step
        const z = (gz + frac(Math.sin(gx * 269.5 + gz * 183.3) * 43758.5453) * 0.8) * step
        if (out.length < MAX_TREES && inPoly(x, z, a.polygon) && !blocked(x, z)) out.push([x, z])
      }
    }
  }
  cache.set(b, out)
  return out
}

// ---- the 3D campus ----

export type Road = Site['roads'][number]
export type Segment = { road: Road; a: Vec2; b: Vec2; ux: number; uz: number; length: number; half: number; median: number }
export type Plant = { kind: 'woodland' | 'spreading' | 'young' | 'golden' | 'palm' | 'bed' | 'shrub'; x: number; z: number; y: number }
export type BusStop = { pos: Vec2; ux: number; uz: number; side: 1 | -1 } // side: which side of the direction (ux, uz) the road is on, 1 = left

export type Surface = 'grass' | 'soil' | 'lawn' | 'paving' | 'granite' | 'asphalt' | 'concrete' | 'cycle' | 'deck' | 'stone'
// One piece of the ground. `tile`: texture position of every corner, in metres along and across a strip; pieces without
// it are textured by their position on the plan.
export type GroundPiece = { poly: Vec2[]; y: number; surface: Surface; tile?: Vec2[] }

export const APRON = 4.5    // paving around every building, metres
export const FOOTPATH = 1.9 // footpath beside a cycling path, metres
export const LANE = 3.3     // approximate lane width, metres
const MAIN_ROAD = 6         // roads at least this wide have lane markings, planted verges and street lights, metres
const SHORE = 2.6           // stone edge along water, metres
const COURT = 26            // ground between buildings closer than this is paved, metres
const SOLID = 1, ROAD = 2, PAVED = 4, INNER = 8 // what covers a piece of ground; INNER: a court between buildings
const AROUND = Array.from({ length: 8 }, (_, i): Vec2 => [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)])
const TRAIL_TREES: Plant['kind'][] = ['spreading', 'spreading', 'spreading', 'woodland', 'woodland']
const SHORE_TREES: Plant['kind'][] = ['golden', 'golden', 'young', 'spreading', 'woodland']

// Width in metres and paving of pedestrian streets that OpenStreetMap lists as plain paths. The boulevard is measured
// between the buildings; the trail follows an old road; the paths along the water are as wide as a lane and a half.
const STREETS: Record<string, { width: number; surface: Surface }> = {
  'Campus Boulevard': { width: 22, surface: 'granite' },
  'Punggol Heritage Trail': { width: 7, surface: 'asphalt' },
  'Punggol Promenade Nature Walk': { width: 5.5, surface: 'asphalt' },
  'Punggol Promenade Punggol Point Walk': { width: 5.5, surface: 'asphalt' },
  'Coney Island Park Connector': { width: 5.5, surface: 'asphalt' },
}
export const widthOf = (r: Road) => STREETS[r.name]?.width ?? r.width

// Courts and gardens that the map data lacks, estimated from published photos: the lawn, timber deck and planting beds
// between E3 and E5, the paved square by the water, and the lawn beside W3. Outlines in metres from the south-west corner
// of a block. They belong to the campus along Campus Boulevard; later pieces lie on top of earlier ones.
const GROUNDS: { block: string; kind: 'court' | 'garden' | 'walk' | 'lawn' | 'deck'; polygon: Vec2[] }[] = [
  { block: 'E3', kind: 'court', polygon: [[-51, -29], [-38, -1], [-40, 10], [0, 10], [0, 1], [70, 1], [70, 52], [84, 48], [90, 42], [94, 33], [102, 30], [115, 29], [124, 25], [132, 6], [132, -4], [121, -5], [105, -9], [109, -27], [75, -34], [73, -45], [0, -73], [4, -58]] },
  { block: 'E3', kind: 'court', polygon: [[154.6, -72], [140, -14], [129, 48], [137.6, 48], [148.8, -14], [159.2, -72]] },
  { block: 'E3', kind: 'garden', polygon: [[14, -36], [33, -30], [54, -25], [70, -21], [72, -24], [54, -28.5], [33, -33.5], [14, -39.5]] },
  { block: 'E3', kind: 'garden', polygon: [[17, -45], [33, -39], [54, -33.5], [72, -29], [73, -35], [29, -55.5], [18, -50.5]] },
  { block: 'E3', kind: 'garden', polygon: [[76, 18], [85, 15], [90, 22], [86, 34], [77, 38], [74, 28]] },
  { block: 'E3', kind: 'garden', polygon: [[98, 10], [114, 9.5], [120, 15], [112, 22], [100, 21]] },
  { block: 'E3', kind: 'garden', polygon: [[133, -60], [146, -58], [134, -8], [125, -7]] },
  { block: 'E3', kind: 'garden', polygon: [[82, -76], [131, -67], [143, -87], [101, -98]] },
  { block: 'E3', kind: 'lawn', polygon: [[12, -1.5], [69, -1.5], [70, -21], [54, -25], [33, -30], [14, -36]] },
  { block: 'E3', kind: 'deck', polygon: [[2, -42], [14, -39.5], [33, -33.5], [54, -28.5], [72, -24], [72, -29], [54, -33.5], [33, -39], [15, -45], [2, -47]] },
  { block: 'W3', kind: 'garden', polygon: [[93, 144], [81, 160], [51, 165], [27, 156], [20, 128], [29, 100], [55, 90], [81, 98], [94, 120]] },
  { block: 'W3', kind: 'walk', polygon: [[86, 143], [74.5, 154.5], [52.5, 158.7], [34.7, 149.7], [28.2, 127.7], [37.2, 105.8], [57, 97], [76.5, 105.8], [87.7, 123.7]] },
  { block: 'W3', kind: 'lawn', polygon: [[83, 142], [73, 152], [53, 156], [37, 148], [31, 128], [39, 108], [57, 100], [75, 108], [85, 124]] },
]
const PIECE: Record<string, Surface> = { court: 'paving', garden: 'soil', walk: 'concrete', lawn: 'lawn', deck: 'deck' }

// Outline with its corners rounded; the curve starts at most r metres from the corner.
function rounded(poly: Vec2[], r: number): Vec2[] {
  return poly.flatMap((p, i) => {
    const [a, b] = [poly[(i + poly.length - 1) % poly.length], poly[(i + 1) % poly.length]].map((q): Vec2 => {
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, d = Math.min(r, len * 0.45) / len
      return [p[0] + (q[0] - p[0]) * d, p[1] + (q[1] - p[1]) * d]
    })
    return [0, 1 / 3, 2 / 3, 1].map((t): Vec2 => [0, 1].map(k => a[k] * (1 - t) ** 2 + 2 * p[k] * t * (1 - t) + b[k] * t * t) as Vec2)
  })
}

// The surroundings with their courts and gardens: named courts and plazas that the map lists as grass are gardens, and
// the pieces of GROUNDS are added for the blocks that are present.
export function withGrounds(site: Site, mass: MassBlock[]): Site {
  const areas = site.areas.map(a => (a.kind === 'grass' && /court|plaza|garden/i.test(a.name) ? { ...a, kind: 'garden' } : a))
  if (site.roads.some(r => r.name === 'Campus Boulevard')) for (const g of GROUNDS) {
    const block = mass.find(m => m.name.toUpperCase() === g.block)
    if (!block) continue
    const polygon = g.polygon.map(([x, z]): Vec2 => [block.box[0] + x, block.box[2] + z])
    areas.push({ kind: g.kind, name: '', polygon: g.kind === 'court' ? polygon : rounded(polygon, 6) })
  }
  return { ...site, areas }
}

const frac = (v: number) => v - Math.floor(v)
// Repeatable random number from 0 to 1 for a position.
export const hash = (x: number, z: number, salt = 0) => frac(Math.sin(x * 127.1 + z * 311.7 + salt * 74.7) * 43758.5453)

// Smooth random value from 0 to 1 that changes over about one unit of x and z.
function noise(x: number, z: number) {
  const i = Math.floor(x), j = Math.floor(z), u = frac(x) ** 2 * (3 - 2 * frac(x)), v = frac(z) ** 2 * (3 - 2 * frac(z))
  return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v
}

// Point where the lines a-b and c-d meet, with `slack` metres allowed past their ends. null when they do not.
export function meet(a: Vec2, b: Vec2, c: Vec2, d: Vec2, slack = 0): Vec2 | null {
  const px = b[0] - a[0], pz = b[1] - a[1], qx = d[0] - c[0], qz = d[1] - c[1], det = px * qz - pz * qx
  if (Math.abs(det) < 1e-9) return null
  const t = ((c[0] - a[0]) * qz - (c[1] - a[1]) * qx) / det, u = ((c[0] - a[0]) * pz - (c[1] - a[1]) * px) / det
  const st = slack / Math.hypot(px, pz), su = slack / Math.hypot(qx, qz)
  return t < -st || t > 1 + st || u < -su || u > 1 + su ? null : [a[0] + px * t, a[1] + pz * t]
}

// The line `d` metres to the left of a path (to the right when negative), with mitred corners.
export function offsetLine(points: Vec2[], d: number): Vec2[] {
  const left = (a?: Vec2, b?: Vec2): Vec2 | null => {
    const len = a && b ? Math.hypot(b[0] - a[0], b[1] - a[1]) : 0
    return a && b && len > 0.001 ? [-(b[1] - a[1]) / len, (b[0] - a[0]) / len] : null
  }
  return points.map((p, i) => {
    const before = left(points[i - 1], p), after = left(p, points[i + 1]), n0 = before ?? after, n1 = after ?? before
    if (!n0 || !n1) return p
    const nx = n0[0] + n1[0], nz = n0[1] + n1[1], k = (2 * d) / Math.max(0.6, nx * nx + nz * nz)
    return [p[0] + nx * k, p[1] + nz * k]
  })
}

// Side of a path that faces away from the nearest main road, along most of its length: 1 left, -1 right.
export function farSide(points: Vec2[], roads: Segment[]): 1 | -1 {
  let vote = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2
    let best = 30, side = 0
    for (const s of roads) {
      const t = Math.max(0, Math.min(s.length, (mx - s.a[0]) * s.ux + (mz - s.a[1]) * s.uz))
      const dx = s.a[0] + s.ux * t - mx, dz = s.a[1] + s.uz * t - mz, d = Math.hypot(dx, dz)
      if (d < best) { best = d; side = Math.sign((b[0] - a[0]) * dz - (b[1] - a[1]) * dx) }
    }
    vote -= side * Math.hypot(b[0] - a[0], b[1] - a[1])
  }
  return vote < 0 ? -1 : 1
}

// The straight pieces of a road or path.
export function segmentsOf(road: Road): Segment[] {
  return road.points.slice(1).flatMap((b, i) => {
    const a = road.points[i], length = Math.hypot(b[0] - a[0], b[1] - a[1])
    return length > 0.05 ? [{ road, a, b, ux: (b[0] - a[0]) / length, uz: (b[1] - a[1]) / length, length, half: widthOf(road) / 2, median: 0 }] : []
  })
}

// The edges of the water inside the site, with the land on the left.
export function shoreOf(site: Site): Segment[] {
  const [x0, z0, x1, z1] = site.bounds, onEdge = (p: Vec2) => p[0] <= x0 + 1 || p[0] >= x1 - 1 || p[1] <= z0 + 1 || p[1] >= z1 - 1
  return site.areas.filter(a => a.kind === 'water').flatMap(a => a.polygon.flatMap((p, i) => {
    const q = a.polygon[(i + 1) % a.polygon.length], len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1
    if (onEdge(p) && onEdge(q)) return []
    const waterLeft = inPoly((p[0] + q[0]) / 2 - ((q[1] - p[1]) / len) * 2, (p[1] + q[1]) / 2 + ((q[0] - p[0]) / len) * 2, a.polygon)
    return segmentsOf({ kind: 'shore', name: '', width: 0, points: waterLeft ? [q, p] : [p, q] })
  }))
}

// Every straight piece of the main roads. `median` is the distance to the centre line of the carriageway that runs the
// other way, positive on the left of a-b and negative on the right; 0 when the road has no second carriageway.
export function carriageways(site: Site): Segment[] {
  const out = site.roads.filter(r => r.kind === 'road' && r.width >= MAIN_ROAD && !r.bridge).flatMap(segmentsOf)
  for (const s of out) {
    const mx = (s.a[0] + s.b[0]) / 2, mz = (s.a[1] + s.b[1]) / 2
    for (const o of out) {
      if (o.road === s.road || s.ux * o.ux + s.uz * o.uz > -0.8) continue
      const t = (mx - o.a[0]) * o.ux + (mz - o.a[1]) * o.uz
      if (t < -2 || t > o.length + 2) continue
      const d = (o.a[0] + o.ux * t - mx) * -s.uz + (o.a[1] + o.uz * t - mz) * s.ux
      if (Math.abs(d) > s.half + o.half && Math.abs(d) < 45 && (!s.median || Math.abs(d) < Math.abs(s.median))) s.median = d
    }
  }
  return out
}

// Points where main roads cross each other. Slip roads join at a small angle and are not counted.
export function junctionsOf(roads: Segment[]): Vec2[] {
  const out: Vec2[] = []
  roads.forEach((s, i) => {
    for (const o of roads.slice(i + 1)) {
      if (o.road === s.road || Math.abs(s.ux * o.uz - s.uz * o.ux) < 0.6) continue
      const p = meet(s.a, s.b, o.a, o.b, 0.5)
      if (p && !out.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < 2)) out.push(p)
    }
  })
  return out
}

// Junctions with four or more crossings close together: two roads with separate carriageways. The crossings of each are
// listed around its centre.
export function boxesOf(junctions: Vec2[]): Vec2[][] {
  const left = [...junctions], out: Vec2[][] = []
  while (left.length) {
    const group = [left.pop()!]
    for (const p of group) for (let i = left.length - 1; i >= 0; i--) if (Math.hypot(left[i][0] - p[0], left[i][1] - p[1]) < 26) group.push(...left.splice(i, 1))
    if (group.length < 4) continue
    const cx = group.reduce((a, p) => a + p[0], 0) / group.length, cz = group.reduce((a, p) => a + p[1], 0) / group.length
    out.push(group.sort((p, q) => Math.atan2(p[1] - cz, p[0] - cx) - Math.atan2(q[1] - cz, q[0] - cx)))
  }
  return out
}

// Rounded corner between two roads that meet at p: the area between the kerbs and a curve. `u`, `v`: directions of the
// roads away from p; `hu`, `hv`: their half widths. The curve is points 1 to n-1. null when the roads are nearly in line.
export function cornerOf(p: Vec2, u: Vec2, v: Vec2, hu: number, hv: number, size: number): Vec2[] | null {
  const sin = Math.abs(u[0] * v[1] - u[1] * v[0]), cos = u[0] * v[0] + u[1] * v[1]
  if (sin < 0.45) return null
  const cut = Math.min(size, size * sin / (1 + cos)) // sharp corners get a shorter curve
  const at = (a: number, b: number): Vec2 => [p[0] + u[0] * a + v[0] * b, p[1] + u[1] * a + v[1] * b]
  const cu = hv / sin, cv = hu / sin, out = [at(cu, cv)]
  for (let i = 0; i <= 5; i++) { const q = i / 5; out.push(at(cu + cut * (1 - q) * (1 - q), cv + cut * q * q)) }
  return out
}

// The rounded corners of all road crossings, with the width of the narrower road. Corners inside a yellow box are left out.
export function cornersOf(site: Site, boxes: Vec2[][]): { corner: Vec2[]; width: number }[] {
  type End = { road: Road; to: Vec2 }
  const at = new Map<string, { p: Vec2; ends: End[] }>(), out: { corner: Vec2[]; width: number }[] = []
  for (const road of site.roads) if (road.kind === 'road' && !road.bridge) road.points.forEach((p, i) => {
    const key = `${p[0].toFixed(1)},${p[1].toFixed(1)}`, here = at.get(key) ?? { p, ends: [] }
    at.set(key, here)
    for (const q of [road.points[i - 1], road.points[i + 1]]) {
      const len = q ? Math.hypot(q[0] - p[0], q[1] - p[1]) : 0
      if (q && len > 0.5) here.ends.push({ road, to: [(q[0] - p[0]) / len, (q[1] - p[1]) / len] })
    }
  })
  for (const { p, ends } of at.values()) ends.forEach((e, i) => {
    for (const o of ends.slice(i + 1)) {
      if (o.road === e.road) continue
      const width = Math.min(e.road.width, o.road.width)
      const corner = cornerOf(p, e.to, o.to, e.road.width / 2, o.road.width / 2, width < MAIN_ROAD ? 4.5 : 7)
      if (corner && !boxes.some(b => corner.filter(c => inPoly(c[0], c[1], b)).length > 1)) out.push({ corner, width })
    }
  })
  return out
}

/**
 * The ground of the 3D campus as flat pieces, each with its height and surface: grass by default, courts and gardens,
 * paving around the buildings, plazas, streets, footpaths, cycling tracks and roads. Later pieces of a kind lie a
 * little higher, so pieces that overlap never share a height. Streets come after the footpaths and cover their ends.
 */
export function groundPieces(site: Site, footprints: Vec2[][]): GroundPiece[] {
  const out: GroundPiece[] = [], roads = carriageways(site), [x0, z0, x1, z1] = site.bounds
  const step = Math.min(0.001, 0.06 / Math.max(1, site.roads.length))
  const add = (poly: Vec2[], y: number, surface: Surface, tile?: Vec2[]) => { out.push({ poly, y, surface, tile }) }
  const round = (c: Vec2, r: number, y: number, surface: Surface) => add(Array.from({ length: 12 }, (_, i): Vec2 => [c[0] + Math.cos((i * Math.PI) / 6) * r, c[1] + Math.sin((i * Math.PI) / 6) * r]), y, surface)
  // the part of a line between d0 and d1 metres to its left; `scale` stretches the texture across the strip
  const strip = (points: Vec2[], d0: number, d1: number, y: number, surface: Surface, scale = 1) => {
    const a = offsetLine(points, d0), b = offsetLine(points, d1), s = (d1 - d0) * scale
    let t = 0
    for (let i = 1; i < points.length; i++) {
      const len = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])
      if (len > 0.01) add([a[i - 1], a[i], b[i], b[i - 1]], y, surface, [[t, 0], [t + len, 0], [t + len, s], [t, s]])
      t += len
    }
  }
  add([[x0, z0], [x1, z0], [x1, z1], [x0, z1]], -0.34, 'grass')
  // Courts and gardens lie between -0.33 and -0.27, up to 3 mm apart: in the small picture of the whole site, layers
  // closer than that are not told apart.
  const pieces = site.areas.filter(a => PIECE[a.kind])
  pieces.forEach((a, i) => add(a.polygon, -0.33 + i * Math.min(0.003, 0.06 / pieces.length), PIECE[a.kind]))
  site.areas.forEach((a, i) => {
    if (a.kind === 'plaza') add(a.polygon, -0.25 + i * step, 'granite')
    if (a.kind === 'water') a.polygon.forEach((p, k) => { strip([p, a.polygon[(k + 1) % a.polygon.length]], -SHORE, SHORE, -0.265, 'stone'); round(p, SHORE, -0.266, 'stone') })
  })
  for (const c of courtsOf(footprints)) add(c, -0.335, 'paving')
  for (const f of footprints) f.forEach((p, i) => { strip([p, f[(i + 1) % f.length]], -APRON, APRON, -0.26, 'paving'); round(p, APRON, -0.261, 'paving') })
  const ordered = [...site.roads].sort((a, b) => Number(a.name in STREETS) - Number(b.name in STREETS))
  ordered.forEach((r, i) => {
    if (!segmentsOf(r).length) return
    const half = widthOf(r) / 2, y = (r.kind === 'road' ? -0.17 : -0.24) + i * step, last = r.points[r.points.length - 1]
    if (r.kind === 'road') {
      const lanes = Math.max(1, Math.round(r.width / LANE))
      strip(r.points, -half, half, y, 'asphalt', (lanes * LANE) / r.width)
      round(r.points[0], half, -0.172, 'asphalt'); round(last, half, -0.172, 'asphalt')
    } else if (r.bridge) return
    else if (r.kind === 'cycle' && !r.name) {
      const side = farSide(r.points, roads)
      strip(r.points, -half, half, y, 'cycle')
      strip(r.points, side * half, side * (half + FOOTPATH), -0.242, 'concrete')
      round(r.points[0], half, y, 'cycle'); round(last, half, y, 'cycle')
    } else {
      const surface = STREETS[r.name]?.surface ?? 'concrete'
      strip(r.points, -half, half, half > 5 ? -0.248 : y, surface)
      if (half < 5) { round(r.points[0], half, -0.241, surface); round(last, half, -0.241, surface) }
    }
  })
  const boxes = boxesOf(junctionsOf(roads))
  for (const { corner } of cornersOf(site, boxes)) add(corner, -0.171, 'asphalt')
  for (const box of boxes) add(box, -0.171, 'asphalt')
  return out
}

// Bus stops beside a main road, moved to the kerb. Stops inside a building (an interchange) are left out.
export function busStopsOf(site: Site, roads: Segment[], footprints: Vec2[][]): BusStop[] {
  const out: BusStop[] = []
  for (const m of site.landmarks) {
    if (m.kind !== 'bus' || footprints.some(f => inPoly(m.pos[0], m.pos[1], f))) continue
    let best = 20
    let stop: BusStop | null = null
    for (const s of roads) {
      const t = (m.pos[0] - s.a[0]) * s.ux + (m.pos[1] - s.a[1]) * s.uz, d = (m.pos[1] - s.a[1]) * s.ux - (m.pos[0] - s.a[0]) * s.uz
      if (t < 0 || t > s.length || Math.abs(d) >= best || Math.abs(d) < s.half) continue
      best = Math.abs(d)
      const off = Math.sign(d) * (s.half + 2.6)
      stop = { pos: [s.a[0] + s.ux * t - s.uz * off, s.a[1] + s.uz * t + s.ux * off], ux: s.ux, uz: s.uz, side: d > 0 ? -1 : 1 }
    }
    if (stop && !out.some(o => Math.hypot(o.pos[0] - stop.pos[0], o.pos[1] - stop.pos[1]) < 15)) out.push(stop)
  }
  return out
}

// Paved courts: the ground between two buildings that face each other less than COURT metres apart. The result is cached
// for the outlines it was made from.
const courtCache = new WeakMap<Vec2[][], Vec2[][]>()
export function courtsOf(footprints: Vec2[][]): Vec2[][] {
  const hit = courtCache.get(footprints)
  if (hit) return hit
  const out: Vec2[][] = []
  courtCache.set(footprints, out)
  const box = footprints.map(f => [Math.min(...f.map(p => p[0])), Math.min(...f.map(p => p[1])), Math.max(...f.map(p => p[0])), Math.max(...f.map(p => p[1]))])
  footprints.forEach((f, own) => {
    const outward = f.reduce((s, p, i) => { const q = f[(i + 1) % f.length]; return s + p[0] * q[1] - q[0] * p[1] }, 0) > 0 ? -1 : 1
    const others = footprints.filter((_, i) => i !== own && box[i][0] < box[own][2] + COURT && box[i][2] > box[own][0] - COURT && box[i][1] < box[own][3] + COURT && box[i][3] > box[own][1] - COURT)
    if (!others.length) return
    f.forEach((p, i) => {
      const q = f[(i + 1) % f.length], len = Math.hypot(q[0] - p[0], q[1] - p[1])
      if (len < 1) return
      const nx = (-(q[1] - p[1]) / len) * outward, nz = ((q[0] - p[0]) / len) * outward
      // distance straight out from the wall to another building; 0 when there is none within reach
      const reach = (t: number) => {
        const a: Vec2 = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t], b: Vec2 = [a[0] + nx * COURT, a[1] + nz * COURT]
        let best = 0
        for (const o of others) for (let k = 0; k < o.length; k++) {
          const hit = meet(a, b, o[k], o[(k + 1) % o.length])
          const d = hit ? Math.hypot(hit[0] - a[0], hit[1] - a[1]) : 0
          if (d && (!best || d < best)) best = d
        }
        return best
      }
      const n = Math.ceil(len / 2)
      let before = reach(0.001)
      for (let k = 1; k <= n; k++) {
        const now = reach(Math.min(0.999, k / n)), t0 = (k - 1) / n, t1 = k / n
        const at = (t: number, d: number): Vec2 => [p[0] + (q[0] - p[0]) * t + nx * d, p[1] + (q[1] - p[1]) * t + nz * d]
        if (before && now) out.push([at(t0, 0), at(t1, 0), at(t1, now), at(t0, before)])
        before = now
      }
    })
  })
  return out
}

// Lookup of what covers the ground within r metres of a point (SOLID, ROAD, PAVED and INNER flags). The shapes are
// painted into a small image, one colour channel per flag, so a lookup does not have to test every outline. `cells`:
// pixels along the longer side of the image.
function groundCover(site: Site, footprints: Vec2[][], stops: BusStop[], cells: number) {
  const [x0, z0, x1, z1] = site.bounds, cell = Math.max(0.5, Math.max(x1 - x0, z1 - z0) / cells)
  const w = Math.max(1, Math.ceil((x1 - x0) / cell)), h = Math.max(1, Math.ceil((z1 - z0) / cell))
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  const g = canvas.getContext('2d', { willReadFrequently: true })
  if (!g) return () => SOLID
  g.setTransform(1 / cell, 0, 0, 1 / cell, -x0 / cell, -z0 / cell)
  g.lineJoin = 'round'
  const shape = (pts: Vec2[], fill: string, stroke = '', width = 0) => {
    g.beginPath()
    pts.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z)))
    if (fill) { g.closePath(); g.fillStyle = fill; g.fill() }
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = width; g.stroke() }
  }
  // Courts overlap each other and have gardens inside, so they are painted plainly; everything after adds its colour to
  // what is there.
  for (const c of courtsOf(footprints)) shape(c, '#008')
  for (const a of site.areas) if (a.kind === 'court' || a.kind === 'garden') shape(a.polygon, a.kind === 'court' ? '#008' : '#000')
  g.globalCompositeOperation = 'lighter'
  for (const f of footprints) shape(f, '#f00', '#00f', APRON * 2)
  for (const a of site.areas) if (['water', 'plaza', 'walk', 'lawn', 'deck'].includes(a.kind)) shape(a.polygon, a.kind === 'water' ? '#f00' : '#00f')
  for (const r of site.roads) {
    if (r.kind === 'road') shape(r.points, '', '#0f0', r.width + 0.8)
    else shape(r.points, '', '#00f', widthOf(r) + (r.kind === 'cycle' ? FOOTPATH * 2 : 0))
  }
  for (const s of stops) shape([[s.pos[0] - s.ux * 8, s.pos[1] - s.uz * 8], [s.pos[0] + s.ux * 8, s.pos[1] + s.uz * 8]], '', '#00f', 5)
  const data = g.getImageData(0, 0, w, h).data
  const at = (x: number, z: number) => {
    const i = Math.floor((x - x0) / cell), j = Math.floor((z - z0) / cell)
    if (i < 0 || j < 0 || i >= w || j >= h) return SOLID
    const k = (j * w + i) * 4
    return (data[k] ? SOLID : 0) | (data[k + 1] ? ROAD : 0) | (data[k + 2] > 200 ? PAVED : data[k + 2] ? INNER : 0)
  }
  return (x: number, z: number, r: number) => {
    let flags = at(x, z)
    for (const [dx, dz] of AROUND) flags |= at(x + dx * r, z + dz * r)
    return flags
  }
}

/**
 * Planting of the 3D campus: closed canopy in the woods, groups of trees and undergrowth in the parks, dense beds in the
 * gardens and beside the footpaths, shrubs, palms and trees along the main roads, large trees along the named paths and
 * the shore, and young trees around the buildings. Positions follow from the map data alone, so they are the same on
 * every load. `footprints` are the ground outlines of all buildings; `spacing` above 1 thins the planting out for phones.
 */
export function plantingOf(site: Site, footprints: Vec2[][], spacing = 1): Plant[] {
  const out: Plant[] = [], courts = new Set<string>(), roads = carriageways(site), junctions = junctionsOf(roads)
  const cover = groundCover(site, footprints, busStopsOf(site, roads, footprints), 1400 / spacing)
  const plant = (kind: Plant['kind'], x: number, z: number, y = 0) => { out.push({ kind, x, z, y }) }
  // small tree with shrubs around its foot, in the paving of a court
  const planter = (x: number, z: number) => {
    plant(hash(x, z, 14) < 0.8 ? 'young' : 'palm', x, z)
    for (let k = 0; k < 3; k++) plant('shrub', x + Math.cos(k * 2.1) * 1.1, z + Math.sin(k * 2.1) * 1.1)
  }
  // calls `at` once per cell of a grid over a polygon, with a position inside the cell
  const scatter = (poly: Vec2[], step: number, at: (x: number, z: number) => void) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const [x, z] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z) }
    for (let i = Math.floor(x0 / step); i * step <= x1; i++) for (let j = Math.floor(z0 / step); j * step <= z1; j++) {
      const x = (i + hash(i, j, 1) * 0.8) * step, z = (j + hash(i, j, 2) * 0.8) * step
      if (inPoly(x, z, poly)) at(x, z)
    }
  }
  // calls `at` every `step` metres along a line, with the position `off` metres to its left
  const along = (a: Vec2, b: Vec2, step: number, off: number, at: (x: number, z: number) => void) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len
    for (let t = step / 2; t < len; t += step) at(a[0] + ux * t - uz * off, a[1] + uz * t + ux * off)
  }

  for (const a of site.areas) {
    if (a.kind === 'trees') scatter(a.polygon, 7.4 * spacing, (x, z) => { if (!cover(x, z, 3)) plant('woodland', x, z) })
    if (a.kind === 'park') {
      scatter(a.polygon, 9 * spacing, (x, z) => {
        if (noise(x / 30, z / 30) > 0.34 && !cover(x, z, 2) && !(cover(x, z, 5) & SOLID)) plant(hash(x, z) < 0.55 ? 'woodland' : 'spreading', x, z)
      })
      scatter(a.polygon, 3.6 * spacing, (x, z) => { if (noise(x / 12 + 40, z / 12) > 0.56 && !cover(x, z, 1)) plant('bed', x, z) })
    }
    if (a.kind === 'court') scatter(a.polygon, 10 * spacing, (x, z) => { if (hash(x, z, 20) < 0.45 && cover(x, z, 1.5) === INNER) planter(x, z) })
    if (a.kind === 'garden') {
      const size = Math.abs(a.polygon.reduce((s, p, i) => { const q = a.polygon[(i + 1) % a.polygon.length]; return s + p[0] * q[1] - q[0] * p[1] }, 0)) / 2
      scatter(a.polygon, 2.3 * spacing, (x, z) => { if (!cover(x, z, 0.5)) plant('bed', x, z) })
      scatter(a.polygon, 6.5 * spacing, (x, z) => {
        const r = hash(x, z, 17)
        if (r < 0.85 && !cover(x, z, 1)) plant(r < 0.4 ? 'young' : r < 0.5 ? 'golden' : r < 0.58 ? 'palm' : size > 700 ? 'spreading' : 'young', x, z)
      })
    }
  }

  for (const s of roads) for (const side of [1, -1]) {
    const median = s.median * side > 0, room = median ? Math.abs(s.median) / 2 - s.half : 5.5
    const open = (x: number, z: number, r: number) => junctions.every(j => Math.hypot(j[0] - x, j[1] - z) > r)
    for (let d = 1.5; d < room; d += 1.6 * spacing) along(s.a, s.b, 1.9 * spacing, side * (s.half + d), (x, z) => {
      if (open(x, z, 30) && !cover(x, z, 0.9)) plant('shrub', x + hash(x, z, 3) * 0.8 - 0.4, z + hash(x, z, 4) * 0.8 - 0.4)
    })
    along(s.a, s.b, (median ? 7 : 9.5) * spacing, side * (s.half + (median ? Math.max(1.4, room - 0.6) : 3.6)), (x, z) => {
      const r = hash(x, z, 5)
      if (!open(x, z, median ? 26 : 18) || cover(x, z, 0.7) || cover(x, z, 4) & SOLID) return
      plant(median ? (r < 0.7 ? 'young' : 'palm') : r < 0.5 ? 'spreading' : r < 0.85 ? 'young' : 'palm', x, z)
    })
  }

  // planting beds and young trees beside footpaths and service roads
  for (const r of site.roads) if (!r.name && !r.bridge && (r.kind === 'path' || (r.kind === 'road' && r.width < MAIN_ROAD))) for (let i = 1; i < r.points.length; i++) for (const side of [1, -1]) {
    const edge = r.width / 2, [a, b] = [r.points[i - 1], r.points[i]]
    along(a, b, 2.6 * spacing, side * (edge + 2), (x, z) => { if (noise(x / 10 + 70, z / 10) > 0.46 && !cover(x, z, 1)) plant('bed', x + hash(x, z, 18) - 0.5, z + hash(x, z, 19) - 0.5) })
    along(a, b, 8 * spacing, side * (edge + 3), (x, z) => { if (hash(x, z, 15) < 0.45 && !cover(x, z, 1)) plant(hash(x, z, 16) < 0.85 ? 'young' : 'golden', x, z) })
  }

  // named paths outside the streets: park connectors and trails
  for (const r of site.roads) if (r.kind !== 'road' && r.name && !r.bridge && widthOf(r) < 12) for (let i = 1; i < r.points.length; i++) for (const side of [1, -1]) {
    const edge = widthOf(r) / 2 + (r.kind === 'cycle' ? FOOTPATH : 0)
    along(r.points[i - 1], r.points[i], 9.5 * spacing, side * (edge + 4), (x, z) => {
      const px = x + hash(x, z, 10) * 5 - 2.5, pz = z + hash(x, z, 11) * 6 - 3
      if (hash(x, z, 12) < 0.85 && !(cover(px, pz, 0.8) & ~INNER) && !(cover(px, pz, 5) & SOLID)) plant((r.kind === 'cycle' ? SHORE_TREES : TRAIL_TREES)[Math.floor(hash(x, z, 13) * 5)], px, pz)
    })
  }

  for (const { a, b } of shoreOf(site)) {
    for (const d of [4, 5.8]) along(a, b, 2.1 * spacing, d, (x, z) => { if (!cover(x, z, 0.8)) plant('shrub', x, z) })
    along(a, b, 8.5 * spacing, 6.5, (x, z) => { if (hash(x, z, 6) < 0.75 && !cover(x, z, 1.5)) plant('woodland', x, z) })
  }

  for (const f of footprints) {
    const out = f.reduce((s, p, i) => { const q = f[(i + 1) % f.length]; return s + p[0] * q[1] - q[0] * p[1] }, 0) > 0 ? -1 : 1
    f.forEach((p, i) => {
      const q = f[(i + 1) % f.length]
      if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 8) return
      along(p, q, 1.8 * spacing, out * (APRON + 1.4), (x, z) => { if (noise(x / 9, z / 9) > 0.35 && !cover(x, z, 0.7)) plant('shrub', x, z) })
      along(p, q, 8 * spacing, out * (APRON + 2), (x, z) => { if (hash(x, z, 7) < 0.75 && !cover(x, z, 1)) plant(hash(x, z, 8) < 0.75 ? 'young' : 'palm', x, z) })
    })
  }

  // courts between buildings: young trees in rows
  for (const c of courtsOf(footprints)) {
    const x = (c[0][0] + c[2][0]) / 2, z = (c[0][1] + c[2][1]) / 2, i = Math.floor(x / 9), j = Math.floor(z / 9)
    const px = (i + 0.5) * 9, pz = (j + 0.5) * 9
    if (courts.has(`${i},${j}`) || cover(px, pz, 1.5) !== INNER || hash(i, j, 20) > 0.6) continue
    courts.add(`${i},${j}`)
    planter(px, pz)
  }

  // open grass: a few single trees
  const [x0, z0, x1, z1] = site.bounds
  const mapped = site.areas.filter(a => a.kind !== 'grass').map(a => a.polygon)
  scatter([[x0, z0], [x1, z0], [x1, z1], [x0, z1]], 21 * spacing, (x, z) => {
    if (hash(x, z, 9) < 0.45 && !cover(x, z, 3) && !(cover(x, z, 7) & SOLID) && !mapped.some(m => inPoly(x, z, m))) plant(hash(x, z) < 0.6 ? 'spreading' : 'young', x, z)
  })
  return out
}
