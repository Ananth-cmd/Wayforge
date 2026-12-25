/*!
 * \file waterDetails.ts
 * \brief Static reservoir ripple normals for the campus view.
 * Reuses the original water mesh, world-metre UVs and reflection capture.
 * AI declaration: ChatGPT assisted with implementation and synthetic tests.
 * Claude Opus was used as a support tool for debugging and build infrastructure.
 */
import * as THREE from 'three'

type Own = <T extends { dispose: () => void }>(resource: T) => T
const TILE_METRES = 46

// Integer wave frequencies make the tile periodic in both directions.
// Each wave contains [u frequency, v frequency, slope amplitude, phase]. The waves are 0.9 to 2.9 metres long and run
// within about 60 degrees of the wind direction. Many of them together give short, broken crests.
const WAVES: ReadonlyArray<readonly [number, number, number, number]> = Array.from({ length: 44 }, (_, i) => {
  const angle = 0.6 + 2.1 * (((i * 0.7549) % 1) - 0.5), cycles = 16 + 34 * ((i * 0.5698) % 1)
  return [Math.round(Math.cos(angle) * cycles), Math.round(Math.sin(angle) * cycles), 0.036, i * i * 1.9] as const
})

// Generate tangent-space normals from the slopes of a periodic wave field; `size`: pixels along both sides.
export function ripplePixels(size: number): Uint8Array {
  const pixels = new Uint8Array(size * size * 4), du = new Float32Array(size * size), dv = new Float32Array(size * size)
  for (const [ku, kv, amplitude, phase] of WAVES) {
    // cos(a + b) is taken apart into one table for x and one for y
    const table = (cycles: number, start: number, f: (v: number) => number) => Float32Array.from({ length: size }, (_, i) => f(2 * Math.PI * cycles * (i + 0.5) / size + start))
    const cx = table(ku, phase, Math.cos), sx = table(ku, phase, Math.sin), cy = table(kv, 0, Math.cos), sy = table(kv, 0, Math.sin)
    const scale = amplitude / Math.hypot(ku, kv), side = scale * ku, forward = scale * kv
    for (let y = 0, at = 0; y < size; y++) for (let x = 0; x < size; x++, at++) {
      const slope = cx[x] * cy[y] - sx[x] * sy[y]
      du[at] += slope * side
      dv[at] += slope * forward
    }
  }
  for (let at = 0, i = 0; at < du.length; at++, i += 4) {
    const inv = 1 / Math.sqrt(du[at] * du[at] + dv[at] * dv[at] + 1)
    pixels[i] = Math.round((-du[at] * inv * 0.5 + 0.5) * 255)
    pixels[i + 1] = Math.round((-dv[at] * inv * 0.5 + 0.5) * 255)
    pixels[i + 2] = Math.round((inv * 0.5 + 0.5) * 255)
    pixels[i + 3] = 255
  }
  return pixels
}

export function createReservoirMaterial(own: Own, touch = false): THREE.MeshStandardMaterial {
  const size = touch ? 128 : 256 // pixels of the wave texture
  const normal = own(new THREE.DataTexture(ripplePixels(size), size, size, THREE.RGBAFormat))
  normal.name = 'Reservoir ripple normals'
  normal.colorSpace = THREE.NoColorSpace // normals are data, not sRGB colours
  normal.wrapS = normal.wrapT = THREE.RepeatWrapping
  // Bucket.flat uses metres directly as the UVs for the water mesh.
  normal.repeat.set(1 / TILE_METRES, 1 / TILE_METRES)
  normal.generateMipmaps = true
  normal.minFilter = THREE.LinearMipmapLinearFilter
  normal.magFilter = THREE.LinearFilter
  normal.anisotropy = 4
  normal.needsUpdate = true
  const material = own(new THREE.MeshStandardMaterial({
    color: '#7c9998',
    roughness: 0.22,
    metalness: 0.12,
    normalMap: normal,
    normalScale: new THREE.Vector2(0.8, 0.8),
    side: THREE.DoubleSide,
  }))
  material.name = 'Wayforge reservoir'
  return material
}
