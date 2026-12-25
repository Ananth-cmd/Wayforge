/*!
 * \file campusTextures.ts
 * \brief Material textures for the 3D campus view (Campus3D.tsx)
 *
 * Each texture is one repeating tile of a façade, drawn on a canvas at PX_PER_M
 * pixels per metre from photographs of the built campus, together with a
 * surface map of the same tile: green channel = roughness, blue channel =
 * metalness, as three.js reads them. Glass is smooth and partly metallic so
 * it reflects the sky and the buildings around it; precast, timber and
 * planting are rough. A tile is `w` metres along the wall by `h` metres high
 * and starts at ground level, so with uv = (metres along the wall / w,
 * height / h) the windows line up with the floors.
 *
 *   heart       W1, W3, W5, W6: fluted beige precast, staggered windows in
 *               white frames, each under a white hood with a red side (two
 *               floors per tile)
 *   court       E2, E5, E6: grey cladding, light slab bands, blue ribbon
 *               windows with mullions
 *   tower       E1: blue curtain-wall panel with mullion and transom
 *   auditorium  E3: light grey panels with dark slits and thin red lines
 *   sports      E4: timber battens
 *   green       green wall with pink-flowering creepers
 *   pv          roof with arrays of photovoltaic panels
 *   bridge      link bridge in its colour with a glass band
 *
 * describedTexture() draws a wall from a description (FacadeSpec): blocks that
 * have one, and the neighbouring buildings.
 *
 * Links: used by Campus3D.tsx; the finish of each block is chosen in
 * facades.ts.
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 *
 * Contribution: Ananthan Elangovan 100%
 *   - Façade, roof and surface textures of the 3D campus
 *
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 *
 * \date 2026-11-24
 * \copyright 2026 DigiPen Institute of Technology Singapore. All rights reserved.
 */

import * as THREE from 'three'
import { applyFacadeGrain } from './landmarks/renderPolish'
import type { FacadeSpec } from './types'

export const PX_PER_M = 48
export const FLOOR = 4.5 // storey height of the campus model, metres

export const COURT_BAND = 0.95 // height of the slab edge on the Campus Court blocks, metres

export type Tile = { w: number; h: number; map: THREE.CanvasTexture; surface: THREE.CanvasTexture }

// Surface values for the surface map: [roughness, metalness], 0..1.
const ROUGH: [number, number] = [0.85, 0]
const GLASS: [number, number] = [0.16, 0.22]
const MATT_METAL: [number, number] = [0.45, 0.5]

// A tile drawer gets two pens that draw rectangles in wall metres (x along the wall, y height above the tile's
// bottom, both measured from the bottom left), one on the colour canvas and one on the surface canvas.
type Pen = {
  rect: (x: number, y: number, w: number, h: number, colour: string | CanvasGradient, surface?: [number, number]) => void
  ellipse: (x: number, y: number, rx: number, ry: number, colour: string, surface?: [number, number]) => void
  glass: (y0: number, y1: number, top: string, bottom: string) => CanvasGradient
}

