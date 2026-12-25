/*!
 * \file roadDetails.ts
 * \brief Kerbs, road markings and street furniture of the campus exterior.
 * Everything is derived from the road centre lines and widths of the map data,
 * in metres: lane lines from the width, stop lines and crossings where a path
 * crosses a road, the yellow box from the junctions, street lights, lamp posts
 * and benches at a fixed spacing, a railing where a path follows the water. The
 * pattern follows Singapore road markings, with traffic on the left; positions
 * are illustrative, not surveyed.
 * AI declaration: ChatGPT assisted with implementation and comments. Claude
 * Opus was used as a support tool for debugging and build infrastructure.
 */
import * as THREE from 'three'
import { LANE, boxesOf, busStopsOf, carriageways, cornersOf, inPoly, junctionsOf, meet, offsetLine, segmentsOf, shoreOf, widthOf } from '../surroundings'
import type { Road, Segment } from '../surroundings'
import type { Site, Vec2 } from '../types'

type Own = <T extends { dispose: () => void }>(resource: T) => T
type Strip = { corners: [Vec2, Vec2, Vec2, Vec2]; y: number; colour: string; blocks?: number } // blocks: length of a black and white kerb, metres
type Line = Segment & { id: number }
type Box = { x: number; y: number; z: number; w: number; h: number; d: number; yaw: number; colour: string }

const WHITE = '#eceee9', YELLOW = '#ecc040', KERB = '#cfcec7', RED = '#ab4f50', POST = '#45494c', RAIL = '#747b7f', BENCH = '#93714f'
const KERB_WIDTH = 0.34, KERB_BLOCK = 1.2 // metres; a block is one black or one white piece
const DASH = 2.5, DASH_EVERY = 7.5        // lane lines, metres
const LAMP_EVERY = 34, LAMP_HEIGHT = 10   // street lights, metres
const POST_EVERY = 22, POST_HEIGHT = 4.2  // lamp posts beside paths, metres
const Y_KERB = -0.075, Y_MARK = -0.07

function distanceToSegment(x: number, z: number, s: Segment): number {
  const t = Math.max(0, Math.min(s.length, (x - s.a[0]) * s.ux + (z - s.a[1]) * s.uz))
  const dx = x - s.a[0] - t * s.ux, dz = z - s.a[1] - t * s.uz
  return Math.sqrt(dx * dx + dz * dz)
}

// Paths by the water are cycling paths with a name.
const byWater = (r: Road) => r.kind === 'cycle' && !!r.name && !r.bridge

// Point `t` metres along a road and `d` metres to its left.
const along = (s: Segment, t: number, d: number): Vec2 => [s.a[0] + s.ux * t - s.uz * d, s.a[1] + s.uz * t + s.ux * d]

