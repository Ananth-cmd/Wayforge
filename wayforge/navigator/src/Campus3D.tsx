/*!
 * \file Campus3D.tsx
 * \brief Rendered 3D campus view (three.js / WebGL) behind the map
 *
 * Draws the campus blocks, link bridges, ground, water, roads, neighbouring
 * buildings and trees as a lit 3D scene: sunlight with shadows, sky light,
 * and reflections. Walls carry the façade textures of their block
 * (campusTextures.ts, finishes from facades.ts) with a surface map, so glass
 * is smooth and reflects; roofs carry photovoltaic panels. Reflections come
 * from two environment maps: the sky, and a capture of the campus taken once
 * from its centre, which glass and water use so they show the buildings
 * around them. A small picture of the whole site is painted for MapView.tsx,
 * which shows it behind this canvas while the map is moved.
 *
 * The camera is orthographic and follows the map exactly: MapView.tsx passes
 * its own camera (right, up and forward vectors, the point at the middle of
 * the view and the view size in metres), so labels, markers and routes drawn
 * by the map's SVG on top land in the right place. The scene is redrawn only
 * when the camera, the size, the floor or the page visibility changes. The
 * current floor of every block is outlined in teal. A colour picked for a
 * block in the Studio (Building.blockColours) tints that block's walls and
 * roof edge. A block the building describes itself (Building.blockFacades) is
 * textured from that description, without the hand-made landmark details. If
 * WebGL is not available, onFail() is called and the map keeps its own drawing.
 *
 * Coordinates: the map's plan [x, z] (z north) becomes three.js (x, y, -z).
 *
 * Links: used by MapView.tsx (lazy loaded); block outlines from massing.ts;
 * textures from campusTextures.ts; finishes from facades.ts; trees from
 * surroundings.ts.
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 *
 * Original contribution: Ananthan Elangovan 100%
 *   - Campus scene: blocks, bridges, ground, water, roads, neighbours, trees
 *   - Sun, shadows, sky and campus reflections
 *   - Camera that follows the map's projection
 *
 * Additional W1 landmark layer: see landmarks/buildingDetails.ts.
 *
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * ChatGPT assisted with the W1 landmark integration.
 *
 * \date 2026-11-24
 * \copyright 2026 DigiPen Institute of Technology Singapore. All rights reserved.
 */

import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import * as THREE from 'three'
import type { Building, FacadeSpec, Vec2 } from './types'
import type { MassBlock } from './massing'
import { facadeOf, neighbourLook, wallPieces } from './facades'
import { campusTextures, bridgeTexture, describedTexture, COURT_BAND, DESCRIBED_FLOORS } from './campusTextures'
import type { Tile } from './campusTextures'
import { groundPieces, plantingOf, withGrounds } from './surroundings'
import type { Plant } from './surroundings'
import { addW1BuildingDetails, w1Core } from './landmarks/buildingDetails'
import { addBridgeDetails, addWalkways } from './landmarks/bridgeDetails'
import { addHeartBuildingDetails } from './landmarks/heartDetails'
import { addEastBuildingDetails } from './landmarks/eastDetails'
import { addCourtBuildingDetails } from './landmarks/courtDetails'
import { addVegetationDetails } from './landmarks/vegetationDetails'
import { addMrtDetails } from './landmarks/mrtDetails'
import { addRoadDetails } from './landmarks/roadDetails'
import { addHeartRoofDetails } from './landmarks/roofDetails'
import { createGround } from './landmarks/contactShadows'
import { createReservoirMaterial } from './landmarks/waterDetails'
import { fitCampusShadow } from './landmarks/renderPolish'

type V3 = [number, number, number]
export type CampusView = { centre: V3; right: V3; up: V3; fwd: V3; at: Vec2; vw: number; vh: number }

type Props = {
  building: Building
  mass: MassBlock[]
  floor: number
  view: CampusView
  width: number
  height: number
  visible: boolean
  backdrop: RefObject<HTMLCanvasElement | null> // receives a small picture of the whole site; hidden while it is out of date
  area: { x0: number; x1: number; y0: number; y1: number } // what that picture covers, in the units of view.at
  onReady: () => void // first frame drawn
  onFail: () => void  // no WebGL: the map keeps its own drawing
}

const CANOPY = 0.9    // roof edge height above the top floor on the Campus Heart blocks, metres
const NB_FLOOR = 3.6  // storey height of the neighbouring buildings, metres
const PARAPET = 0.5   // roof edge height above the top floor on the other blocks, metres
const BACKDROP = 2048 // longest side of the picture of the whole site, pixels
const SETTLE = 700    // ms without a camera change before the campus is redrawn at full resolution

