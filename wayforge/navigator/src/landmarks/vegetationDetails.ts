/*!
 * \file vegetationDetails.ts
 * \brief Trees, palms and shrubs of the campus exterior.
 * Foliage is drawn as clumps: small squares that always face the camera and
 * show a cluster of leaves with gaps between them. A crown is a few clumps
 * spread over a dome and shaded as one round shape, so a tree takes about 25
 * triangles. All clumps of the scene are one instanced mesh, all trunks another.
 * Positions come from surroundings.ts. The models are illustrative, not a
 * survey of actual species or tree dimensions.
 * AI declaration: ChatGPT assisted with implementation and comments. Claude
 * Opus was used as a support tool for debugging and build infrastructure.
 */
import * as THREE from 'three'
import { hash } from '../surroundings'
import type { Plant } from '../surroundings'

type Own = <T extends { dispose: () => void }>(resource: T) => T
type Range = [number, number]
type Model = { height: Range; radius: Range; flat: number; clumps: number; dome: number; size: number; cells: [number, number]; trunk: number; greens: string[] }

const GROUND = -0.24
const BARK = ['#8f887d', '#827b70', '#9d958a']
// Sizes in metres. `flat`: height of the crown dome relative to its radius; `dome`: how far down the clumps go, 1 to the
// middle of the crown and 2 around it; `size`: diameter of a clump relative to the crown radius; `cells`: the leaf
// textures it uses (leafTexture below); `trunk`: radius at the foot, 0 for none.
const MODELS: Record<Plant['kind'], Model> = {
  woodland: { height: [8, 14.5], radius: [4, 6.6], flat: 0.85, clumps: 6, dome: 1, size: 1.32, cells: [0, 1], trunk: 0.24, greens: ['#8fa980', '#9cb286', '#829b77', '#a5b986', '#799475', '#9aae7b'] },
  spreading: { height: [7.5, 11], radius: [4.8, 7.6], flat: 0.45, clumps: 12, dome: 1.2, size: 1, cells: [0, 1], trunk: 0.36, greens: ['#95ae81', '#a2b988', '#89a17a'] },
  young: { height: [4.4, 6.6], radius: [1.7, 2.7], flat: 1, clumps: 5, dome: 1.25, size: 1.2, cells: [2, 3], trunk: 0.11, greens: ['#a6be8a', '#b2c78c', '#97b07e', '#bccc88'] },
  golden: { height: [4.2, 6.4], radius: [1.8, 2.8], flat: 1, clumps: 5, dome: 1.25, size: 1.2, cells: [2, 3], trunk: 0.11, greens: ['#e0d46c', '#d4d172', '#c6ce78'] },
  palm: { height: [4.6, 7], radius: [2.7, 3.4], flat: 0.7, clumps: 1, dome: 0, size: 2, cells: [6, 7], trunk: 0.17, greens: ['#a1bc8a', '#afc590', '#94af80'] },
  bed: { height: [1.1, 2.1], radius: [1.6, 2.5], flat: 0.7, clumps: 1, dome: 0, size: 2, cells: [4, 5], trunk: 0, greens: ['#87a778', '#99b87c', '#7b9f6d', '#a6b89e', '#90b180', '#bccb76', '#a4918b'] },
  shrub: { height: [1, 1.7], radius: [1.3, 1.9], flat: 0.7, clumps: 1, dome: 0, size: 2, cells: [4, 5], trunk: 0, greens: ['#87a778', '#99b87c', '#c8d577', '#7b9f6d', '#90b180'] },
}
const CELL = 128, COLUMNS = 4   // leaf textures: size of one in pixels, and how many in a row
const STAMP = 40, STAMPS = 14   // tufts of leaves: size in pixels, and number of shades