function tile(w: number, h: number, draw: (p: Pen) => void, base: string, baseSurface: [number, number] = ROUGH): Tile {
  const cw = Math.round(w * PX_PER_M), ch = Math.round(h * PX_PER_M)
  const make = () => { const c = document.createElement('canvas'); c.width = cw; c.height = ch; return c }
  const colour = make(), surface = make()
  // applyFacadeGrain reads the pixels back, which is much faster from a canvas kept in main memory
  const g = colour.getContext('2d', { willReadFrequently: true })!, s = surface.getContext('2d', { willReadFrequently: true })!
  const surf = ([r, m]: [number, number]) => `rgb(0, ${Math.round(r * 255)}, ${Math.round(m * 255)})`
  g.fillStyle = base; g.fillRect(0, 0, cw, ch)
  s.fillStyle = surf(baseSurface); s.fillRect(0, 0, cw, ch)
  const X = (x: number) => x * PX_PER_M, Y = (y: number) => (h - y) * PX_PER_M
  draw({
    rect: (x, y, rw, rh, c, sv) => {
      g.fillStyle = c; g.fillRect(X(x), Y(y + rh), rw * PX_PER_M, rh * PX_PER_M)
      if (sv) { s.fillStyle = surf(sv); s.fillRect(X(x), Y(y + rh), rw * PX_PER_M, rh * PX_PER_M) }
    },
    ellipse: (x, y, rx, ry, c, sv) => {
      g.fillStyle = c; g.beginPath(); g.ellipse(X(x), Y(y), rx * PX_PER_M, ry * PX_PER_M, 0, 0, Math.PI * 2); g.fill()
      if (sv) { s.fillStyle = surf(sv); s.beginPath(); s.ellipse(X(x), Y(y), rx * PX_PER_M, ry * PX_PER_M, 0, 0, Math.PI * 2); s.fill() }
    },
    glass: (y0, y1, top, bottom) => { const gr = g.createLinearGradient(0, Y(y1), 0, Y(y0)); gr.addColorStop(0, top); gr.addColorStop(1, bottom); return gr },
  })
  // Add subtle material variation to rough surfaces.
  applyFacadeGrain(g, s)
  const tex = (c: HTMLCanvasElement, srgb: boolean) => {
    const t = new THREE.CanvasTexture(c)
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.anisotropy = 8
    if (srgb) t.colorSpace = THREE.SRGBColorSpace
    return t
  }
  return { w, h, map: tex(colour, true), surface: tex(surface, false) }
}

// W1, W3, W5, W6: window x, y (bottom left of the glass), glass 1.3 x 2.0 m, white frame, white hood over the top and
// the left side, red on the right side
function hoodWindow(p: Pen, x: number, y: number) {
  const w = 1.3, h = 2.0
  p.rect(x - 0.09, y - 0.09, w + 0.18, h + 0.18, '#f5f3ef')
  p.rect(x, y, w, h, p.glass(y, y + h, '#3f5668', '#8ba6b8'), GLASS)
  p.rect(x + w / 2 - 0.03, y, 0.06, h, '#f5f3ef', ROUGH)
  p.rect(x - 0.28, y + h + 0.1, w + 0.7, 0.48, '#f7f5f0')
  p.rect(x + w + 0.1, y - 0.15, 0.20, h + 0.73, '#a9311f')
  p.rect(x - 0.28, y - 0.15, 0.14, h + 0.73, '#ebe7de')
  p.rect(x - 0.28, y + h + 0.04, w + 0.7, 0.06, '#a9a294')
}

export type TextureSet = Record<string, Tile>