const inPoly = (x: number, z: number, poly: Vec2[]) => {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j]
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

// Geometry collected per material: positions, normals and uvs of triangles.
class Bucket {
  pos: number[] = []; nor: number[] = []; uv: number[] = []
  // Upright quad over the plan edge a-b from height y0 to y1, facing out (the filled side of the outline is on the
  // left of a-b). u runs along the wall from s0 metres, v with the height above `base`; both divided by the tile size.
  wall(a: Vec2, b: Vec2, y0: number, y1: number, s0: number, w: number, h: number, base = 0) {
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz)
    if (len < 0.02 || y1 <= y0) return
    const n = [dz / len, 0, dx / len]
    const A = [a[0], y0, -a[1]], B = [b[0], y0, -b[1]], C = [b[0], y1, -b[1]], D = [a[0], y1, -a[1]]
    const u0 = s0 / w, u1 = (s0 + len) / w, v0 = (y0 - base) / h, v1 = (y1 - base) / h
    const uvs = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]
    for (const i of [0, 1, 2, 0, 2, 3]) { this.pos.push(...[A, B, C, D][i]); this.nor.push(...n); this.uv.push(...uvs[i]) }
  }
  // Slab edge along the wall a-b, from height y0 to y1, projecting `d` metres: front, top and underside. Extended by
  // `d` at both ends so that adjacent edges meet at the corners.
  ledge(a: Vec2, b: Vec2, y0: number, y1: number, d: number) {
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz)
    if (len < 0.5 || y1 <= y0) return
    const ux = dx / len, uz = dz / len, nx = uz, nz = -ux
    const at = (p: Vec2, along: number, out: number): Vec2 => [p[0] + ux * along + nx * out, p[1] + uz * along + nz * out]
    const p = at(a, -d, d), q = at(b, d, d), r = at(b, d, 0), s = at(a, -d, 0)
    this.wall(p, q, y0, y1, 0, 1, 1); this.wall(s, p, y0, y1, 0, 1, 1); this.wall(q, r, y0, y1, 0, 1, 1)
    for (const [y, n] of [[y1, 1], [y0, -1]]) for (const k of [p, q, r, p, r, s]) { this.pos.push(k[0], y, -k[1]); this.nor.push(0, n, 0); this.uv.push(0, 0) }
  }
  // Flat polygon (outline and holes) at height y, uv in metres divided by the tile size.
  flat(outline: Vec2[], holes: Vec2[][], y: number, w: number, h: number) {
    const contour = outline.map(([x, z]) => new THREE.Vector2(x, z)), hs = holes.map(r => r.map(([x, z]) => new THREE.Vector2(x, z)))
    let tris: number[][]
    try { tris = THREE.ShapeUtils.triangulateShape(contour, hs) } catch { return }
    const all = [...contour, ...hs.flat()]
    for (const t of tris) for (const k of t) { const p = all[k]; this.pos.push(p.x, y, -p.y); this.nor.push(0, 1, 0); this.uv.push(p.x / w, p.y / h) }
  }
  geometry() {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    return g
  }
}

// Outer rings of a level and the holes (courtyards) inside each
function outlines(rings: Vec2[][]) {
  const holeOf = rings.map((r, i) => rings.findIndex((o, j) => j !== i && inPoly(r[0][0], r[0][1], o)))
  return rings.map((r, i) => ({ r, i })).filter(x => holeOf[x.i] < 0).map(({ r, i }) => ({ outer: r, holes: rings.filter((_, j) => holeOf[j] === i) }))
}

// Sky for lighting and reflections: blue overhead fading to a pale horizon and a warm ground.
function skyEnvironment(pmrem: THREE.PMREMGenerator) {
  const scene = new THREE.Scene()
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: { top: { value: new THREE.Color('#5f9bd3') }, horizon: { value: new THREE.Color('#e9f1f6') }, ground: { value: new THREE.Color('#b9b8a6') } },
    vertexShader: 'varying vec3 d; void main() { d = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 top; uniform vec3 horizon; uniform vec3 ground; varying vec3 d; void main() { float h = d.y; vec3 c = h > 0.0 ? mix(horizon, top, pow(h, 0.6)) : mix(horizon, ground, pow(-h, 0.4)); gl_FragColor = vec4(c, 1.0); }',
  })
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), mat)
  scene.add(sphere)
  const env = pmrem.fromScene(scene, 0.02).texture
  sphere.geometry.dispose(); mat.dispose()
  return env
}