// Leaf clusters in a 4 x 2 image: 0-1 dense crown, 2-3 light crown, 4-5 shrub, 6-7 palm head. Every cluster is made of
// tufts that are light on top and dark underneath, over a dark middle. Painted in near-white, because each clump is
// tinted with the green of its plant.
function leafTexture(own: Own) {
  const image = (width: number, height: number) => {
    const canvas = document.createElement('canvas')
    canvas.width = width; canvas.height = height
    return canvas.getContext('2d', { willReadFrequently: true })!
  }
  const g = image(CELL * COLUMNS, CELL * 2)
  let seed = 7
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  const leaf = (to: CanvasRenderingContext2D, x: number, y: number, angle: number, length: number, width: number, light: number) => {
    const l = Math.max(0.16, Math.min(1, light)), warm = 0.93 + 0.07 * l
    to.fillStyle = `rgb(${Math.round(255 * l * warm)}, ${Math.round(255 * l)}, ${Math.round(236 * l * (1.06 - 0.12 * l))})`
    to.beginPath(); to.ellipse(x, y, length, width, angle, 0, Math.PI * 2); to.fill()
  }
  // tufts of 30 leaves from dark to light, each painted once and then used as a stamp
  const stamps = Array.from({ length: STAMPS }, (_, n) => {
    const tuft = image(STAMP, STAMP), r = STAMP * 0.4
    for (let i = 0; i < 30; i++) {
      const a = random() * Math.PI * 2, d = Math.sqrt(random()), dx = Math.cos(a) * d, dy = Math.sin(a) * d, lit = 0.5 + 0.5 * (0.35 * dx - 0.94 * dy)
      leaf(tuft, STAMP / 2 + dx * r, STAMP / 2 + dy * r, random() * Math.PI, r * (0.17 + random() * 0.13), r * 0.12, (0.66 + (0.42 * n) / (STAMPS - 1)) * (0.46 + 0.54 * lit) + (random() - 0.5) * 0.12)
    }
    return tuft.canvas
  })
  const centre = (cell: number) => [((cell % COLUMNS) + 0.5) * CELL, (1.5 - Math.floor(cell / COLUMNS)) * CELL]
  const cluster = (cell: number, tufts: number, size: number, spread: number) => {
    const [cx, cy] = centre(cell), reach = CELL * 0.5 * spread, lobes = 4 + cell, turn = random() * 6
    const edge = (a: number) => 0.86 + 0.09 * Math.sin(a * lobes + turn) + 0.06 * Math.sin(a * (lobes * 2 + 1) - turn)
    g.fillStyle = 'rgb(104, 112, 95)'
    g.beginPath()
    for (let i = 0; i <= 40; i++) { const a = (i / 40) * Math.PI * 2, r = (reach - size) * edge(a) * 0.96; g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r) }
    g.fill()
    const places = Array.from({ length: tufts }, () => {
      const a = random() * Math.PI * 2, r = (reach - size * 0.8) * Math.sqrt(random()) * edge(a)
      return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, s: size * (0.65 + random() * 0.6), tone: 0.8 + random() * 0.24 }
    }).sort((p, q) => p.y - q.y + (random() - 0.5) * size)
    for (const p of places) {
      const light = p.tone * (0.82 + 0.22 * (0.5 - (p.y - cy) / (reach * 2))), stamp = Math.round(((light - 0.66) / 0.42) * (STAMPS - 1)), w = p.s * 2.5
      g.drawImage(stamps[Math.max(0, Math.min(STAMPS - 1, stamp))], p.x - w / 2, p.y - w / 2, w, w)
    }
  }
  cluster(0, 58, CELL * 0.09, 0.98); cluster(1, 46, CELL * 0.105, 0.98)
  cluster(2, 40, CELL * 0.094, 0.96); cluster(3, 34, CELL * 0.105, 0.96)
  cluster(4, 30, CELL * 0.133, 0.96); cluster(5, 24, CELL * 0.148, 0.96)
  // palm: fronds from the middle outwards, hanging at the tips, each with leaflets on both sides
  for (const cell of [6, 7]) {
    const [cx, cy] = centre(cell), fronds = cell === 6 ? 15 : 19
    for (let f = 0; f < fronds; f++) {
      const a = (f * 2.4 + cell) % (Math.PI * 2), reach = CELL * (0.34 + random() * 0.1), light = 0.46 + (0.5 * f) / fronds
      for (let s = 0.08; s <= 1; s += 0.05) {
        const x = cx + Math.cos(a) * reach * s, y = cy + Math.sin(a) * reach * 0.72 * s + s * s * CELL * 0.09
        for (const side of [-1, 1]) leaf(g, x, y, a + side * (1.05 - s * 0.4), CELL * 0.066 * (1.05 - s * 0.6), CELL * 0.012, light * (side < 0 ? 1.05 : 0.8))
      }
    }
  }
  // Clear pixels take the average leaf colour, so the smaller mipmaps do not get dark edges.
  const { data, width, height } = g.getImageData(0, 0, CELL * COLUMNS, CELL * 2)
  for (let i = 0; i < data.length; i += 4) if (!data[i + 3]) { data[i] = 170; data[i + 1] = 180; data[i + 2] = 160 }
  const texture = own(new THREE.DataTexture(new Uint8Array(data.buffer), width, height))
  texture.colorSpace = THREE.SRGBColorSpace
  texture.flipY = true
  texture.generateMipmaps = true
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}

