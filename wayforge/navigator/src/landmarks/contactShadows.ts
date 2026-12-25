/*!
 * \file contactShadows.ts
 * \brief Ground of the campus exterior: surfaces and soft shading around the buildings.
 * The pieces of groundPieces() (surroundings.ts) become one mesh. Every surface
 * has a colour and a small repeating texture; a map of the whole site adds
 * large patches of lighter and darker ground and the shade next to buildings.
 * All textures are generated from fixed seeds. The shading is an artistic
 * approximation, not a ray-traced lighting solution.
 * AI declaration: ChatGPT assisted with implementation and comments. Claude
 * Opus was used as a support tool for debugging and build infrastructure.
 */
import * as THREE from 'three'
import type { GroundPiece, Surface } from '../surroundings'
import type { Site, Vec2 } from '../types'

type Own = <T extends { dispose: () => void }>(resource: T) => T

const TILE = 256 // size of a texture, pixels; phones use a smaller copy of the same pattern

// Brightness of a surface at a pixel of its texture, 0 for the plain colour. l, m and f are noise in large, medium and
// fine lumps, g is grain; all lie between -0.5 and 0.5.
type Tone = (x: number, y: number, l: number, m: number, f: number, g: number) => number

// `metres`: size of the texture along and across; `patchy`: strength of the large patches, 0 to 1; `warm`: strength of
// the shift between yellow and blue. The textures are in the order of this list.
const LOOK: Record<Surface, { colour: string; metres: Vec2; patchy: number; warm?: number; tone: Tone }> = {
  grass: { colour: '#879d5a', metres: [17, 17], patchy: 1, warm: 0.3, tone: (_x, _y, l, m, f, g) => l * 0.1 + m * 0.14 + f * 0.34 + g * 0.3 },
  soil: { colour: '#66704a', metres: [11, 11], patchy: 0.6, warm: 0.3, tone: (_x, _y, _l, m, f, g) => m * 0.7 + f * 0.6 + g * 0.2 },
  // mown in stripes
  lawn: { colour: '#8fab66', metres: [12, 12], patchy: 0.3, tone: (x, _y, _l, m, f, g) => (x % 64 < 32 ? 0.025 : -0.025) + m * 0.08 + f * 0.24 + g * 0.14 },
  // large slabs in a few greys, with a dark band every other slab
  paving: { colour: '#cfccc4', metres: [12.8, 12.8], patchy: 0.25, tone: (x, y, _l, m, _f, g) => (x % 128 < 10 ? -0.24 : slab(x, y, 64, 64, 0.26)) + m * 0.06 + g * 0.06 },
  granite: { colour: '#d0cec7', metres: [9.6, 9.6], patchy: 0.25, tone: (x, y, _l, _m, _f, g) => (x % 128 < 12 ? -0.2 : slab(x, y, 32, 16, 0.16)) + g * 0.08 },
  // worn wheel tracks on both sides of the middle of a lane
  asphalt: { colour: '#918c87', metres: [6.6, 6.6], patchy: 0.4, tone: (_x, y, _l, m, f, g) => 0.035 * Math.cos((y / TILE) * Math.PI * 8) + m * 0.06 + f * 0.08 + g * 0.12 },
  concrete: { colour: '#dad4c6', metres: [6, 6], patchy: 0.3, tone: (x, _y, _l, m, _f, g) => (x % 64 < 2 ? -0.16 : (hash(x >> 6, 0, 52) - 0.5) * 0.07) + m * 0.06 + g * 0.09 },
  cycle: { colour: '#ab5557', metres: [6, 6], patchy: 0.3, tone: (x, _y, _l, m, _f, g) => (x % 128 < 2 ? -0.12 : 0) + m * 0.08 + g * 0.1 },
  // boards half a metre wide
  deck: { colour: '#8d7a72', metres: [4, 4], patchy: 0.2, tone: (_x, y, _l, m, _f, g) => (y % 32 < 3 ? -0.2 : (hash(0, y >> 5, 53) - 0.5) * 0.14) + m * 0.08 + g * 0.08 },
  stone: { colour: '#a39d90', metres: [7, 7], patchy: 0.5, tone: (_x, _y, _l, m, f, g) => m * 0.5 + f * 0.8 + g * 0.15 },
}
const SURFACES = Object.keys(LOOK) as Surface[]
// Light of the sky on level ground. It is the same everywhere, so the ground takes it as a constant instead of reading
// the environment map for every pixel.
const SKY_LIGHT = 'vec3(0.231, 0.363, 0.582)'

// A deterministic, periodic hash. Identical data gives identical textures.
function hash(x: number, y: number, seed: number) {
  let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1274126177)
  n = Math.imul(n ^ (n >>> 13), 1274126177)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295
}