/** Kerbs and markings as flat strips. Plan geometry only, independent of the renderer. */
export function roadMarkings(site: Site): { strips: Strip[]; signals: { pos: Vec2; ux: number; uz: number }[] } {
  const strips: Strip[] = [], signals: { pos: Vec2; ux: number; uz: number }[] = []
  const all: Line[] = site.roads.flatMap((road, id) => (road.kind === 'road' && !road.bridge ? segmentsOf(road).map(s => ({ ...s, id })) : []))
  const main = carriageways(site), junctions = junctionsOf(main), boxes = boxesOf(junctions)
  const medians = new Map(main.map(s => [s.a, s.median]))
  const strip = (s: Segment, t0: number, t1: number, d0: number, d1: number, y: number, colour: string, blocks?: number) =>
    strips.push({ corners: [along(s, t0, d0), along(s, t1, d0), along(s, t1, d1), along(s, t0, d1)], y, colour, blocks })
  // line of a given width between two points
  const line = (a: Vec2, b: Vec2, width: number, colour: string) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = (-(b[1] - a[1]) / len) * width / 2, nz = ((b[0] - a[0]) / len) * width / 2
    strips.push({ corners: [[a[0] + nx, a[1] + nz], [b[0] + nx, b[1] + nz], [b[0] - nx, b[1] - nz], [a[0] - nx, a[1] - nz]], y: Y_MARK, colour })
  }
  const curved: [number, number][] = []
  for (const { corner, width } of cornersOf(site, boxes)) {
    for (let i = 2; i < corner.length; i++) {
      const [a, b] = [corner[i - 1], corner[i]], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = -(b[1] - a[1]) / len * KERB_WIDTH / 2, nz = (b[0] - a[0]) / len * KERB_WIDTH / 2
      if (all.some(o => distanceToSegment((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, o) < o.half - 0.1)) continue // on another road
      strips.push({ corners: [[a[0] + nx, a[1] + nz], [b[0] + nx, b[1] + nz], [b[0] - nx, b[1] - nz], [a[0] - nx, a[1] - nz]], y: Y_KERB, colour: KERB, blocks: width < 6 ? undefined : len })
    }
    curved.push(...corner.slice(1))
  }

  // ---- crossings: where a path or cycling track crosses a road ----
  type Crossing = { s: Line; t: number; signal: boolean }
  const crossings: Crossing[] = []
  for (const p of site.roads) if (p.kind !== 'road' && !p.bridge) for (let i = 1; i < p.points.length; i++) for (const s of all) {
    if (s.road.width < 6) continue
    const at = meet(p.points[i - 1], p.points[i], s.a, s.b)
    if (!at) continue
    const t = (at[0] - s.a[0]) * s.ux + (at[1] - s.a[1]) * s.uz
    if (crossings.some(c => { const q = along(c.s, c.t, 0); return c.s.id === s.id && Math.hypot(q[0] - at[0], q[1] - at[1]) < 5 })) continue
    crossings.push({ s, t, signal: s.road.width >= 7 })
  }
  // distance along the direction of travel to the next signal crossing on the same road, up to `far`
  const ahead = (s: Line, t: number, far: number) => {
    let best = far
    const p = along(s, t, 0)
    for (const c of crossings) if (c.signal && c.s.ux * s.ux + c.s.uz * s.uz > 0.8) {
      const q = along(c.s, c.t, 0), dx = q[0] - p[0], dz = q[1] - p[1], forward = dx * s.ux + dz * s.uz
      if (forward > 0 && forward < best && Math.abs(-dx * s.uz + dz * s.ux) < s.half) best = forward
    }
    return best
  }
  for (const { s, t, signal } of crossings) {
    const w = s.half - 0.35
    if (signal) {
      // two rows of dots and, before them, the stop line and an arrow in every lane
      for (const side of [-1.7, 1.7]) for (let d = -w; d < w - 0.2; d += 0.95) strip(s, t + side - 0.2, t + side + 0.2, d, d + 0.45, Y_MARK, WHITE)
      strip(s, t - 3.9, t - 3.5, -w, w, Y_MARK, WHITE)
      const lanes = Math.max(1, Math.round((s.half * 2) / LANE)), lane = (s.half * 2) / lanes
      if (t > 13) for (let i = 0; i < lanes; i++) {
        const d = -s.half + lane * (i + 0.5)
        strip(s, t - 12, t - 8.6, d - 0.12, d + 0.12, Y_MARK, WHITE)
        strips.push({ corners: [along(s, t - 8.6, d - 0.5), along(s, t - 7, d), along(s, t - 7, d), along(s, t - 8.6, d + 0.5)], y: Y_MARK, colour: WHITE })
      }
      for (const d of [s.half + 0.7, -s.half - 0.7]) signals.push({ pos: along(s, t - 3.7, d), ux: s.ux, uz: s.uz })
    } else for (let d = -w; d < w - 0.3; d += 1.05) strip(s, t - 1.7, t + 1.7, d, d + 0.55, Y_MARK, WHITE)
  }

  // ---- kerbs, edge lines and lane lines ----
  // true where a circle overlaps none of the given roads
  const clear = (near: Line[], p: Vec2, radius: number) => !near.some(o => distanceToSegment(p[0], p[1], o) < o.half + radius)
  const edges = new Map(site.roads.map(r => [r, [1, -1].map(side => offsetLine(r.points, (side * r.width) / 2))]))
  const crossed = (s: Line, t: number, reach: number) => crossings.some(c => c.s === s && Math.abs(c.t - t) < reach)
  for (const s of all) {
    if (s.half < 1.5) continue
    const wide = s.road.width >= 6, median = medians.get(s.a) ?? 0
    const near = all.filter(o => o.id !== s.id && Math.hypot(o.a[0] + o.b[0] - s.a[0] - s.b[0], o.a[1] + o.b[1] - s.a[1] - s.b[1]) / 2 < (o.length + s.length) / 2 + o.half + s.half + 1)
    const bends = curved.filter(c => distanceToSegment(c[0], c[1], s) < s.half + 1)
    const first = s.road.points.indexOf(s.a)
    for (const side of [1, -1]) {
      // the edge ends where it meets the edge of the next piece of the road, before or after the bend
      const edge = edges.get(s.road)![side > 0 ? 0 : 1], [start, end] = [edge[first], edge[first + 1]].map(p => (p[0] - s.a[0]) * s.ux + (p[1] - s.a[1]) * s.uz)
      // consecutive clear pieces are joined to one strip
      let kerbFrom = NaN, lineFrom = start, lineColour = ''
      const piece = 1.2
      for (let t = start; t <= end + piece; t += piece) {
        const inside = t < end, mid = Math.min(t + piece / 2, end), p = along(s, mid, side * s.half)
        const open = inside && clear(near, p, 0.3) && !boxes.some(b => inPoly(p[0], p[1], b)), rounded = open && bends.some(c => Math.hypot(c[0] - p[0], c[1] - p[1]) < 0.9)
        const kerb = open && !rounded && !crossed(s, mid, 2.3)
        if (kerb && Number.isNaN(kerbFrom)) kerbFrom = t
        if (!kerb && !Number.isNaN(kerbFrom)) { strip(s, kerbFrom, Math.min(t, end), side * (s.half - KERB_WIDTH / 2), side * (s.half + KERB_WIDTH / 2), Y_KERB, KERB, wide ? Math.min(t, end) - kerbFrom : undefined); kerbFrom = NaN }
        // white along the median, double yellow along the other kerb near a junction
        const colour = !wide || !open || crossed(s, mid, 4) ? '' : median * side > 0 ? WHITE : junctions.some(j => Math.hypot(j[0] - p[0], j[1] - p[1]) < 75) ? YELLOW : ''
        if (colour !== lineColour) {
          if (lineColour) for (const d of lineColour === YELLOW ? [0.45, 0.75] : [0.5]) strip(s, lineFrom, Math.min(t, end), side * (s.half - d), side * (s.half - d - 0.15), Y_MARK, lineColour)
          lineColour = colour; lineFrom = t
        }
      }
    }
    if (!wide) continue
    const lanes = Math.max(1, Math.round((s.half * 2) / LANE)), lane = (s.half * 2) / lanes
    for (let t = 0.6; t < s.length - 0.4; t += DASH_EVERY) for (let i = 1; i < lanes; i++) {
      const d = -s.half + lane * i, stop = ahead(s, t, 40), to = Math.min(s.length, stop < 40 ? t + DASH_EVERY : t + DASH)
      const m = along(s, (t + to) / 2, d)
      if (stop < 4.5 || !clear(near, m, 0.2) || crossed(s, (t + to) / 2, 3) || boxes.some(b => inPoly(m[0], m[1], b))) continue
      strip(s, t, stop < 40 ? Math.min(to, t + stop - 3.7) : to, d - 0.11, d + 0.11, Y_MARK, WHITE)
    }
  }

  // ---- red lines along both edges of the paths by the water ----
  for (const r of site.roads) if (byWater(r)) for (const side of [1, -1]) {
    const edge = widthOf(r) / 2, outer = offsetLine(r.points, side * (edge - 0.25)), inner = offsetLine(r.points, side * (edge - 0.55))
    for (let i = 1; i < r.points.length; i++) strips.push({ corners: [outer[i - 1], outer[i], inner[i], inner[i - 1]], y: Y_MARK, colour: RED })
  }

  // ---- yellow box: outline and diagonals over the crossings of a junction ----
  for (const box of boxes) {
    const cx = box.reduce((a, p) => a + p[0], 0) / box.length, cz = box.reduce((a, p) => a + p[1], 0) / box.length
    const ring = box.map(([x, z]): Vec2 => { const len = Math.hypot(x - cx, z - cz) || 1; return [x + ((x - cx) / len) * 4, z + ((z - cz) / len) * 4] })
    ring.forEach((p, i) => line(p, ring[(i + 1) % ring.length], 0.3, YELLOW))
    for (let i = 0; i + 2 < ring.length; i++) if (i < 2 || ring.length > 4) line(ring[i], ring[i + 2], 0.3, YELLOW)
  }
  return { strips, signals }
}