// All textures, made once per page and shared.
let cache: TextureSet | null = null
export function campusTextures(): TextureSet {
  if (cache) return cache
  const set: TextureSet = {
    heart: tile(6, 2 * FLOOR, p => {
      for (let x = 0.15; x < 6; x += 0.3) p.rect(x, 0, 0.07, 2 * FLOOR, '#e0d6c5')
      p.rect(0, 0, 6, 0.1, '#cdc3b1'); p.rect(0, FLOOR, 6, 0.1, '#cdc3b1')
      hoodWindow(p, 0.4, 1.0); hoodWindow(p, 3.4, 1.0); hoodWindow(p, 1.9, FLOOR + 1.0); hoodWindow(p, 4.4, FLOOR + 1.0)
    }, '#efe6d7'),
    court: tile(9, FLOOR, p => {
      p.rect(0, 0, 9, COURT_BAND, '#eceeee'); p.rect(0, COURT_BAND / 2, 9, 0.04, '#c3c7c9')
      p.rect(0, 1.45, 9, 1.8, p.glass(1.45, 3.25, '#36557f', '#7fa3cc'), GLASS)
      for (let x = 0; x <= 9; x += 1.5) p.rect(x - 0.04, 1.45, 0.08, 1.8, '#d5d9dc', ROUGH)
      for (let x = 0; x <= 9; x += 3) p.rect(x - 0.02, 3.25, 0.04, FLOOR - 3.25, '#83898e')
      p.rect(0, FLOOR - 0.16, 9, 0.16, '#6f757a')
    }, '#a4a9ad'),
    tower: tile(1.5, FLOOR, p => {
      p.rect(0, 0, 1.5, FLOOR, p.glass(0, FLOOR, '#456a88', '#93b6d1'), GLASS)
      p.rect(0, 0, 1.5, 0.38, '#3b5870', MATT_METAL)
      p.rect(0, 0, 0.07, FLOOR, '#d9e4ec', MATT_METAL)
      p.rect(0, 0.38, 1.5, 0.04, '#c4d3de', MATT_METAL)
    }, '#6f93b0', GLASS),
    auditorium: tile(6, FLOOR, p => {
      for (let x = 0; x < 6; x += 1.5) p.rect(x, 0, 0.04, FLOOR, '#8f9497')
      for (const x of [1.9, 4.9]) p.rect(x, 0, 0.32, FLOOR, '#2f363c')
      for (const x of [0.75, 3.75]) p.rect(x, 0, 0.09, FLOOR, '#c9402e')
    }, '#b9bdbf', [0.6, 0.1]),
    sports: tile(1, FLOOR, p => {
      for (let x = 0; x < 1; x += 0.25) p.rect(x, 0, 0.05, FLOOR, '#7f5a35')
      p.rect(0, 0, 1, 0.3, '#6d4c2f')
    }, '#b4854f'),
    green: tile(2, 2, p => {
      p.ellipse(0.4, 1.6, 0.4, 0.3, '#74b05c'); p.ellipse(1.4, 1.3, 0.45, 0.32, '#74b05c')
      p.ellipse(0.8, 0.6, 0.42, 0.3, '#74b05c'); p.ellipse(1.7, 0.3, 0.35, 0.28, '#74b05c')
      p.ellipse(1.0, 1.1, 0.25, 0.18, '#2c5f2a'); p.ellipse(0.2, 0.3, 0.22, 0.16, '#2c5f2a')
      p.ellipse(0.6, 1.4, 0.07, 0.07, '#d98bb0'); p.ellipse(1.5, 0.8, 0.07, 0.07, '#d98bb0'); p.ellipse(0.3, 0.8, 0.06, 0.06, '#d98bb0')
    }, '#4f8c44'),
    // Plain concrete roof without solar panel patterns.
    pv: tile(14, 10, () => {}, '#dedbd2', ROUGH),
  }
  cache = set
  return set
}

// Link bridge texture in the bridge colour: solid body with a glass band, one floor high. Cached per colour.
const bridgeCache = new Map<string, Tile>()
export function bridgeTexture(colour: string): Tile {
  let t = bridgeCache.get(colour)
  if (!t) {
    t = tile(4, FLOOR, p => {
      p.rect(0, 1.0, 4, 2.2, p.glass(1.0, 3.2, '#4d5d66', '#a0b2bb'), GLASS)
      for (let x = 0; x < 4; x += 1) p.rect(x, 1.0, 0.06, 2.2, colour, ROUGH)
    }, colour)
    bridgeCache.set(colour, t)
  }
  return t
}

// ---- wall texture from a description (Building.blockFacades) ----

export const DESCRIBED_FLOORS = 2 // floors per tile, so staggered windows repeat correctly
export type DescribedTile = Tile & { bay: number } // bay: distance between windows, metres. The tile is a whole number of bays wide

// `colour` mixed with black (amount < 0) or white (amount > 0), amount -1..1
const shade = (colour: string, amount: number) => `#${new THREE.Color(colour).lerp(new THREE.Color(amount < 0 ? '#000000' : '#ffffff'), Math.abs(amount)).getHexString()}`
// step closest to `wanted` that divides `length` evenly, so the pattern repeats without a seam
const fit = (length: number, wanted: number) => length / Math.max(1, Math.round(length / wanted))

