/*!
 * \file facades.ts
 * \brief Exterior finish of each SIT Punggol block, shared by the map, the rendered campus and the 3D route view
 *
 * One Facade per block, taken from photographs of the built campus (WOHA and
 * RSP project photographs). The key names the block's wall texture
 * (campusTextures.ts for the rendered campus, facadePatterns.tsx for the SVG
 * drawing); the colours here are for the roof, the outlines and the exterior
 * walls on the floor plan and in the route view:
 *   - W3, W5, W6 (Campus Heart, WOHA): fluted beige precast, a white hood with
 *     a red side over each window, green walls on the end faces, white curved
 *     roof canopy
 *   - W1 (library, Campus Heart): the same finish; the south-east and
 *     north-west walls have a green wall at both ends and red balconies in
 *     front of glass in the middle
 *   - E2, E5, E6 (Campus Court, RSP): grey cladding, light slab bands and blue
 *     ribbon windows; the west end of E2 is a green wall
 *   - E1 (Kwek Leng Beng University Tower): blue glass curtain wall in a white
 *     frame, with the SIT sign at the top
 *   - E3 (Ho Bee Auditorium): light grey panels with dark slits and thin red
 *     lines, glass on the east side
 *   - E4 (sports hall): low timber pavilion with a dark metal roof
 * All roofs carry photovoltaic panels. Blocks not listed take the finish of
 * their half of the campus.
 *
 * A building can describe its own blocks (Building.blockFacades). A described
 * block takes its finish from the description instead of the list here.
 *
 * neighbourLook() gives the buildings around the campus a finish from their
 * height and shape. wallPieces() splits a wall into its finishes.
 *
 * wallBlocks() finds the block of every wall on a level from the nearest
 * place with a block code; wallFacades() gives the exterior walls the colours
 * of their block.
 *
 * Links: used by MapView.tsx (campus drawing, exterior walls on the floor
 * plan), Campus3D.tsx (rendered campus) and Route3D.tsx (exterior walls);
 * textures in campusTextures.ts and facadePatterns.tsx; block codes from
 * massing.ts (blockOf).
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 *
 * Contribution: Ananthan Elangovan 100%
 *   - Per-block exterior finishes and the wall to block assignment
 *
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 *
 * \date 2026-11-24
 * \copyright 2026 DigiPen Institute of Technology Singapore. All rights reserved.
 */

import type { Building, FacadeSpec, Vec2 } from './types'
import { blockOf } from './massing'

export type Facade = {
  key: string         // texture name: campusTextures.ts entry, wf-fc-<key> pattern in facadePatterns.tsx
  edge: string        // wall outline
  roof: string        // roof surface around the solar panels
  rim: string         // roof edge
  rimWidth: number    // roof edge width in the SVG drawing, metres (a wide white edge represents the roof canopy)
  greenEnds?: boolean // green walls on the end faces (walls 6 to 32 m long)
  frame?: string      // frame colour at both ends of each wall (curtain wall)
  sides?: { facing: Vec2; key: string }[] // walls that face a plan direction [east, north] in another texture
  core?: { facing: Vec2; key: string }    // long walls facing this way or the opposite way: green ends, this texture in the middle
  sign?: boolean      // SIT sign at the top of the block
  wall: [string, string] // exterior walls on the floor plan and in the route view: [side, top]
  spec?: FacadeSpec   // description of the finish, from which the wall texture is drawn (describedTexture)
}

const RED = '#c9402e'
const HEART: Facade = { key: 'heart', edge: '#bdb6a8', roof: '#f3f1ec', rim: '#ffffff', rimWidth: 1.2, greenEnds: true, wall: ['#e3ddd0', RED] }
const LIBRARY: Facade = { ...HEART, greenEnds: false, core: { facing: [0.41, -0.91], key: 'hub' } }
const COURT: Facade = { key: 'court', edge: '#8b9095', roof: '#eceeea', rim: '#dfe2e2', rimWidth: 0.5, sign: true, wall: ['#a4a9ad', '#7d807a'] }
const TOWER: Facade = { key: 'tower', edge: '#3e5d75', roof: '#e3e7ea', rim: '#f1f3f4', rimWidth: 0.6, frame: '#f1f3f4', sign: true, wall: ['#5f84a2', '#f1f3f4'] }
const AUDITORIUM: Facade = { key: 'auditorium', edge: '#7e8387', roof: '#e0ddd6', rim: '#b9bdbf', rimWidth: 0.5, sides: [{ facing: [1, 0], key: 'tower' }], wall: ['#b4b8ba', '#7e8387'] }
const SPORTS: Facade = { key: 'sports', edge: '#6f5034', roof: '#7b8186', rim: '#5f6569', rimWidth: 0.6, wall: ['#b98a5c', '#6f5034'] }