// Street lights, traffic lights, bus shelters, lamp posts, benches and railings as boxes. Street lights stand outside the
// kerb on the left of the traffic.
function furniture(site: Site, footprints: Vec2[][], signals: { pos: Vec2; ux: number; uz: number }[]): Box[] {
  const out: Box[] = [], main = carriageways(site), junctions = junctionsOf(main)
  const inside = (p: Vec2) => footprints.some(f => inPoly(p[0], p[1], f))
  // box standing at p, `forward` and `left` metres away from it in the direction (ux, uz)
  const box = (p: Vec2, ux: number, uz: number, forward: number, left: number, y: number, w: number, h: number, d: number, colour: string) =>
    out.push({ x: p[0] + ux * forward - uz * left, y, z: p[1] + uz * forward + ux * left, w, h, d, yaw: Math.atan2(uz, ux), colour })
  const placed: Vec2[] = []
  let since = LAMP_EVERY / 2
  for (const s of main) {
    const side = s.median > 0 ? -1 : 1
    for (let t = 0; t < s.length; t += 2, since += 2) {
      if (since < LAMP_EVERY) continue
      const p = along(s, t, side * (s.half + 0.9))
      if (inside(p) || junctions.some(j => Math.hypot(j[0] - p[0], j[1] - p[1]) < 20) || placed.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < 18) ||
        main.some(o => o.road !== s.road && distanceToSegment(p[0], p[1], o) < o.half + 0.6)) continue
      placed.push(p); since = 0
      box(p, s.ux, s.uz, 0, 0, LAMP_HEIGHT / 2, 0.2, LAMP_HEIGHT, 0.2, '#a8adb0')
      box(p, s.ux, s.uz, 0, -side * 1.1, LAMP_HEIGHT, 0.14, 0.14, 2.4, '#a8adb0')
      box(p, s.ux, s.uz, 0, -side * 2.5, LAMP_HEIGHT, 0.34, 0.12, 0.9, '#e6e8e6')
    }
  }
  // lamp posts beside the paths; benches between the path and the water
  const water = site.areas.filter(a => a.kind === 'water').map(a => a.polygon), quays = site.roads.filter(byWater).flatMap(segmentsOf)
  for (const r of site.roads) if (byWater(r) || (r.kind === 'path' && !r.bridge && widthOf(r) < 12)) {
    let walked = POST_EVERY / 2
    for (const s of segmentsOf(r)) for (let t = 0; t < s.length; t += 2, walked += 2) {
      const p = along(s, t, s.half + 0.5)
      if (walked < POST_EVERY || inside(p) || main.some(o => distanceToSegment(p[0], p[1], o) < o.half + 1)) continue
      walked = 0
      box(p, s.ux, s.uz, 0, 0, POST_HEIGHT / 2, 0.14, POST_HEIGHT, 0.14, POST)
      box(p, s.ux, s.uz, 0, -0.4, POST_HEIGHT, 0.22, 0.12, 1, POST)
      const side = [1, -1].find(k => water.some(w => inPoly(...along(s, t, k * 16), w)))
      if (side) box(along(s, t, side * (s.half + 1.5)), s.ux, s.uz, 8, 0, 0.3, 2, 0.6, 0.55, BENCH)
    }
  }
  for (const s of shoreOf(site)) for (let t = 1.5; t < s.length; t += 3) {
    const p = along(s, t, 2.8)
    if (!quays.some(o => distanceToSegment(p[0], p[1], o) < o.half + 12)) continue
    box(p, s.ux, s.uz, 0, 0, 1.05, 3, 0.09, 0.09, RAIL)
    box(p, s.ux, s.uz, 0, 0, 0.5, 0.12, 1.1, 0.12, RAIL)
  }
  for (const { pos, ux, uz } of signals) {
    box(pos, ux, uz, 0, 0, 1.8, 0.16, 3.8, 0.16, '#8d9296')
    box(pos, ux, uz, -0.12, 0, 3.4, 0.3, 1.1, 0.42, '#2b2e30')
  }
  for (const { pos, ux, uz, side } of busStopsOf(site, main, footprints)) {
    box(pos, ux, uz, 0, 0, 2.95, 13, 0.24, 3.2, '#8fa3b4')
    for (const f of [-5.6, -1.9, 1.9, 5.6]) box(pos, ux, uz, f, -side * 1.1, 1.4, 0.16, 2.9, 0.16, '#6b757d')
    box(pos, ux, uz, 0, -side * 0.7, 0.4, 7, 0.12, 0.5, '#a07a4d')
    for (let f = -6; f <= 6; f += 1.5) box(pos, ux, uz, f, side * 1.9, 0.35, 0.2, 1, 0.2, '#d9b13c')
  }
  return out
}

