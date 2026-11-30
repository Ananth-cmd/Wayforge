// Simple furniture for the floor plan, so rooms of the same size don't all look like the same empty box.
// Each room gets a layout chosen from its type (class, lab, office, library, food, lobby, toilet, store) and a
// variant picked from a hash of where it is, so neighbouring rooms differ. Everything is plain footprints in
// world metres, grouped by kind, so the map can draw the whole floor's furniture as a few <path> elements.
import type { Vec2 } from './types'

export type FurnKind = 'desk' | 'chair' | 'bench' | 'shelf' | 'table' | 'plant' | 'board' | 'sofa' | 'stall' | 'sink' | 'counter'
export const FURN_H: Record<FurnKind, number> = { desk: 0.3, chair: 0.18, bench: 0.34, shelf: 0.62, table: 0.28, plant: 0.42, board: 0.04, sofa: 0.22, stall: 0.7, sink: 0.3, counter: 0.36 }
export type Furniture = Map<FurnKind, Vec2[][]>

const MAX_PER_ROOM = 140

function inPoly(x: number, z: number, p: Vec2[]) {
  let c = false
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, zi] = p[i], [xj, zj] = p[j]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c
  }
  return c
}
function area(p: Vec2[]) { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1] } return Math.abs(a) / 2 }
function rng(seed: number) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296 } }