const BY_BLOCK: Record<string, Facade> = {
  W1: LIBRARY, W3: HEART, W5: HEART, W6: HEART,
  E1: TOWER, E2: { ...COURT, sides: [{ facing: [-1, 0], key: 'green' }] }, E3: AUDITORIUM, E4: SPORTS, E5: { ...COURT, sign: false }, E6: { ...COURT, sign: false },
}

const fromSpec = (spec: FacadeSpec): Facade => ({
  key: 'described', edge: `color-mix(in srgb, ${spec.wall} 65%, #000)`, roof: spec.roof ?? '#eceeea', rim: spec.band?.colour ?? spec.wall, rimWidth: 0.5,
  wall: [spec.wall, spec.fins?.colour ?? spec.slats?.colour ?? spec.band?.colour ?? spec.wall], spec,
})

// Finish of a block by its code ("W1", "E3"): the building's own description of it, else the list above. Link bridges
// ("BR1") and unknown codes return undefined; other west and east blocks take the Campus Heart and Campus Court finish.
export function facadeOf(block: string | undefined, b: Building): Facade | undefined {
  if (!block || /^BR/i.test(block)) return undefined
  const spec = b.blockFacades?.[block.toUpperCase()]
  if (spec) return fromSpec(spec)
  return BY_BLOCK[block.toUpperCase()] ?? (/^W/i.test(block) ? HEART : /^E/i.test(block) ? { ...COURT, sign: false } : undefined)
}

// A wall from a to b split into its finishes: [from, to, texture] in metres along the wall. The building is on the left
// of a-b. "plain:<colour>:<roughness>:<metalness>" is a plain surface.
export type WallPiece = [number, number, string]
export function wallPieces(fc: Facade | undefined, a: Vec2, b: Vec2, key: string): WallPiece[] {
  const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz)
  const facing = (d: Vec2) => (dz * d[0] - dx * d[1]) / (len || 1) // 1: the wall faces d, -1: the opposite way
  const side = fc?.sides?.find(s => len >= 6 && facing(s.facing) > 0.9)
  if (side) return [[0, len, side.key]]
  if (fc?.core && len >= 40 && Math.abs(facing(fc.core.facing)) > 0.9)
    return [[0, len * 0.04, key], [len * 0.04, len * 0.26, 'green'], [len * 0.26, len * 0.3, key], [len * 0.3, len * 0.7, fc.core.key], [len * 0.7, len * 0.74, key], [len * 0.74, len * 0.96, 'green'], [len * 0.96, len, key]]
  if (fc?.greenEnds && len >= 6 && len <= 32) return [[0, len * 0.15, key], [len * 0.15, len * 0.85, 'green'], [len * 0.85, len, key]]
  if (fc?.frame && len >= 6) { const w = Math.min(2.2, len * 0.12), p = `plain:${fc.frame}:0.5:0.2`; return [[0, w, p], [w, len - w, key], [len - w, len, p]] }
  return [[0, len, key]]
}

// ---- neighbouring buildings ----

export type NeighbourLook = { spec: FacadeSpec; ledge: number; ends?: FacadeSpec } // ledge: projection of the slab edge, metres; ends: finish of the end walls
const GRID: FacadeSpec = { wall: '#f3f4f2', windows: { style: 'separate', glass: '#6384a6', frame: '#aab1b6', spacing: 3.6, width: 2.1, height: 2.0, sill: 1.0, staggered: false }, band: { colour: '#d3d7d8', height: 0.5 } }
const MIRROR: FacadeSpec = { wall: '#5a7796', windows: { style: 'full', glass: '#7097c4', frame: '#4a5f78', spacing: 1.5, width: 1.5, height: 3, sill: 0, staggered: false } }
const TERRACE: FacadeSpec = { wall: '#46505a', windows: { style: 'full', glass: '#55697f', frame: '#3a434c', spacing: 3, width: 3, height: 2, sill: 1, staggered: false }, band: { colour: '#e6e4dc', height: 1.05 } }
const LOW: FacadeSpec = { wall: '#d8d0c0', windows: { style: 'ribbon', glass: '#55707f', frame: '#6d5a47', spacing: 3, width: 3, height: 1.9, sill: 0.8, staggered: false }, band: { colour: '#b79a78', height: 0.55 } }