// Turns every instance towards the camera (or the sun, in the shadow pass) and selects its texture cell. The normal
// points out of the crown, so all clumps of a tree are lit as one shape. A clump is in the sun or in the shade as a
// whole, judged at its outer side; clumps that cut through each other would otherwise show straight shadow edges.
// vLight holds what is worked out per corner instead of per pixel: the light of the sky, fitted to the environment map
// by how far the surface faces up, and in w the share of sunlight.
function faceCamera(shader: { vertexShader: string; fragmentShader: string }) {
  const toWorld = 'position.x * vec3(viewMatrix[0].x, viewMatrix[1].x, viewMatrix[2].x) + position.y * vec3(viewMatrix[0].y, viewMatrix[1].y, viewMatrix[2].y)'
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>
attribute vec4 clump; // xyz: direction out of the crown, w: texture cell, plus 0.5 when mirrored
varying vec4 vLight;
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
  uniform sampler2DShadow directionalShadowMap[NUM_DIR_LIGHT_SHADOWS];
#endif`)
    .replace('#include <uv_vertex>', '#include <uv_vertex>\nfloat cell = floor(clump.w);\nvMapUv = vec2(mix(uv.x, 1.0 - uv.x, step(0.25, clump.w - cell)) + mod(cell, 4.0), uv.y + floor(cell * 0.25)) * vec2(0.25, 0.5);')
    .replace('#include <beginnormal_vertex>', `vec3 objectNormal = clump.xyz + 0.7 * (${toWorld});`)
    .replace('#include <begin_vertex>', `vec3 transformed = ${toWorld};`)
    .replace('#include <shadowmap_vertex>', `#ifdef USE_SHADOWMAP
  worldPosition = modelMatrix * instanceMatrix * vec4(normalize(clump.xyz) * 0.4, 1.0);
#endif
#include <shadowmap_vertex>
  float up = normalize(objectNormal).y;
  vLight = vec4(vec3(0.306, 0.355, 0.4) + up * (vec3(-0.073, -0.026, 0.064) - up * vec3(0.058, 0.052, 0.042)), 1.0);
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
  DirectionalLightShadow sun = directionalLightShadows[0];
  vec3 at = vDirectionalShadowCoord[0].xyz / vDirectionalShadowCoord[0].w + vec3(0.0, 0.0, sun.shadowBias);
  vec2 x = vec2(0.7, 0.0) * sun.shadowRadius / sun.shadowMapSize, y = vec2(0.0, 0.7) * sun.shadowRadius / sun.shadowMapSize;
  float lit = texture(directionalShadowMap[0], at + vec3(x + y, 0.0)) + texture(directionalShadowMap[0], at + vec3(x - y, 0.0))
    + texture(directionalShadowMap[0], at + vec3(y - x, 0.0)) + texture(directionalShadowMap[0], at - vec3(x + y, 0.0));
  vLight.w = mix(1.0, lit * 0.25, sun.shadowIntensity);
#endif`)
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying vec4 vLight;')
    .replace('#include <lights_fragment_begin>', '#define getShadow(map, size, intensity, bias, radius, at) vLight.w\n#include <lights_fragment_begin>\n#undef getShadow')
    .replace('#include <lights_fragment_maps>', '')
    .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse += vLight.rgb * diffuseColor.rgb;')
}