// Render the ground once from straight above, lit and shadowed as it is, into a texture that matches its uv (world
// x, z in metres), and swap its material for that texture without lighting. Keeps the live material if half-float
// render targets are not available (the lit colours go above 1 before tone mapping).
function bakeGround(renderer: THREE.WebGLRenderer, scene: THREE.Scene, ground: THREE.Mesh, bounds: [number, number, number, number], own: <T extends { dispose: () => void }>(x: T) => T) {
  const [x0, z0, x1, z1] = bounds, w = x1 - x0, d = z1 - z0
  const ext = renderer.extensions
  if (!(w > 0 && d > 0) || !(ext.has('EXT_color_buffer_half_float') || ext.has('EXT_color_buffer_float'))) return
  const size = Math.min(4096, renderer.capabilities.maxTextureSize), s = size / Math.max(w, d)
  const rt = own(new THREE.WebGLRenderTarget(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(d * s)),
    { type: THREE.HalfFloatType, samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter }))
  // looking straight down; screen right = plan x, screen up = plan z (three.js -z), so the image's v runs with plan z
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2
  const cam = new THREE.OrthographicCamera(-w / 2, w / 2, d / 2, -d / 2, 1, 200)
  cam.position.set(cx, 100, -cz); cam.up.set(0, 0, -1); cam.lookAt(cx, 0, -cz); cam.updateMatrixWorld(true)
  // only the ground (and the lights) in the shot; the static shadow map already holds the buildings' shadows
  const hidden = scene.children.filter(o => o !== ground && !(o as THREE.Light).isLight && o.visible)
  for (const o of hidden) o.visible = false
  const prevTarget = renderer.getRenderTarget(), prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha()
  try {
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear()
    renderer.render(scene, cam) // render targets are not tone mapped: the texture holds the same linear colours the live material produced
  } finally {
    renderer.setRenderTarget(prevTarget); renderer.setClearColor(prevClear, prevAlpha)
    for (const o of hidden) o.visible = true
  }
  const map = rt.texture
  map.repeat.set(1 / w, 1 / d); map.offset.set(-x0 / w, -z0 / d) // ground uv is world [x, z]
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping
  map.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy())
  ground.material = own(new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide }))
  ground.receiveShadow = false
  // The texture holds every layer (areas, paths, roads), so one rectangle at the base height replaces the stacked
  // layers and nothing is drawn twice. Water and the road edges are separate meshes and stay on top of it.
  const flat = new Bucket()
  flat.flat([[x0, z0], [x1, z0], [x1, z1], [x0, z1]], [], -0.3, 1, 1)
  ground.geometry = own(flat.geometry())
}