// Finish of a neighbouring building, from its height and shape: low buildings, long narrow ones (terraces with glass
// ends), compact towers (glass) and all others (window grid). An approximation: the map data has no facade information.
export function neighbourLook(n: { levels: number; polygon: Vec2[] }): NeighbourLook {
  if (n.levels <= 4) return { spec: LOW, ledge: 0.5 }
  let area = 0, longest = 0
  n.polygon.forEach((p, i) => { const q = n.polygon[(i + 1) % n.polygon.length]; area += (p[0] * q[1] - q[0] * p[1]) / 2; longest = Math.max(longest, Math.hypot(q[0] - p[0], q[1] - p[1])) })
  const ratio = longest ** 2 / Math.max(1, Math.abs(area)) // length / depth of a rectangle
  return ratio > 4 ? { spec: TERRACE, ledge: 1.3, ends: MIRROR } : ratio < 0.9 ? { spec: MIRROR, ledge: 0 } : { spec: GRID, ledge: 0.55 }
}

const CELL = 10      // grid cell for the place lookup, metres
const REACH = 12     // a wall further than this from every place has no block, metres
const cache = new WeakMap<Building, Map<number, (string | undefined)[]>>()

// Block code of every wall of a level, in the order of level.walls: the block of the nearest place within REACH of
// the wall's midpoint. Places take their block from the place id ("L1:W1_r185" -> "W1"), which every room has.
export function wallBlocks(b: Building, li: number): (string | undefined)[] {
  let m = cache.get(b)
  if (!m) { m = new Map(); cache.set(b, m) }
  const hit = m.get(li)
  if (hit) return hit
  const pos = new Map(b.nodes.filter(n => n.level === li).map(n => [n.id, n.pos]))
  const grid = new Map<string, { x: number; z: number; bl: string }[]>()
  for (const p of b.pois) {
    const at = pos.get(p.node)
    const bl = at && (blockOf(p.code) ?? blockOf(p.id.replace(/^[^:]*:/, '')))
    if (!at || !bl) continue
    const k = `${Math.floor(at[0] / CELL)},${Math.floor(at[1] / CELL)}`
    const list = grid.get(k) ?? []
    list.push({ x: at[0], z: at[1], bl })
    grid.set(k, list)
  }
  const reachCells = Math.ceil(REACH / CELL)
  const out = (b.levels[li]?.walls ?? []).map(w => {
    const x = (w.a[0] + w.b[0]) / 2, z = (w.a[1] + w.b[1]) / 2, cx = Math.floor(x / CELL), cz = Math.floor(z / CELL)
    let best: string | undefined, bd = REACH * REACH
    for (let i = -reachCells; i <= reachCells; i++) for (let j = -reachCells; j <= reachCells; j++)
      for (const p of grid.get(`${cx + i},${cz + j}`) ?? []) { const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; best = p.bl } }
    return best
  })
  m.set(li, out)
  return out
}

// Exterior wall colours [side, top] of every wall of a level, in the order of level.walls. Link bridge walls take
// the bridge colour from the surroundings when one is given. Interior walls and walls without a block are undefined.
export function wallFacades(b: Building, li: number): ([string, string] | undefined)[] {
  const blocks = wallBlocks(b, li)
  const bridge = new Map<string, string>()
  for (const x of b.surroundings?.bridges ?? []) { const bl = blockOf(x.room.replace(/^[^:]*:/, '')); if (bl) bridge.set(bl, x.colour) }
  return (b.levels[li]?.walls ?? []).map((w, i) => {
    if (!w.exterior) return undefined
    const bl = blocks[i]
    const bc = bl ? bridge.get(bl) : undefined
    return bc ? [bc, bc] : facadeOf(bl, b)?.wall
  })
}