export function addVegetationDetails(scene: THREE.Scene, plants: readonly Plant[], own: Own, touch = false) {
  const trunked = plants.filter(p => MODELS[p.kind].trunk)
  const count = plants.reduce((n, p) => n + MODELS[p.kind].clumps, 0)
  if (!count) return
  const map = leafTexture(own)
  const leaves = own(new THREE.MeshLambertMaterial({ map, alphaTest: 0.42, shadowSide: THREE.DoubleSide }))
  // Smooth leaf edges through multisampling; phone screens are fine enough without. The blend settings leave the canvas
  // opaque where a leaf covers only part of a pixel.
  if (!touch) leaves.setValues({
    alphaToCoverage: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.ZeroFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  })
  leaves.onBeforeCompile = faceCamera
  const square = own(new THREE.PlaneGeometry(1, 1)), directions = new Float32Array(count * 4)
  const foliage = own(new THREE.InstancedMesh(square, leaves, count))
  foliage.customDepthMaterial = own(new THREE.MeshDepthMaterial({ map, alphaTest: 0.42 }))
  foliage.customDepthMaterial.onBeforeCompile = faceCamera
  const trunks = own(new THREE.InstancedMesh(own(new THREE.CylinderGeometry(0.6, 1, 1, 5, 1, true)), own(new THREE.MeshLambertMaterial()), Math.max(1, trunked.length)))

  const m = new THREE.Matrix4(), matrices = foliage.instanceMatrix.array, colour = new THREE.Color(), bark = BARK.map(c => new THREE.Color(c))
  const greens = new Map(Object.values(MODELS).map(k => [k, k.greens.map(c => new THREE.Color(c))]))
  const bounds = new THREE.Box3() // of all plants, from the foot of the trunk to the leaves
  let n = 0, t = 0
  // The map looks north, so plants further south are drawn first and hide the leaves behind them early.
  for (const p of [...plants].sort((a, b) => a.z - b.z)) {
    const k = MODELS[p.kind], r = (salt: number) => hash(p.x, p.z, 20 + salt)
    const height = k.height[0] + (k.height[1] - k.height[0]) * r(0), radius = k.radius[0] + (k.radius[1] - k.radius[0]) * r(1)
    const foot = p.y + GROUND, middle = foot + height - radius * k.flat * (k.clumps > 1 ? 1 : 0.5)
    // shrubs of one green stand together, a few metres at a time
    const group = p.kind === 'shrub' ? 7 : p.kind === 'bed' ? 5 : 0
    const green = greens.get(k)![Math.floor((group ? hash(Math.floor(p.x / group), Math.floor(p.z / group), 3) : r(2)) * k.greens.length)]
    for (let i = 0; i < k.clumps; i++) {
      // evenly spread directions over the dome, from the top to a little below its rim
      const up = k.clumps > 1 ? 1 - k.dome * ((i + 0.5) / k.clumps) : 1, out = Math.sqrt(1 - up * up), a = i * 2.4 + r(3) * 6.28
      const dx = Math.cos(a) * out, dz = Math.sin(a) * out
      const pick = hash(p.x + i, p.z, 5), size = radius * k.size * (k.clumps > 1 ? 0.85 + 0.35 * pick : 1)
      const x = p.x + dx * radius * 0.6, y = middle + up * radius * k.flat * 0.55, z = -p.z + dz * radius * 0.6, o = n * 16
      matrices[o] = matrices[o + 5] = matrices[o + 10] = size
      matrices[o + 12] = x; matrices[o + 13] = y; matrices[o + 14] = z
      bounds.min.set(Math.min(bounds.min.x, x - size / 2), Math.min(bounds.min.y, y - size / 2, foot), Math.min(bounds.min.z, z - size / 2))
      bounds.max.set(Math.max(bounds.max.x, x + size / 2), Math.max(bounds.max.y, y + size / 2), Math.max(bounds.max.z, z + size / 2))
      foliage.setColorAt(n, colour.copy(green).multiplyScalar((k.clumps > 1 ? 0.9 + 0.22 * up : 1.05) * (0.92 + 0.2 * hash(p.x, p.z + i, 6))))
      directions.set([dx, up * 0.9 + 0.25, dz, k.cells[pick < 0.5 ? 0 : 1] + (hash(p.z, p.x + i, 8) < 0.5 ? 0.5 : 0)], n * 4)
      n++
    }
    if (k.trunk) {
      m.makeScale(k.trunk, middle - foot, k.trunk).setPosition(p.x, (foot + middle) / 2, -p.z)
      trunks.setMatrixAt(t, m)
      trunks.setColorAt(t++, bark[Math.floor(r(4) * bark.length)])
    }
  }
  square.setAttribute('clump', new THREE.InstancedBufferAttribute(directions, 4))
  foliage.name = 'Campus vegetation - foliage'
  trunks.name = 'Campus vegetation - trunks'
  for (const mesh of trunked.length ? [foliage, trunks] : [foliage]) {
    mesh.boundingBox = bounds
    mesh.boundingSphere = bounds.getBoundingSphere(new THREE.Sphere())
    mesh.castShadow = mesh.receiveShadow = true
    scene.add(mesh)
  }
}