export default function Campus3D({ building, mass, floor, view, width, height, visible, backdrop, area, onReady, onFail }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const st = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.OrthographicCamera; outline: THREE.Group; draw: () => void } | null>(null)
  const latest = useRef({ floor, view, width, height, visible, area })
  latest.current = { floor, view, width, height, visible, area } // eslint-disable-line react-hooks/refs -- latest-value ref read by draw()
  const cb = useRef({ onReady, onFail })
  cb.current = { onReady, onFail } // eslint-disable-line react-hooks/refs -- latest callbacks

  // scene: built once per building
  useEffect(() => {
    const el = host.current
    if (!el) return
    let renderer: THREE.WebGLRenderer
    // No preserveDrawingBuffer: the canvas keeps showing its last frame until the next render anyway, and nothing reads
    // it back. Preserving it forces a full-frame copy every render, which is expensive on phone (tile-based) GPUs.
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' }) } catch { cb.current.onFail(); return }
    const touch = window.matchMedia?.('(pointer: coarse)').matches ?? false
    // Full sharpness at rest. Zooming and panning slide the picture already drawn (MapView's glide), so this full
    // resolution render happens once a gesture has ended; redraws during a gesture use moveDpr.
    const fullDpr = Math.min(2, window.devicePixelRatio || 1)
    const moveDpr = Math.min(fullDpr, 1) // while the map is being moved; the full resolution comes back when it stops
    renderer.setPixelRatio(fullDpr)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.NeutralToneMapping
    renderer.toneMappingExposure = 0.85
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    renderer.shadowMap.autoUpdate = false // static scene: the shadow map is rendered once
    renderer.setClearColor(0x000000, 0)
    el.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    const pmrem = new THREE.PMREMGenerator(renderer)
    const sky = skyEnvironment(pmrem)
    scene.environment = sky
    scene.environmentIntensity = 0.6
    const owned: { dispose: () => void }[] = [sky]
    const own = <T extends { dispose: () => void }>(x: T) => { owned.push(x); return x }

    const tex = campusTextures()
    const site = building.surroundings
    const bridgeColour = new Map<string, string>()
    for (const x of site?.bridges ?? []) { const bl = /^[^:]*:([A-Za-z]{1,2}\d{1,2})[-_]/.exec(x.room)?.[1]?.toUpperCase(); if (bl) bridgeColour.set(bl, x.colour) }

    // ---- materials ----
    const reflective: THREE.MeshStandardMaterial[] = []
    // double-sided: roofs and ground are triangulated without a fixed winding order
    const textured = (t: Tile) => { const m = own(new THREE.MeshStandardMaterial({ map: t.map, roughnessMap: t.surface, metalnessMap: t.surface, roughness: 1, metalness: 1, side: THREE.DoubleSide })); reflective.push(m); return m }
    const plain = (colour: string, roughness = 0.85, metalness = 0) => own(new THREE.MeshStandardMaterial({ color: colour, roughness, metalness, side: THREE.DoubleSide }))
    const tiles = new Map<string, Tile>(Object.entries(tex))
    const mats = new Map<string, THREE.Material>()
    // Material key: a tile name or "plain:<colour>:<roughness>:<metalness>", followed by "|<colour>" for a block
    // coloured in the Studio: that colour tints the texture, or replaces the plain colour.
    const matFor = (key: string): THREE.Material => {
      let m = mats.get(key)
      if (!m) {
        const [base, tint] = key.split('|')
        if (base.startsWith('plain:')) { const [, colour, r, mm] = base.split(':'); m = plain(tint ?? colour, Number(r), Number(mm)) }
        else { const t = textured(tiles.get(base)!); if (tint) t.color.set(tint); m = t }
        mats.set(key, m)
      }
      return m
    }
    const buckets = new Map<string, Bucket>()
    const bucket = (key: string) => { let b = buckets.get(key); if (!b) { b = new Bucket(); buckets.set(key, b) } return b }
    const sizeOf = (key: string): [number, number] => { const t = tiles.get(key.split('|')[0]); return t ? [t.w, t.h] : [1, 1] }

    // ---- campus blocks and link bridges ----
    const box = new THREE.Box3()
    for (const m of mass) {
      const fc = facadeOf(m.name, building), isBridge = /^BR/i.test(m.name)
      const tint = building.blockColours?.[m.name] // colour picked for the block in the Studio
      const tinted = (k: string) => (tint ? `${k}|${tint}` : k)
      let key = fc?.key ?? 'court'
      if (isBridge) { const c = bridgeColour.get(m.name.toUpperCase()) ?? '#c9ccc6'; key = `bridge:${c}`; if (!tiles.has(key)) tiles.set(key, bridgeTexture(c)) }
      const described = fc?.spec && describedTexture(fc.spec, building.floorHeight)
      if (described) { key = `described:${m.name}`; tiles.set(key, described) }
      m.levels.forEach((L, li) => {
        const top = li === m.levels.length - 1
        const y0 = L.elev, y1 = L.elev + L.h
        for (const r of L.rings) r.forEach((p, i) => {
          const q = r[(i + 1) % r.length], len = Math.hypot(q[0] - p[0], q[1] - p[1])
          if (len < 0.05) return
          if (described) {
            // whole windows only: the spacing is stretched to fill the wall, and the tile is scaled to the storey height
            const n = Math.round(len / described.bay), w = n ? (described.w * len) / (n * described.bay) : described.w
            const single = fc?.spec?.windows?.style === 'separate' && !n
            bucket(tinted(single ? `plain:${fc!.wall[0]}:0.85:0` : key)).wall(p, q, y0, y1, 0, w, DESCRIBED_FLOORS * L.h, y0 - (li % DESCRIBED_FLOORS) * L.h)
          }
          // projecting slab edges, on every storey above the ground floor
          const band = described ? fc?.spec?.band : fc?.key === 'court' ? { colour: '#eceeee', height: COURT_BAND } : undefined
          if (band && li > 0 && len >= 2) bucket(tinted(`plain:${band.colour}:0.7:0`)).ledge(p, q, y0, y0 + band.height, 0.45)
          const at = (s: number): Vec2 => [p[0] + ((q[0] - p[0]) * s) / len, p[1] + ((q[1] - p[1]) * s) / len]
          for (const [s0, s1, name] of described ? [] : wallPieces(fc, p, q, key)) {
            const k = name === 'hub' ? 'tower' : name // glass behind the red balconies of W1 (addW1BuildingDetails)
            const [w, h] = sizeOf(k)
            bucket(tinted(k)).wall(at(s0), at(s1), y0, y1, s0, w, h)
          }
          // roof edge: CANOPY high on the Campus Heart blocks (white roof canopy), PARAPET high elsewhere
          if (top) bucket(tinted(`plain:${fc?.rim ?? '#d6d8d3'}:0.7:0`)).wall(p, q, y1, y1 + (fc?.key === 'heart' ? CANOPY : PARAPET), 0, 1, 1)
          box.expandByPoint(new THREE.Vector3(p[0], y1, -p[1]))
        })
        for (const { outer, holes } of outlines(L.rings)) {
          if (top && !isBridge && !fc?.spec?.roof) bucket('pv').flat(outer, holes, y1 + 0.02, ...sizeOf('pv'))
          else bucket(`plain:${isBridge ? bridgeColour.get(m.name.toUpperCase()) ?? '#c9ccc6' : fc?.roof ?? '#eceeea'}:0.8:0`).flat(outer, holes, y1 + 0.02, 1, 1)
        }
      })
    }

    // ---- neighbouring buildings ----
    for (const nb of site?.buildings ?? []) {
      const h = Math.min(50, nb.levels * 3.6), ccw = nb.polygon.reduce((a, p, i) => { const q = nb.polygon[(i + 1) % nb.polygon.length]; return a + p[0] * q[1] - q[0] * p[1] }, 0) > 0
      const ring = ccw ? nb.polygon : [...nb.polygon].reverse()
      const { spec, ledge, ends } = neighbourLook(nb), storeys = Math.max(1, Math.round(h / NB_FLOOR))
      const tile = (s: FacadeSpec) => { const k = `neighbour:${s.wall}`, t = describedTexture(s, NB_FLOOR); tiles.set(k, t); return { k, t } }
      const face = tile(spec), end = ends && tile(ends)
      const longest = Math.max(...ring.map((p, i) => { const q = ring[(i + 1) % ring.length]; return Math.hypot(q[0] - p[0], q[1] - p[1]) }))
      const rim = `plain:${spec.band?.colour ?? '#59636e'}:0.75:0`
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length], len = Math.hypot(q[0] - p[0], q[1] - p[1])
        if (len < 0.05) return
        const at = (s: number): Vec2 => [p[0] + ((q[0] - p[0]) * s) / len, p[1] + ((q[1] - p[1]) * s) / len]
        // an end finish continues around the corner, over the last 12% of the long walls
        const long = len > longest * 0.5, turn = end && long ? len * 0.12 : 0
        for (const [s0, s1, f] of end && !long ? [[0, len, end] as const] : end ? [[0, turn, end] as const, [turn, len - turn, face] as const, [len - turn, len, end] as const] : [[0, len, face] as const]) {
          // whole windows only, as on the described blocks
          const l = s1 - s0, n = Math.max(1, Math.round(l / f.t.bay))
          bucket(f.k).wall(at(s0), at(s1), 0, h, 0, (f.t.w * l) / (n * f.t.bay), DESCRIBED_FLOORS * (h / storeys))
        }
        if (ledge && spec.band && (long || !end) && len > 2 * turn + 2) for (let s = 1; s < storeys; s++) {
          const y = (s * h) / storeys
          bucket(rim).ledge(at(turn && turn + ledge), at(len - (turn && turn + ledge)), y, y + spec.band.height, ledge)
        }
        bucket(rim).wall(p, q, h, h + PARAPET * 2, 0, 1, 1)
      })
      bucket('plain:#d3d5d1:0.85:0').flat(ring, [], h, 1, 1)
      // plant room in the middle of the roof
      const c: Vec2 = [ring.reduce((a, p) => a + p[0], 0) / ring.length, ring.reduce((a, p) => a + p[1], 0) / ring.length]
      if (nb.levels > 4 && inPoly(c[0], c[1], ring)) {
        const room = ring.map(p => [c[0] + (p[0] - c[0]) * 0.45, c[1] + (p[1] - c[1]) * 0.45] as Vec2)
        room.forEach((p, i) => bucket('plain:#8f969b:0.7:0.1').wall(p, room[(i + 1) % room.length], h, h + 3.2, 0, 1, 1))
        bucket('plain:#c3c7c6:0.85:0').flat(room, [], h + 3.2, 1, 1)
      }
    }

    const group = new THREE.Group()
    for (const [key, b] of buckets) {
      const mesh = new THREE.Mesh(own(b.geometry()), matFor(key))
      mesh.castShadow = true; mesh.receiveShadow = true
      group.add(mesh)
    }
    scene.add(group)

    // Landmark details are made for the finishes in facades.ts, so blocks with their own description are left out.
    const listed = mass.filter(m => !facadeOf(m.name, building)?.spec)

    // Add the red balconies of W1 before the static shadows and reflections are captured.
    addW1BuildingDetails(scene, w1Core(listed, building), building.blockColours?.W1, own)

    // Add physical structural details to the link bridges.
    addBridgeDetails(scene, mass, bridgeColour, building.blockColours, own)

    // Add physical window hoods to W1, W3, W5 and W6.
    addHeartBuildingDetails(scene, listed, building, own)

    // Add the frames of E1.
    addEastBuildingDetails(scene, listed, building.blockColours, own)

    // Add physical planter ledges and vegetation to E2, E5 and E6.
    addCourtBuildingDetails(scene, listed, building.blockColours, own, touch)

    // Add projecting roof canopies to W1, W3, W5 and W6.
    addHeartRoofDetails(scene, listed, building.blockColours, own)

    // ---- ground, areas, roads ----
    // The surroundings are added in steps. Between two steps the browser can draw and handle input, so the map stays
    // usable while the scene is being prepared.
    const steps: (() => void)[] = []
    let groundMesh: THREE.Mesh | null = null
    if (site) {
      const footprints = [...mass.filter(m => !/^BR/i.test(m.name)).flatMap(m => m.levels.find(l => l.elev <= 0.5 && l.elev + l.h > 0)?.rings ?? []), ...site.buildings.map(b => b.polygon)]
      const [x0, z0, x1, z1] = site.bounds, grounds = withGrounds(site, mass)
      box.expandByPoint(new THREE.Vector3(x0, 0, -z0)).expandByPoint(new THREE.Vector3(x1, 0, -z1))
      let plants: Plant[] = []
      steps.push(
        () => {
          groundMesh = createGround(groundPieces(grounds, footprints), grounds, footprints, own, touch)
          scene.add(groundMesh)
        },
        () => {
          const water = new Bucket(), waterMat = createReservoirMaterial(own, touch)
          for (const a of site.areas) if (a.kind === 'water') water.flat(a.polygon, [], -0.22, 1, 1)
          reflective.push(waterMat)
          const wm = new THREE.Mesh(own(water.geometry()), waterMat); wm.receiveShadow = true; scene.add(wm)
        },
        // raised walkways, trees, palms and shrubs
        () => { plants = addWalkways(scene, site, footprints, own) },
        () => { plants = [...plantingOf(grounds, footprints, touch ? 1.35 : 1), ...plants] },
        () => addVegetationDetails(scene, plants, own, touch),
        // physical MRT station landmark details
        () => addMrtDetails(scene, building, own),
        // kerbs, road markings and street furniture
        () => addRoadDetails(scene, site, footprints, own),
      )
    }

    // ---- light: sky, sun with shadows over the whole campus ----
    // Neutral daylight and reflected ground lighting.
    scene.add(new THREE.HemisphereLight(0xfff6ed, 0xc9c2ad, 0.65))
    const centre = box.getCenter(new THREE.Vector3()), extent = box.getSize(new THREE.Vector3()).length() / 2
    const sun = new THREE.DirectionalLight(0xffedd8, 2.4)
    // Higher tropical daylight angle for shorter campus shadows.
    sun.position.copy(centre).add(
        new THREE.Vector3(0.55, 1.35, 0.4)
            .normalize()
            .multiplyScalar(extent * 1.5)
    )
    sun.target.position.copy(centre)
    sun.castShadow = true
    // fitCampusShadow fits the map tightly to the campus, so 2048 holds up on a phone screen
    sun.shadow.mapSize.setScalar(touch ? 2048 : 4096)
    sun.shadow.radius = 4.0
    sun.shadow.intensity = 0.75
    Object.assign(sun.shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent, near: 1, far: extent * 4 })
    sun.shadow.bias = -0.0004
    sun.shadow.normalBias = 0.15
    sun.shadow.camera.updateProjectionMatrix()
    scene.add(sun, sun.target)

    // Fit the static shadow camera around the campus once everything has been added.
    steps.push(() => { fitCampusShadow(sun, scene) })

    // ---- campus reflections: one capture from the middle of the campus, used by glass and water ----
    const cubeRT = own(new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType }))
    const cubeCam = new THREE.CubeCamera(1, extent * 4, cubeRT)
    cubeCam.position.set(centre.x, 25, centre.z)
    const captureReflections = () => {
      renderer.shadowMap.needsUpdate = true
      // Include daylight in the campus reflection capture
      // instead of leaving the empty background dark.
      const previousBackground = scene.background

      try {
          scene.background = new THREE.Color('#c8d9e5')
          cubeCam.update(renderer, scene)
      } finally {
          scene.background = previousBackground
      }
      const campusEnv = own(pmrem.fromCubemap(cubeRT.texture).texture)
      for (const m of reflective) { m.envMap = campusEnv; m.envMapIntensity = 0.8; m.needsUpdate = true }
    }

    // ---- phones: bake the lit ground once ----
    // The ground fills most of the view and is the most expensive thing drawn: every pixel of it runs the full lit
    // material (sun, shadows, sky light). Nothing about it changes - static sun, static shadows, a matte surface that
    // looks the same from any angle - so on touch devices it is rendered once, from straight above, into a texture,
    // and drawn from then on as that texture with no lighting. Desktop keeps the live material.
    const bake = () => { if (touch && groundMesh && site) bakeGround(renderer, scene, groundMesh, site.bounds, own) }

    // ---- outline of the current floor ----
    const outline = new THREE.Group()
    scene.add(outline)

    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 20000)
    camera.matrixAutoUpdate = false
    const basis = new THREE.Matrix4(), r3 = new THREE.Vector3(), u3 = new THREE.Vector3(), b3 = new THREE.Vector3(), p3 = new THREE.Vector3()
    let ready = false, disposed = false
    let shownFloor = -1, first = true, sizeW = 0, sizeH = 0
    const outlineMat = own(new THREE.LineBasicMaterial({ color: 0x0b7a6b }))
    const showRenderStats = new URLSearchParams(
    window.location.search
    ).has('renderStats')

    let lastStats = -Infinity
    const t = (x: V3, out: THREE.Vector3) => out.set(x[0], x[1], -x[2])
    // Half the depth range, metres. The ground layers are millimetres apart: a camera no further back than the scene needs,
    // and a tight range, keep them in the right order.
    const reach = extent * 2.5
    // Point the camera at `at` and show vw x vh metres around it, in the rotation of the map's view.
    const aim = (v: CampusView, at: Vec2, vw: number, vh: number) => {
      t(v.right, r3); t(v.up, u3); t(v.fwd, b3).negate()
      // camera position: the world point at the centre of the view, moved back along the view direction
      p3.set(v.centre[0] + v.right[0] * at[0] - v.up[0] * at[1], v.centre[1] + v.right[1] * at[0] - v.up[1] * at[1], -(v.centre[2] + v.right[2] * at[0] - v.up[2] * at[1]))
      p3.addScaledVector(b3, reach + 1)
      camera.matrix.copy(basis.makeBasis(r3, u3, b3).setPosition(p3))
      camera.left = -vw / 2; camera.right = vw / 2; camera.top = vh / 2; camera.bottom = -vh / 2
      camera.near = 1; camera.far = 2 * reach + 1
      camera.updateProjectionMatrix(); camera.updateMatrixWorld(true)
    }
    // Render the whole site into a corner of the canvas and copy it to the backdrop. The caller renders the view itself
    // afterwards, in the same frame, so this picture is never on screen here.
    const paintBackdrop = (out: HTMLCanvasElement) => {
      const { view: v, width: w, height: h, area: a } = latest.current
      const aw = a.x1 - a.x0, ah = a.y1 - a.y0, dpr = renderer.getPixelRatio(), full = renderer.domElement
      const scale = Math.min(full.width / aw, full.height / ah, BACKDROP / Math.max(aw, ah)), pw = Math.floor(aw * scale), ph = Math.floor(ah * scale)
      aim(v, [(a.x0 + a.x1) / 2, (a.y0 + a.y1) / 2], aw, ah)
      outline.visible = false
      renderer.setViewport(0, 0, pw / dpr, ph / dpr)
      renderer.render(scene, camera)
      renderer.setViewport(0, 0, w, h)
      outline.visible = true
      out.width = pw; out.height = ph
      out.getContext('2d')?.drawImage(full, 0, full.height - ph, pw, ph, 0, 0, pw, ph)
    }
    let lastKey = '', lastMove = -Infinity, settle = 0, painted = ''
    const draw = () => {
      const { floor: fl, view: v, width: w, height: h, visible: vis, area: a } = latest.current
      if (!ready) return
      const back = backdrop.current, backKey = `${v.right}|${v.up}|${v.centre}|${a.x0}|${a.x1}|${a.y0}|${a.y1}`
      if (back) back.hidden = painted !== backKey
      if (!vis || w < 2 || h < 2) return
      // MapView re-renders for things that do not move the campus (labels settling, panels): skip identical frames
      const key = `${fl}|${w}|${h}|${v.vw}|${v.vh}|${v.at}|${v.right}|${v.up}|${v.centre}`
      if (key === lastKey) return
      // Moving (pinch, drag, wheel): render at moveDpr, then once more at full resolution SETTLE ms after it stops.
      // While a pan glides, the map redraws about every 0.6 s, so anything closer than SETTLE counts as moving.
      const now = performance.now(), moving = lastKey !== '' && now - lastMove < SETTLE
      lastKey = key; lastMove = now
      const dpr = moving ? moveDpr : fullDpr
      if (renderer.getPixelRatio() !== dpr) renderer.setPixelRatio(dpr) // resizes the drawing buffer
      clearTimeout(settle)
      if (dpr !== fullDpr || (moving && back?.hidden)) settle = window.setTimeout(() => { lastKey = ''; lastMove = -Infinity; schedule() }, SETTLE)
      if (fl !== shownFloor) {
        shownFloor = fl
        for (const c of outline.children) (c as THREE.LineSegments).geometry.dispose()
        outline.clear()
        const pts: number[] = []
        for (const m of mass) for (const L of m.levels) if (L.level === fl) for (const r of L.rings) r.forEach((p, i) => {
          const q = r[(i + 1) % r.length]
          for (const y of [L.elev + 0.05, L.elev + L.h - 0.05]) pts.push(p[0], y, -p[1], q[0], y, -q[1])
        })
        if (pts.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); outline.add(new THREE.LineSegments(g, outlineMat)) }
      }
      if (w !== sizeW || h !== sizeH) { sizeW = w; sizeH = h; renderer.setSize(w, h, false) }
      if (back?.hidden && !moving) { paintBackdrop(back); painted = backKey; back.hidden = false }
      aim(v, v.at, v.vw, v.vh)
      const startTime = performance.now()

      renderer.render(scene, camera)

      const endTime = performance.now()

      // Display rendering statistics when debugging is enabled.
      if (showRenderStats && endTime - lastStats >= 1000) {
          lastStats = endTime

          console.table({
              drawCalls: renderer.info.render.calls,
              triangles: renderer.info.render.triangles,
              geometries: renderer.info.memory.geometries,
              textures: renderer.info.memory.textures,
              cpuRenderMs: (endTime - startTime).toFixed(2)
          })
      }
      if (first) { first = false; cb.current.onReady() }
    }
    // drawing is scheduled with requestAnimationFrame: at most one frame per display refresh
    let raf = 0
    const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw() }) }
    st.current = { renderer, scene, camera, outline, draw: schedule }
    // Shader compilation can take seconds, and a render that needs an unfinished program blocks the page. Programs are
    // therefore requested in advance and polled until complete; the map shows its own drawing in the meantime. Render
    // targets and the screen use different programs, so each is compiled separately.
    const compile = async (target: THREE.WebGLRenderTarget | null) => {
      renderer.setRenderTarget(target)
      renderer.compile(scene, camera)
      renderer.setRenderTarget(null)
      const programs = () => (renderer.info.programs ?? []) as unknown as { isReady: () => boolean }[]
      while (!disposed && !programs().every(p => p.isReady())) await new Promise(r => setTimeout(r, 16))
    }
    const prepare = async () => {
      for (const step of steps) {
        await new Promise(r => setTimeout(r))
        if (disposed) return
        step()
      }
      await compile(cubeRT)
      if (disposed) return
      captureReflections()
      bake()
      await compile(null)
      if (disposed) return
      ready = true
      schedule()
    }
    prepare().catch(() => { if (!disposed) cb.current.onFail() })
    const redraw = () => { if (!document.hidden) { sizeW = 0; lastKey = ''; schedule() } } // redraw when the page becomes visible again
    document.addEventListener('visibilitychange', redraw)

    const picture = backdrop.current
    return () => {
      disposed = true
      if (picture) picture.hidden = true
      document.removeEventListener('visibilitychange', redraw)
      cancelAnimationFrame(raf)
      clearTimeout(settle)
      st.current = null
      for (const c of outline.children) (c as THREE.LineSegments).geometry.dispose()
      for (const x of owned) x.dispose()
      pmrem.dispose(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove()
    }
  }, [building, mass, backdrop])

  // redraw after every render: the camera, size, floor or visibility may have changed
  useEffect(() => { st.current?.draw() })

  return <div className="campus3d" ref={host} style={{ visibility: visible ? 'visible' : 'hidden' }} />
}
