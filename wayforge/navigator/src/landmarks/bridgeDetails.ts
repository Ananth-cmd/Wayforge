/*!
 * \file bridgeDetails.ts
 * \brief Raised exterior framing for the campus link bridges, and raised walkways.
 *
 * Adds visual detail using existing bridge outlines and colours, and draws the
 * paths that the map data marks as a bridge as decks on columns. This does
 * not change the floor plan, navigation graph or walkable space. Frame, deck
 * and column sizes are visual estimates, not surveyed structural dimensions.
 * AI declaration: ChatGPT assisted with the implementation and comments. Claude
 * Opus was used as a support tool for debugging and build infrastructure.
 */
import * as THREE from 'three'
import type { MassBlock } from '../massing'
import type { Site, Vec2 } from '../types'
import { hash, inPoly, offsetLine, widthOf } from '../surroundings'
import type { Plant } from '../surroundings'
import { FLOOR } from '../campusTextures'

type Own = <T extends { dispose: () => void }>(resource: T) => T
export type BridgeFrame = {
  block: string
  kind: 'post' | 'rail' | 'roof'
  position: [number, number, number]
  size: [number, number, number]
  yaw: number
}

const MIN_EDGE = 3
const END_MARGIN = 0.55
const POST_SPACING = 2.5
const POST_WIDTH = 0.17
const POST_DEPTH = 0.14
const RAIL_HEIGHT = 0.19
const RAIL_DEPTH = 0.24
const ROOF_HEIGHT = 0.22
const ROOF_DEPTH = 0.38
const EMBED = 0.025

function cleanRing(raw: Vec2[]): Vec2[] {
  const ring: Vec2[] = []
  for (const p of raw) {
    if (!p.every(Number.isFinite)) return []
    const last = ring[ring.length - 1]
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.001) ring.push(p)
  }
  if (ring.length > 1 && Math.hypot(ring[0][0] - ring[ring.length - 1][0], ring[0][1] - ring[ring.length - 1][1]) <= 0.001) ring.pop()
  return ring
}

// Calculate the frame placements without needing WebGL.
export function bridgeFramePlacements(mass: MassBlock[]): BridgeFrame[] {
  const frames: BridgeFrame[] = []
  for (const block of mass) {
    if (!/^BR/i.test(block.name)) continue
    const levels = [...block.levels].sort((a, b) => a.elev - b.elev)
    for (const [li, level] of levels.entries()) {
      const low = level.elev, high = low + level.h
      if (!Number.isFinite(low) || !Number.isFinite(high) || level.h < 0.5) continue
      for (const raw of level.rings) {
        const ring = cleanRing(raw)
        // The massing generator keeps the filled side on the left.
        // Only decorate outer rings, not internal courtyard boundaries.
        const area = ring.reduce((sum, p, i) => {
          const q = ring[(i + 1) % ring.length]
          return sum + p[0] * q[1] - q[0] * p[1]
        }, 0)
        if (ring.length < 3 || area <= 0) continue
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i], b = ring[(i + 1) % ring.length]
          const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz)
          if (len < MIN_EDGE) continue
          const ux = dx / len, uz = dz / len
          // Outward normal in plan coordinates, then flip z for Three.js.
          const nx = uz, nz = -ux
          const yaw = Math.atan2(uz, ux)
          const add = (kind: BridgeFrame['kind'], along: number, y: number, w: number, h: number, d: number) => {
            const outward = d / 2 - EMBED
            frames.push({ block: block.name, kind, yaw,
              position: [a[0] + ux * along + nx * outward, y, -(a[1] + uz * along + nz * outward)],
              size: [w, h, d] })
          }
          const span = len - 2 * END_MARGIN
          // Match the repeating glass band's height in bridgeTexture().
          // Clip against each actual storey rather than assuming a 4.5 m storey.
          for (let cycle = Math.floor(low / FLOOR); cycle * FLOOR < high; cycle++) {
            const lo = Math.max(low, cycle * FLOOR + 1)
            const hi = Math.min(high, cycle * FLOOR + 3.2)
            if (hi - lo < 0.45) continue
            const count = Math.max(1, Math.ceil(span / POST_SPACING))
            for (let j = 0; j <= count; j++) {
              add('post', END_MARGIN + span * j / count, (lo + hi) / 2, POST_WIDTH, hi - lo, POST_DEPTH)
            }
            for (const y of [lo + RAIL_HEIGHT / 2, hi - RAIL_HEIGHT / 2]) {
              add('rail', len / 2, y, span + POST_WIDTH, RAIL_HEIGHT, RAIL_DEPTH)
            }
          }
          // Raised fascia near the top of the highest bridge storey.
          // Stop short of each corner; do not span across branch openings.
          if (li === levels.length - 1) add('roof', len / 2, high - ROOF_HEIGHT / 2, span + POST_WIDTH, ROOF_HEIGHT, ROOF_DEPTH)
        }
      }
    }
  }
  return frames
}