// Tone of one slab of a paved surface, darker in the joints. Every other row is shifted by half a slab.
function slab(x: number, y: number, width: number, height: number, spread: number) {
  const row = Math.floor(y / height), across = x + (row % 2) * width * 0.5
  return across % width < 1 || y % height < 1 ? -0.16 : (hash(Math.floor(across / width) % Math.round(TILE / width), row, 51) - 0.5) * spread
}

// Smooth repeating noise from -0.5 to 0.5, `cells` lumps across the image.
function noiseImage(cells: number, seed: number, size = TILE) {
  const out = new Float32Array(size * size), smooth = new Float32Array(size), cell = new Int32Array(size)
  for (let i = 0; i < size; i++) { const p = (i * cells) / size, f = p - Math.floor(p); cell[i] = Math.floor(p); smooth[i] = f * f * (3 - 2 * f) }
  const lattice = new Float32Array(cells * cells)
  for (let i = 0; i < lattice.length; i++) lattice[i] = hash(i % cells, Math.floor(i / cells), seed) - 0.5
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = cell[x], j = cell[y] * cells, i2 = (i + 1) % cells, j2 = ((cell[y] + 1) % cells) * cells, u = smooth[x], v = smooth[y]
    out[y * size + x] = (lattice[j + i] * (1 - u) + lattice[j + i2] * u) * (1 - v) + (lattice[j2 + i] * (1 - u) + lattice[j2 + i2] * u) * v
  }
  return out
}

// One texture layer per surface, `size` pixels wide and high. A value of 0.5 leaves the colour of the surface as it is.
function surfaceTextures(size: number, own: Own) {
  const pixels = size * size, unit = TILE / size, data = new Uint8Array(pixels * 4 * SURFACES.length), grain = new Float32Array(pixels)
  const shiftX = noiseImage(7, 61, size), shiftY = noiseImage(7, 67, size)
  for (let i = 0; i < pixels; i++) grain[i] = hash(i, 0, 1) - 0.5
  // the noise is read from shifted places, which bends its square lumps into irregular ones
  const [large, medium, fine] = [[9, 11], [20, 23], [72, 37]].map(([cells, seed]) => {
    const image = noiseImage(cells, seed, size), shifted = (v: number, by: number) => (v + Math.round((by * 26) / unit)) & (size - 1)
    return image.map((_, i) => image[shifted(Math.floor(i / size), shiftY[i]) * size + shifted(i % size, shiftX[i])])
  })
  SURFACES.forEach((surface, layer) => {
    const { tone, warm = 0 } = LOOK[surface]
    for (let i = 0; i < pixels; i++) {
      const l = large[i], m = medium[i], f = fine[i], k = (layer * pixels + i) * 4
      const light = 127.5 * (1 + tone((i % size) * unit, Math.floor(i / size) * unit, l, m, f, grain[(i + layer * 4999) % pixels])), shift = warm * (l * 0.33 + m * 0.3 + f * 0.4)
      data[k] = Math.min(255, light * (1 + shift)); data[k + 1] = light; data[k + 2] = light * (1 - shift); data[k + 3] = 255
    }
  })
  const texture = own(new THREE.DataArrayTexture(data, size, size, SURFACES.length))
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.generateMipmaps = true
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.anisotropy = 2
  texture.needsUpdate = true
  return texture
}

/**
 * Map of the whole site, placed by the ground's uv (world x, z in metres). Red: shade next to the buildings and under the
 * woods, from their blurred outlines. Green and blue: two sets of large patches.
 */
function siteMap(bounds: [number, number, number, number], footprints: Vec2[][], woods: Vec2[][], own: Own) {
  const [x0, z0, x1, z1] = bounds, width = x1 - x0, height = z1 - z0
  if (![width, height].every(v => Number.isFinite(v) && v > 0)) return null
  // Use a proportional canvas so the blur has the same scale along both axes.
  const scale = Math.min(1536 / Math.max(width, height), 4)
  const layer = () => {
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(width * scale); canvas.height = Math.ceil(height * scale)
    return canvas.getContext('2d')
  }
  const g = layer()
  if (!g) return null

  // patches of roughly 45, 18 and 7 metres; the image covers 180 m and repeats
  const size = 192, image = g.createImageData(size, size), a = noiseImage(4, 3, size), b = noiseImage(10, 5, size), c = noiseImage(26, 7, size)
  for (let i = 0; i < size * size; i++) {
    const j = (i * 61 + 7919) % (size * size)
    image.data[i * 4] = 255
    image.data[i * 4 + 1] = 128 + 255 * (a[i] * 0.55 + b[i] * 0.4 + c[i] * 0.3)
    image.data[i * 4 + 2] = 128 + 255 * (b[size * size - 1 - i] * 0.6 + c[i] * 0.35) + (hash(j, i, 9) - 0.5) * 6
    image.data[i * 4 + 3] = 255
  }
  const patch = document.createElement('canvas')
  patch.width = patch.height = size
  patch.getContext('2d')?.putImageData(image, 0, 0)
  const pattern = g.createPattern(patch, 'repeat')
  pattern?.setTransform(new DOMMatrix().scale((180 * scale) / size))
  g.fillStyle = pattern ?? '#ff8080'
  g.fillRect(0, 0, g.canvas.width, g.canvas.height)

  // darkens the ground around the outlines, once per [strength, blur in metres]
  g.globalCompositeOperation = 'multiply'
  for (const [rings, shades] of [[footprints, [[0.3, 2.8], [0.32, 0.9]]], [woods, [[0.6, 2.5]]]] as const) {
    const shade = rings.length ? layer() : null
    if (!shade) continue
    shade.fillStyle = '#00ffff' // multiplied with the map, this darkens the red channel only
    for (const ring of rings) {
      shade.beginPath()
      ring.forEach(([x, z], i) => (i ? shade.lineTo((x - x0) * scale, (z - z0) * scale) : shade.moveTo((x - x0) * scale, (z - z0) * scale)))
      shade.closePath()
      shade.fill()
    }
    for (const [alpha, metres] of shades) {
      g.globalAlpha = alpha
      g.filter = `blur(${Math.max(0.5, metres * scale)}px)`
      g.drawImage(shade.canvas, 0, 0)
    }
  }

  const texture = own(new THREE.CanvasTexture(g.canvas))
  // Canvas top corresponds to z0; the ground UV is [world x, world z].
  texture.flipY = false
  texture.repeat.set(1 / width, 1 / height)
  texture.offset.set(-x0 / width, -z0 / height)
  return texture
}

