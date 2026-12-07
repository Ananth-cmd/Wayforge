/*!
 * \file geo.mjs
 * \brief Plan <-> map conversions and outline geometry for the location and surroundings tools
 *
 * Conventions from docs/fileformat.md: building.latitude / longitude is
 * where plan point (0, 0) is, building.heading is which way "up" on the plan
 * faces in degrees clockwise from north. "World" here means metres east /
 * north of plan point (0, 0). Distances use the same spherical earth as
 * tools/sit_surroundings.py, accurate to well under a metre over a campus.
 *
 * Links: tools/building.mjs, tools/surroundings.mjs,
 * studio-web/src/lib/wfb.js (levelBounds).
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-07
 */
import { levelBounds } from "../studio-web/src/lib/wfb.js";

const EARTH = 6378137; // metres
const RAD = Math.PI / 180;

export const normaliseHeading = (h) => ((h % 360) + 360) % 360;

// Smallest angle between two headings, degrees (0..180)
export const headingGap = (a, b) => { const d = Math.abs(normaliseHeading(a) - normaliseHeading(b)); return Math.min(d, 360 - d); };

// Plan metres -> world metres
export function toWorld([x, y], heading) {
  const c = Math.cos(heading * RAD), s = Math.sin(heading * RAD);
  return [x * c + y * s, -x * s + y * c];
}

// World metres -> plan metres
export function toPlan([e, n], heading) {
  const c = Math.cos(heading * RAD), s = Math.sin(heading * RAD);
  return [e * c - n * s, e * s + n * c];
}

// Latitude / longitude moved by [east, north] metres, rounded to 7 decimals (about 1 cm)
export function moveLatLon(lat, lon, [e, n]) {
  const r = (v) => Math.round(v * 1e7) / 1e7;
  return [r(lat + n / EARTH / RAD), r(lon + e / (EARTH * Math.cos(lat * RAD)) / RAD)];
}

// Box [x0, y0, x1, y1] around everything drawn on any level, in plan metres; null for an empty building
export function planBox(doc) {
  const drawn = doc.levels.filter((l) => (l.walls || []).length || (l.rooms || []).length);
  if (!drawn.length) return null;
  const b = drawn.map(levelBounds);
  return [Math.min(...b.map((v) => v.minX)), Math.min(...b.map((v) => v.minY)), Math.max(...b.map((v) => v.maxX)), Math.max(...b.map((v) => v.maxY))];
}

export const grow = ([x0, y0, x1, y1], m) => [x0 - m, y0 - m, x1 + m, y1 + m];
export const boxCentre = ([x0, y0, x1, y1]) => [(x0 + x1) / 2, (y0 + y1) / 2];

export function pointInPolygon([x, y], poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Area and area centroid of a simple polygon
export function polygonInfo(poly) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const cross = poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
    a += cross;
    cx += (poly[j][0] + poly[i][0]) * cross;
    cy += (poly[j][1] + poly[i][1]) * cross;
  }
  return { area: Math.abs(a) / 2, centre: a ? [cx / (3 * a), cy / (3 * a)] : poly[0] };
}

// Convex hull, monotone chain
function hull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => {
    const out = [];
    for (const q of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], q) <= 0) out.pop();
      out.push(q);
    }
    return out.slice(0, -1);
  };
  return [...half(p), ...half(p.reverse())];
}

// Direction of the smallest rectangle around the points, degrees counter-clockwise from +x, in [0, 90).
// A building's walls usually run along this direction, which fixes its rotation up to quarter turns.
export function mainAxis(points) {
  const h = hull(points);
  let best = { area: Infinity, angle: 0 };
  for (let i = 0; i < h.length; i++) {
    const [ax, ay] = h[i], [bx, by] = h[(i + 1) % h.length];
    const t = Math.atan2(by - ay, bx - ax), c = Math.cos(t), s = Math.sin(t);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of h) {
      const u = x * c + y * s, v = -x * s + y * c;
      x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v);
    }
    const area = (x1 - x0) * (y1 - y0);
    if (area < best.area) best = { area, angle: ((t / RAD) % 90 + 90) % 90 };
  }
  return best.angle;
}