// One tile of a described wall, DESCRIBED_FLOORS floors high. Cached per description and floor height.
const describedCache = new Map<string, DescribedTile>()
export function describedTexture(spec: FacadeSpec, floorHeight: number): DescribedTile {
  const floor = Math.max(2, Math.min(6, floorHeight)) // same limits as the backend; bounds the canvas size
  const id = `${floor}${JSON.stringify(spec)}`
  const hit = describedCache.get(id)
  if (hit) return hit
  const win = spec.windows, bay = win?.spacing ?? spec.fins?.spacing ?? 3
  const bays = Math.max(2, Math.round(9 / bay)), W = bays * bay
  const t = tile(W, DESCRIBED_FLOORS * floor, p => {
    for (let f = 0; f < DESCRIBED_FLOORS; f++) {
      const y0 = f * floor
      p.rect(0, y0, W, 0.05, shade(spec.wall, -0.25)) // joint between two floors
      if (spec.band) {
        p.rect(0, y0, W, spec.band.height, spec.band.colour)
        p.rect(0, y0 + floor - 0.12, W, 0.12, shade(spec.wall, -0.35)) // shadow under the slab above
      }
      if (win) {
        const full = win.style === 'full', separate = win.style === 'separate'
        const y = y0 + (full ? spec.band?.height ?? 0 : win.sill), h = full ? y0 + floor - y : win.height
        const w = separate ? win.width : bay, offset = separate ? (bay - w) / 2 + (win.staggered && f % 2 ? bay / 2 : 0) : 0
        // starts one pane early: a staggered window cut off at the right edge continues at the left edge of the tile
        for (let i = -1; i < bays; i++) {
          const x = i * bay + offset
          if (separate) p.rect(x - 0.08, y - 0.08, w + 0.16, h + 0.16, win.frame)
          p.rect(x, y, w, h, p.glass(y, y + h, shade(win.glass, -0.35), shade(win.glass, 0.3)), GLASS)
          // blinds at varying heights, matching on both sides of the seam
          const blind = full ? 0 : [0, 0.3, 0, 0.15, 0.5, 0, 0.22][(((i + bays) % bays) * 3 + f * 2) % 7]
          if (blind) p.rect(x, y + h * (1 - blind), w, h * blind, 'rgba(236, 234, 226, 0.42)')
          p.rect(x, y + h - 0.1, w, 0.1, 'rgba(18, 24, 28, 0.4)') // shadow of the window recess
          p.rect(x + (separate ? w / 2 : 0) - 0.03, y, 0.06, h, win.frame, ROUGH)
          if (!separate && !full) { p.rect(x, y - 0.06, w, 0.06, win.frame); p.rect(x, y + h, w, 0.06, win.frame) }
          if (separate && win.hood) {
            p.rect(x - 0.24, y + h + 0.08, w + 0.6, 0.48, win.hood)
            p.rect(x - 0.24, y + h + 0.5, w + 0.6, 0.06, shade(win.hood, 0.3))
            p.rect(x + w + 0.08, y - 0.12, 0.28, h + 0.68, shade(win.hood, -0.3))
            p.rect(x - 0.24, y - 0.12, 0.14, h + 0.68, shade(win.hood, -0.15))
          }
        }
      }
      if (spec.slats) for (let s = fit(floor, spec.slats.spacing), y = y0; y < y0 + floor - 0.01; y += s) {
        p.rect(0, y, W, spec.slats.height, spec.slats.colour)
        p.rect(0, y, W, spec.slats.height * 0.2, shade(spec.slats.colour, -0.35))
      }
      if (spec.planting) for (let i = 0, s = fit(W, 0.55); i * s < W - 0.01; i++) {
        p.ellipse((i + 0.5) * s, y0 + (spec.band?.height ?? 0) + 0.35 + (i % 3) * 0.08, s * 0.6, 0.42, ['#4f8b3f', '#5c9a47', '#3f7434'][i % 3])
      }
    }
    if (spec.fins) for (let s = fit(W, spec.fins.spacing), x = 0; x < W - 0.01; x += s) {
      p.rect(x, 0, spec.fins.width, DESCRIBED_FLOORS * floor, spec.fins.colour)
      p.rect(x + spec.fins.width, 0, 0.05, DESCRIBED_FLOORS * floor, shade(spec.fins.colour, -0.5))
    }
  }, spec.wall)
  const out = { ...t, bay }
  describedCache.set(id, out)
  return out
}