export function createGround(pieces: GroundPiece[], site: Site, footprints: Vec2[][], own: Own, touch = false): THREE.Mesh {
  const position: number[] = [], normal: number[] = [], uv: number[] = [], tile: number[] = [], colour: number[] = []
  const tint = new THREE.Color()
  // Top layer first: the depth test then discards the hidden layers underneath before they are shaded.
  for (const piece of pieces.map((p, i) => ({ p, i })).sort((a, b) => b.p.y - a.p.y || a.i - b.i).map(x => x.p)) {
    const { poly, y, surface } = piece, look = LOOK[surface], layer = SURFACES.indexOf(surface)
    let triangles = [[0, 1, 2], [0, 2, 3]]
    if (!piece.tile) try { triangles = THREE.ShapeUtils.triangulateShape(poly.map(([x, z]) => new THREE.Vector2(x, z)), []) } catch { continue }
    tint.set(look.colour)
    // all triangles face up; the far side of a sharp bend can turn one over
    for (const [a, b, c] of triangles) for (const k of (poly[b][0] - poly[a][0]) * (poly[c][1] - poly[a][1]) > (poly[b][1] - poly[a][1]) * (poly[c][0] - poly[a][0]) ? [a, b, c] : [a, c, b]) {
      const [x, z] = poly[k], [s, t] = piece.tile?.[k] ?? poly[k]
      position.push(x, y, -z); normal.push(0, 1, 0); uv.push(x, z)
      tile.push(s / look.metres[0], t / look.metres[1], layer, look.patchy)
      colour.push(tint.r, tint.g, tint.b)
    }
  }
  const geometry = own(new THREE.BufferGeometry())
  for (const [name, values, size] of [['position', position, 3], ['normal', normal, 3], ['uv', uv, 2], ['tile', tile, 4], ['color', colour, 3]] as const)
    geometry.setAttribute(name, new THREE.Float32BufferAttribute(values, size))

  const material = own(new THREE.MeshLambertMaterial({ vertexColors: true, map: siteMap(site.bounds, footprints, site.areas.filter(a => a.kind === 'trees').map(a => a.polygon), own) }))
  const tiles = { value: surfaceTextures(touch ? TILE / 2 : TILE, own) }
  material.onBeforeCompile = shader => {
    shader.uniforms.tiles = tiles
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 tile;\nvarying vec4 vTile;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvTile = tile;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform mediump sampler2DArray tiles;\nvarying vec4 vTile;')
      .replace('#include <map_fragment>', `diffuseColor.rgb *= 2.0 * texture(tiles, vTile.xyz).rgb;
#ifdef USE_MAP
  vec3 site = texture2D(map, vMapUv).rgb;
  diffuseColor.rgb *= site.r * (1.0 + vTile.w * 0.55 * (site.b - 0.5));
  // grass and other growth turns yellow in dry patches
  diffuseColor.rgb *= mix(vec3(0.94, 1.0, 0.98), vec3(1.3, 1.1, 0.94), vTile.w * vTile.w * smoothstep(0.35, 0.95, site.g));
#endif`)
      .replace('#include <lights_fragment_maps>', '')
      .replace('#include <aomap_fragment>', `reflectedLight.indirectDiffuse += ${SKY_LIGHT} * diffuseColor.rgb;`)
  }
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = 'Campus ground'
  mesh.receiveShadow = true
  return mesh
}