export function furnish(polys: Vec2[][], cls: string[], names: string[]): Furniture {
  const out: Furniture = new Map()
  for (let ri = 0; ri < polys.length; ri++) {
    const poly = polys[ri], A = area(poly)
    let c = cls[ri]
    if (poly.length < 3 || A < 5 || A > 1500 || c === 'r-lift' || c === 'r-stair' || c === 'r-corr') continue
    // Lift lobbies stay empty. Their names ("W1 L1 Lift Lobby 2") read as a lift, and a lift never claims an outline
    // over 90 m2, so a large lift lobby came through as a plain room and was given desks or a meeting table.
    if (/\blift\b/.test((names[ri] ?? '').toLowerCase())) continue
    // a corridor nobody labelled (big but narrow: under 2.8 m wide on average, like the engine's corridor test) gets
    // nothing - otherwise it was furnished as a long classroom
    let per = 0; for (let i = 0; i < poly.length; i++) { const q = poly[(i + 1) % poly.length]; per += Math.hypot(q[0] - poly[i][0], q[1] - poly[i][1]) }
    if (A > 40 && (2 * A) / per < 2.8) continue
    // the room's own frame: u along its longest edge, v across it
    let best = 0, ux = 1, uz = 0
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length], d = Math.hypot(q[0] - p[0], q[1] - p[1])
      if (d > best) { best = d; ux = (q[0] - p[0]) / d; uz = (q[1] - p[1]) / d }
    }
    const vx = -uz, vz = ux
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity
    for (const [x, z] of poly) { const a = x * ux + z * uz, b = x * vx + z * vz; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b) }
    const L = a1 - a0, W = b1 - b0
    if (L < 2 || W < 2) continue
    const ox = ux * a0 + vx * b0, oz = uz * a0 + vz * b0
    const w = (a: number, b: number): Vec2 => [ox + ux * a + vx * b, oz + uz * a + vz * b]
    let cx = 0, cz = 0; for (const p of poly) { cx += p[0]; cz += p[1] }
    const r = rng(Math.round(cx * 7.3) * 73856093 ^ Math.round(cz * 5.1) * 19349663 ^ ri)
    let n = 0
    const put = (k: FurnKind, shape: Vec2[]) => {
      if (n >= MAX_PER_ROOM) return
      for (const [x, z] of shape) if (!inPoly(x, z, poly)) return // keep everything inside the walls (L-shaped rooms)
      n++
      let l = out.get(k); if (!l) out.set(k, l = []); l.push(shape)
    }
    const box = (k: FurnKind, a: number, b: number, da: number, db: number) => put(k, [w(a, b), w(a + da, b), w(a + da, b + db), w(a, b + db)])
    const disc = (k: FurnKind, a: number, b: number, rad: number) => { const s: Vec2[] = []; for (let i = 0; i < 8; i++) { const t = (i / 8) * Math.PI * 2; s.push(w(a + Math.cos(t) * rad, b + Math.sin(t) * rad)) } put(k, s) }
    const nm = (names[ri] ?? '').toLowerCase(), m = 0.55
    // generic 'Space' rooms are used as all sorts: some get a teaching layout instead of an office one
    if (c === 'r-office' && /\bspace\b/.test(nm) && r() < 0.4) c = 'r-room'
    // a plant in a free corner now and then
    const plant = () => { if (r() < 0.55) { const corner = Math.floor(r() * 4); disc('plant', corner & 1 ? L - 0.55 : 0.55, corner & 2 ? W - 0.55 : 0.55, 0.28) } }

    if (c === 'r-toilet') {
      // cubicles along one long side, basins along the other
      const depth = Math.min(1.5, W * 0.45), side = r() < 0.5
      const bS = side ? 0 : W - depth
      for (let a = 0.2; a + 1 <= L - 0.2; a += 1) box('stall', a, bS, 0.06, depth)
      box('stall', Math.min(L - 0.26, 0.2 + Math.floor((L - 0.4) / 1) * 1), bS, 0.06, depth)
      const bB = side ? W - 0.5 : 0
      box('counter', 0.3, bB, Math.max(0.6, L * 0.5), 0.5)
      for (let a = 0.6; a < 0.3 + L * 0.5 - 0.2; a += 0.8) disc('sink', a, bB + 0.25, 0.16)
    } else if (c === 'r-food') {
      const round = r() < 0.6, sp = round ? 2.3 : 2.1
      for (let a = 1.3; a <= L - 1.2; a += sp) for (let b = 1.3; b <= W - 1.2; b += sp) {
        if (round) { disc('table', a, b, 0.48); for (let i = 0; i < 4; i++) { const t = (i / 4) * Math.PI * 2 + Math.PI / 4; box('chair', a + Math.cos(t) * 0.8 - 0.18, b + Math.sin(t) * 0.8 - 0.18, 0.36, 0.36) } }
        else { box('table', a - 0.45, b - 0.45, 0.9, 0.9); for (const [da, db] of [[-0.85, -0.18], [0.49, -0.18], [-0.18, -0.85], [-0.18, 0.49]]) box('chair', a + da, b + db, 0.36, 0.36) }
      }
      if (L > 8) box('counter', 0.25, W - 0.85, Math.min(L * 0.4, 8), 0.6)
    } else if (c === 'r-lib') {
      // stacks across the room, reading tables in the rest
      const stackEnd = L * (0.45 + r() * 0.15)
      for (let a = 0.8; a + 0.5 <= stackEnd; a += 1.7) box('shelf', a, m + 0.3, 0.5, W - 2 * m - 1.2)
      for (let a = stackEnd + 0.8; a + 1.8 <= L - m; a += 2.8) for (let b = 1; b + 1 <= W - m; b += 2.6) {
        box('table', a, b, 1.8, 0.9); for (const t of [0.15, 1.15]) { box('chair', a + t, b - 0.5, 0.4, 0.38); box('chair', a + t, b + 1.02, 0.4, 0.38) }
      }
      for (let a = 0.6; a < L - 0.6; a += 2.4) box('shelf', a, W - 0.45, 2, 0.35)
    } else if (c === 'r-lab') {
      // benches along both long walls, islands down the middle (lengthwise or across, per room)
      const bd = 0.75
      box('bench', m, 0.15, L - 2 * m, bd); box('bench', m, W - 0.15 - bd, L - 2 * m, bd)
      for (let a = m + 0.4; a < L - m - 0.4; a += 1.1) { box('chair', a, 0.15 + bd + 0.15, 0.34, 0.34); box('chair', a, W - 0.15 - bd - 0.49, 0.34, 0.34) }
      const mid = W - 2 * (0.15 + bd) - 2.2
      if (mid > 1.4) {
        if (r() < 0.5) for (let b = 0.15 + bd + 1.1; b + 1.4 <= W - 0.15 - bd - 1.1; b += 2.8) for (let a = 1.4; a + 2 <= L - 1.4; a += 6) box('bench', a, b, Math.min(4.8, L - 1.4 - a), 1.4)
        else for (let a = 1.4; a + 1.4 <= L - 1.4; a += 3) box('bench', a, 0.15 + bd + 1.1, 1.4, mid)
      }
      box('shelf', 0.12, W * 0.3, 0.4, W * 0.4)
    } else if (c === 'r-office') {
      if (A < 16) { // one person's office
        box('desk', L - 1.7, 0.25, 1.4, 0.7); box('chair', L - 1.2, 1.05, 0.42, 0.42); box('shelf', 0.2, 0.2, 0.4, Math.min(W - 0.4, 1.8)); plant()
      } else {
        const v = r()
        if (v < 0.35) { // pods of four
        for (let a = 1.2; a + 2.8 <= L - 0.6; a += 4.2) for (let b = 1.1; b + 1.4 <= W - 0.8; b += 3.4) {
          box('desk', a, b, 1.4, 0.7); box('desk', a + 1.4, b, 1.4, 0.7); box('desk', a, b + 0.7, 1.4, 0.7); box('desk', a + 1.4, b + 0.7, 1.4, 0.7)
          for (const da of [0.5, 1.9]) { box('chair', a + da, b - 0.55, 0.42, 0.42); box('chair', a + da, b + 1.53, 0.42, 0.42) }
        }
        plant()
        } else if (v < 0.6) { // open-plan rows of bench desks, facing pairs
          for (let b = 1.2; b + 1.6 <= W - 0.9; b += 3.6) for (let a = 0.9; a + 1.2 <= L - 0.9; a += 1.3) {
            box('desk', a, b, 1.2, 0.8); box('desk', a, b + 0.8, 1.2, 0.8); box('chair', a + 0.4, b - 0.5, 0.42, 0.42); box('chair', a + 0.4, b + 1.68, 0.42, 0.42)
          }
          disc('plant', L - 0.55, 0.55, 0.3)
        } else if (v < 0.8) { // desks along the walls, a meeting table in the middle
          for (let a = 0.4; a + 1.4 <= L - 0.4; a += 1.6) { box('desk', a, 0.15, 1.4, 0.7); box('chair', a + 0.5, 0.95, 0.42, 0.42) }
          for (let a = 0.4; a + 1.4 <= L - 0.4; a += 1.6) { box('desk', a, W - 0.85, 1.4, 0.7); box('chair', a + 0.5, W - 1.37, 0.42, 0.42) }
          if (W > 5) { const tl = Math.min(3.6, L * 0.4); box('table', L / 2 - tl / 2, W / 2 - 0.55, tl, 1.1); for (let a = L / 2 - tl / 2 + 0.3; a + 0.4 <= L / 2 + tl / 2; a += 0.9) { box('chair', a, W / 2 - 1.05, 0.4, 0.4); box('chair', a, W / 2 + 0.65, 0.4, 0.4) } }
        } else { // breakout / lounge: round tables, a pair of sofas, plants
          for (let a = 1.5; a <= L * 0.6; a += 2.6) for (let b = 1.5; b <= W - 1.4; b += 2.6) { disc('table', a, b, 0.5); for (let i = 0; i < 3; i++) { const t = (i / 3) * Math.PI * 2; box('chair', a + Math.cos(t) * 0.85 - 0.18, b + Math.sin(t) * 0.85 - 0.18, 0.36, 0.36) } }
          const sa = L * 0.6 + 1, sl = Math.min(2.2, L - sa - 0.6)
          if (sl > 1.2 && W > 3.5) { box('sofa', sa, W / 2 - 1.6, sl, 0.8); box('sofa', sa, W / 2 + 0.8, sl, 0.8); box('table', sa + sl / 2 - 0.45, W / 2 - 0.4, 0.9, 0.8) }
          disc('plant', 0.55, 0.55, 0.3); disc('plant', L - 0.55, W - 0.55, 0.3)
        }
      }
    } else if (c === 'r-lobby') {
      if (A < 12 || /\blift\b/.test(nm)) continue // lift lobbies stay clear: people wait and walk through there
      const sofaL = Math.min(2.2, L * 0.3), a = L * (0.2 + r() * 0.5), b = W / 2
      box('sofa', a - sofaL / 2, b - 1.5, sofaL, 0.75); box('sofa', a - sofaL / 2, b + 0.75, sofaL, 0.75); box('table', a - 0.5, b - 0.4, 1, 0.8)
      disc('plant', 0.55, 0.55, 0.3); disc('plant', L - 0.55, W - 0.55, 0.3)
    } else if (c === 'r-store') {
      for (let a = 0.2; a + 1.8 <= L - 0.2; a += 2) { box('shelf', a, 0.15, 1.8, 0.5); if (W > 2.6) box('shelf', a, W - 0.65, 1.8, 0.5) }
    } else if (/meeting|discussion|conference|board/.test(nm) || (A < 28 && r() < 0.35)) {
      // meeting room: one table, chairs round it, a screen on the end wall
      const tl = Math.max(1.6, L - 2.4), tw = Math.min(1.3, W - 1.8)
      if (tw > 0.6) {
        box('table', 1.2, W / 2 - tw / 2, tl, tw)
        for (let a = 1.5; a + 0.4 <= 1.2 + tl - 0.2; a += 0.95) { box('chair', a, W / 2 - tw / 2 - 0.55, 0.42, 0.42); box('chair', a, W / 2 + tw / 2 + 0.13, 0.42, 0.42) }
        box('board', 0.12, W * 0.25, 0.1, W * 0.5)
      }
      plant()
    } else {
      // teaching rooms: the front is the end wall at a = 0 (a board, a lecturer's desk); the rest varies
      const big = /lecture|theatre|auditorium/.test(nm) || (A > 220 && !/\bspace\b/.test(nm))
      box('board', 0.12, W * 0.18, 0.1, W * 0.64)
      box('desk', 0.8, W / 2 - 0.8, 0.7, 1.6)
      const v = big ? 0 : A < 40 ? (r() < 0.5 ? 2 : 1) : r() < 0.55 ? 1 : 3
      if (v === 0) { // long rows with two aisles
        const ai = W / 3
        for (let a = 2.6; a + 0.5 <= L - 0.6; a += 1.15) for (const [s, e] of [[0.5, ai - 0.6], [ai + 0.6, 2 * ai - 0.6], [2 * ai + 0.6, W - 0.5]]) if (e - s > 0.8) box('bench', a, s, 0.45, e - s)
      } else if (v === 1) { // rows of paired desks, aisle in the middle
        for (let a = 2.4; a + 1.0 <= L - 0.6; a += 1.5) for (let b = 0.6; b + 1.3 <= W - 0.6; b += 1.6) {
          if (Math.abs(b + 0.65 - W / 2) < 0.7) continue
          box('desk', a, b, 0.55, 1.3); box('chair', a + 0.68, b + 0.2, 0.4, 0.4); box('chair', a + 0.68, b + 0.7, 0.4, 0.4)
        }
      } else if (v === 2) { // U of desks round the walls
        for (let a = 2.2; a + 1.2 <= L - 0.3; a += 1.3) { box('desk', a, 0.15, 1.2, 0.6); box('chair', a + 0.4, 0.85, 0.4, 0.4); box('desk', a, W - 0.75, 1.2, 0.6); box('chair', a + 0.4, W - 1.25, 0.4, 0.4) }
        for (let b = 1; b + 1.2 <= W - 1; b += 1.3) { box('desk', L - 0.75, b, 0.6, 1.2); box('chair', L - 1.25, b + 0.4, 0.4, 0.4) }
      } else { // group tables of six
        for (let a = 2.6; a + 1.8 <= L - 0.8; a += 3.2) for (let b = 1; b + 1.1 <= W - 0.8; b += 2.8) {
          box('table', a, b, 1.8, 1.1)
          for (const da of [0.15, 0.7, 1.25]) { box('chair', a + da, b - 0.5, 0.4, 0.4); box('chair', a + da, b + 1.2, 0.4, 0.4) }
        }
      }
      plant()
    }
  }
  return out
}