export function addBridgeDetails(
  scene: THREE.Scene,
  mass: MassBlock[],
  bridgeColours: ReadonlyMap<string, string>,
  blockColours: Record<string, string> | undefined,
  own: Own,
) {
  const frames = bridgeFramePlacements(mass)
  if (!frames.length) return
  const geometry = own(new THREE.BoxGeometry(1, 1, 1))
  const material = own(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.72, metalness: 0.08 }))
  const mesh = new THREE.InstancedMesh(geometry, material, frames.length)
  const transform = new THREE.Matrix4(), rotation = new THREE.Quaternion()
  const axis = new THREE.Vector3(0, 1, 0), position = new THREE.Vector3(), scale = new THREE.Vector3()
  const colour = new THREE.Color()
  frames.forEach((f, i) => {
    position.set(...f.position); scale.set(...f.size)
    rotation.setFromAxisAngle(axis, f.yaw)
    transform.compose(position, rotation, scale)
    mesh.setMatrixAt(i, transform)
    colour.set(bridgeColours.get(f.block.toUpperCase()) ?? '#c9ccc6')
    const tint = blockColours?.[f.block]
    if (tint) colour.multiply(new THREE.Color(tint))
    // Darker mullions and a slightly lighter fascia retain each bridge's hue.
    if (f.kind === 'post') colour.multiplyScalar(0.72)
    else if (f.kind === 'roof') colour.lerp(new THREE.Color('#ffffff'), 0.12)
    mesh.setColorAt(i, colour)
  })
  mesh.instanceMatrix.needsUpdate = true
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  mesh.computeBoundingSphere()
  mesh.name = 'Campus landmarks - bridge frames and roof fascia'
  mesh.castShadow = true
  mesh.receiveShadow = true
  scene.add(mesh)
}

// ---- raised walkways ----

const DECK = 6           // walking surface above the ground, metres
const DECK_DEPTH = 1.5   // height of the concrete edge beam
const PARAPET_HEIGHT = 1.1
const STAIR = 11         // length of the steps at the ends of a deck
const BROAD = 10         // decks at least this wide have planters and canopies

// Points every `step` metres along a line, with the direction there.
function pointsAlong(line: Vec2[], step: number) {
  const out: { p: Vec2; u: Vec2; t: number }[] = []
  let done = 0
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len < 0.01) continue
    const u: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len]
    for (let t = step / 2 + step * Math.ceil((done - step / 2) / step) - done; t < len; t += step) out.push({ p: [a[0] + u[0] * t, a[1] + u[1] * t], u, t: done + t })
    done += len
  }
  return { points: out, length: done }
}

/**
 * Decks of the paths marked as a bridge: paving, concrete edge beams with round openings, columns beside the roads,
 * planters and canopies on broad decks, and steps at both ends. Returns the plants that stand on them.
 */