/** Adds the kerbs and markings as one mesh and the street furniture as one instanced mesh. */
export function addRoadDetails(scene: THREE.Scene, site: Site, footprints: Vec2[][], own: Own) {
  const { strips, signals } = roadMarkings(site), boxes = furniture(site, footprints, signals), colour = new THREE.Color()
  if (boxes.length) {
    const parts = own(new THREE.InstancedMesh(own(new THREE.BoxGeometry(1, 1, 1)), own(new THREE.MeshLambertMaterial()), boxes.length))
    const m = new THREE.Matrix4(), turn = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0)
    boxes.forEach((b, i) => {
      parts.setMatrixAt(i, m.compose(new THREE.Vector3(b.x, b.y, -b.z), turn.setFromAxisAngle(up, b.yaw), new THREE.Vector3(b.w, b.h, b.d)))
      parts.setColorAt(i, colour.set(b.colour))
    })
    parts.computeBoundingSphere()
    parts.name = 'Campus landmarks - street furniture'
    parts.castShadow = parts.receiveShadow = true
    scene.add(parts)
  }
  if (!strips.length) return
  const positions: number[] = [], normals: number[] = [], colours: number[] = [], uvs: number[] = []
  for (const { corners, y, colour: name, blocks } of strips) {
    colour.set(name)
    // the left half of the texture is plain, the right half has the kerb pattern
    const u = blocks ? 0.75 : 0.25, v = (blocks ?? 0) / (KERB_BLOCK * 2)
    const [p, q, r] = corners, up = (q[0] - p[0]) * (r[1] - p[1]) > (q[1] - p[1]) * (r[0] - p[0])
    for (const i of up ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]) {
      positions.push(corners[i][0], y, -corners[i][1])
      normals.push(0, 1, 0)
      colours.push(colour.r, colour.g, colour.b)
      uvs.push(u, i === 1 || i === 2 ? v : 0)
    }
  }
  const geometry = own(new THREE.BufferGeometry())
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  const pattern = new Uint8Array(16 * 16 * 4)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) pattern.set(x >= 8 && y >= 8 ? [52, 52, 54, 255] : [255, 255, 255, 255], (y * 16 + x) * 4)
  const map = own(new THREE.DataTexture(pattern, 16, 16))
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapT = THREE.RepeatWrapping
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  const mesh = new THREE.Mesh(geometry, own(new THREE.MeshStandardMaterial({ vertexColors: true, map, roughness: 0.95 })))
  mesh.name = 'Campus landmarks - kerbs and road markings'
  mesh.receiveShadow = true
  scene.add(mesh)
}