export function addWalkways(scene: THREE.Scene, site: Site, footprints: Vec2[][], own: Own): Plant[] {
  const walkways = site.roads.filter(r => r.bridge && r.kind !== 'road')
  const plants: Plant[] = []
  if (!walkways.length) return plants
  const inside = (p: Vec2) => footprints.some(f => inPoly(p[0], p[1], f))
  const onRoad = (p: Vec2, room: number) => site.roads.some(r => r.kind === 'road' && r.points.some((b, i) => {
    if (!i) return false
    const a = r.points[i - 1], dx = b[0] - a[0], dz = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)))
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz) < r.width / 2 + room
  }))

  const position: number[] = [], normal: number[] = [], uv: number[] = [], colour: number[] = []
  const tint = new THREE.Color()
  // four corners in order around the face; the normal follows from them. `u0`..`u1`, `v0`..`v1`: place in the texture.
  const face = (c: [number, number, number][], tone: string, u0 = 0, u1 = 0, v0 = 0, v1 = 0) => {
    const [a, b, , d] = c, e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], f = [d[0] - a[0], d[1] - a[1], d[2] - a[2]]
    const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], len = Math.hypot(n[0], n[1], n[2]) || 1
    tint.set(tone)
    const uvs = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]
    for (const i of [0, 1, 2, 0, 2, 3]) { position.push(...c[i]); normal.push(n[0] / len, n[1] / len, n[2] / len); uv.push(...uvs[i]); colour.push(tint.r, tint.g, tint.b) }
  }
  // box with its long side along u, from height y0 to y1
  const box = (p: Vec2, u: Vec2, length: number, width: number, y0: number, y1: number, tone: string) => {
    const at = (s: number, d: number, y: number): [number, number, number] => [p[0] + u[0] * s - u[1] * d, y, -(p[1] + u[1] * s + u[0] * d)]
    const l = length / 2, w = width / 2
    face([at(-l, -w, y1), at(l, -w, y1), at(l, w, y1), at(-l, w, y1)], tone)
    for (const [s0, d0, s1, d1] of [[-l, -w, l, -w], [l, -w, l, w], [l, w, -l, w], [-l, w, -l, -w]]) face([at(s0, d0, y0), at(s1, d1, y0), at(s1, d1, y1), at(s0, d0, y1)], tone)
  }

  for (const r of walkways) {
    const half = widthOf(r) / 2, broad = half * 2 >= BROAD, line = r.points
    const { points, length } = pointsAlong(line, 2)
    if (length < 12) continue
    // clear of the traffic under a road crossing; low decks elsewhere would hide the ground, so all decks are level
    const top = DECK, bottom = top - (broad ? DECK_DEPTH : 0.7), rail = broad ? PARAPET_HEIGHT : 1.2
    const left = offsetLine(line, half), right = offsetLine(line, -half)
    let done = 0
    for (let i = 1; i < line.length; i++) {
      const len = Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1])
      if (len < 0.01) continue
      const at = (q: Vec2, y: number): [number, number, number] => [q[0], y, -q[1]]
      // paving: the lower half of the texture, along the deck in metres
      face([at(right[i - 1], top), at(right[i], top), at(left[i], top), at(left[i - 1], top)], '#c4c3bd', done / 12, (done + len) / 12, 0, 0.5)
      for (const [a, b] of [[right[i - 1], right[i]], [left[i], left[i - 1]]]) {
        const u: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], w = 0.35
        const p: Vec2 = [a[0] - u[1] * w, a[1] + u[0] * w], q: Vec2 = [b[0] - u[1] * w, b[1] + u[0] * w]
        // edge beam with round openings, then the parapet: outside, top and inside
        face([at(a, bottom), at(b, bottom), at(b, top), at(a, top)], '#e4e3de', done / 6, (done + len) / 6, 0.51, 0.99)
        face([at(a, top), at(b, top), at(b, top + rail), at(a, top + rail)], '#e4e3de')
        face([at(a, top + rail), at(b, top + rail), at(q, top + rail), at(p, top + rail)], '#efeeea')
        face([at(q, top), at(p, top), at(p, top + rail), at(q, top + rail)], '#d3d2cc')
      }
      done += len
    }

    // steps down to the ground at both ends
    for (const [end, next] of [[line[0], line[1]], [line[line.length - 1], line[line.length - 2]]]) {
      const len = Math.hypot(end[0] - next[0], end[1] - next[1]) || 1, u: Vec2 = [(end[0] - next[0]) / len, (end[1] - next[1]) / len]
      const run = broad ? STAIR : 8, count = 12
      for (let i = 0; i < count; i++) {
        const s = (run * (i + 0.5)) / count, y = top - ((i + 1) * top) / (count + 1)
        const p: Vec2 = [end[0] + u[0] * s, end[1] + u[1] * s]
        if (!onRoad(p, 0)) box(p, u, run / count, half * 2 - 0.6, y - 0.9, y, i % 2 ? '#cfcec8' : '#dddcd6')
      }
    }

    // columns in rows across the deck, beside the roads
    const rows = broad ? [-half * 0.62, half * 0.62] : [0]
    for (const { p, u, t } of points) if (Math.round(t) % 12 < 2) for (const d of rows) {
      const c: Vec2 = [p[0] - u[1] * d, p[1] + u[0] * d]
      if (!onRoad(c, 1) && !inside(c)) box(c, u, broad ? 1.1 : 0.6, broad ? 1.1 : 0.6, -0.3, bottom, '#d5d4ce')
    }

    if (!broad) continue
    // planters with shrubs and small trees in two rows, and light canopies between them
    for (const { p, u, t } of points) for (const side of [1, -1]) {
      const place = Math.floor(t / 18), within = t - place * 18, q: Vec2 = [p[0] - u[1] * side * (half - 3.2), p[1] + u[0] * side * (half - 3.2)]
      if (t < 8 || t > length - 8 || inside(q)) continue
      if (within < 12) {
        if (within < 1) box([q[0] + u[0] * 6, q[1] + u[1] * 6], u, 11.4, 2.6, top, top + 0.55, '#a9a8a2')
        plants.push({ kind: 'shrub', x: q[0] + hash(t, side) * 0.6, z: q[1] + hash(side, t) * 0.6, y: top + 0.4 })
        if (Math.abs(within - 3) < 1 || Math.abs(within - 9) < 1) plants.push({ kind: hash(q[0], q[1]) < 0.8 ? 'young' : 'palm', x: q[0], z: q[1], y: top + 0.6 })
      }
    }
    for (const { p, u, t } of pointsAlong(line, 36).points) if (t > 12 && t < length - 12 && !inside(p)) {
      box(p, u, 15, 6.4, top + 3.9, top + 4.25, '#f1f0ec')
      for (const s of [-6, 0, 6]) for (const d of [-2.4, 2.4]) box([p[0] + u[0] * s - u[1] * d, p[1] + u[1] * s + u[0] * d], u, 0.28, 0.28, top, top + 3.9, '#d9d8d3')
    }
  }

  // lower half: granite slabs; upper half: concrete with a row of round openings
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 256
  const g = canvas.getContext('2d')
  if (g) {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 256)
    for (let y = 0; y < 8; y++) for (let x = -1; x < 16; x++) {
      const v = Math.round(255 * (0.86 + 0.14 * hash(x < 0 ? 15 : x, y, 9)))
      g.fillStyle = `rgb(${v}, ${v}, ${v})`; g.fillRect(x * 16 + (y % 2) * 8, 128 + y * 16, 15.4, 15.4)
    }
    g.fillStyle = '#b9b8b2'; g.fillRect(0, 128, 12, 128)
    g.fillStyle = '#5b5c5c'
    for (let x = 32; x < 256; x += 64) { g.beginPath(); g.ellipse(x, 66, 15, 30, 0, 0, Math.PI * 2); g.fill() }
  }
  const map = own(new THREE.CanvasTexture(canvas))
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapS = THREE.RepeatWrapping
  map.anisotropy = 4
  const geometry = own(new THREE.BufferGeometry())
  for (const [name, values, size] of [['position', position, 3], ['normal', normal, 3], ['uv', uv, 2], ['color', colour, 3]] as const)
    geometry.setAttribute(name, new THREE.Float32BufferAttribute(values, size))
  const mesh = new THREE.Mesh(geometry, own(new THREE.MeshStandardMaterial({ vertexColors: true, map, roughness: 0.9, side: THREE.DoubleSide })))
  mesh.name = 'Campus landmarks - raised walkways'
  mesh.castShadow = mesh.receiveShadow = true
  scene.add(mesh)
  return plants
}
