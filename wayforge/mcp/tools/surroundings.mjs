/*!
 * \file surroundings.mjs
 * \brief MCP tools for what is around the building: place search, OpenStreetMap surroundings and lining the plan up with the map
 *
 * find_place turns a name ("Northpoint City, Yishun") into coordinates with
 * OpenStreetMap's search, so set_location gets real coordinates rather than
 * the model's memory of them.
 *
 * fetch_surroundings fills the draft's "site" (roads, paths, water, parks,
 * neighbouring buildings, landmarks) for the building's location, in plan
 * metres, so the Navigator draws them in the right place under the floors.
 * The building itself is left out, and link bridge colours already in "site"
 * are kept.
 *
 * align_to_map finds the building's own outline on OpenStreetMap near the
 * current location and works out the heading and position that make the
 * ground floor's rooms cover it best. The floor plan's rooms are sampled on
 * a grid; for each nearby outline of a similar size, the plan's main wall
 * direction gives four candidate headings (quarter turns), each refined by
 * up to 2 degrees, and the overlap (intersection over union) picks the
 * winner. A symmetric outline matches equally well turned half way round,
 * so near-ties keep the heading closest to the current one.
 *
 * Links: server.mjs (registers these), osm.mjs (OpenStreetMap download),
 * geo.mjs (plan <-> map, outline geometry), tools/building.mjs.
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-07
 */
import { z } from "zod";
import { boxCentre, grow, headingGap, mainAxis, moveLatLon, normaliseHeading, planBox, pointInPolygon, polygonInfo, toWorld } from "../geo.mjs";
import { findPlace, surroundings } from "../osm.mjs";
import { locationOf, outdatedSurroundings } from "./building.mjs";
import { EDIT, READ_ONLY, buildingId, dryRunFlag, editDraft, fieldChanges, reply, round1 } from "./common.mjs";

const ATTRIBUTION = "Map data (c) OpenStreetMap contributors, ODbL. Show this credit wherever the map is shown.";
const SAMPLES = 3000;      // grid points over the ground floor for the outline match
const MIN_MATCH = 0.6;     // overlap below this is not trusted to move the building
const TIE = 0.02;          // overlaps this close count as equally good
const SETTLED_M = 0.2, SETTLED_DEG = 0.2; // a match closer than this leaves the location as it is

const countsOf = (site) => site && Object.fromEntries(["areas", "roads", "buildings", "landmarks"].map((k) => [k, (site[k] || []).length]));

function requireLocation(doc) {
  const loc = locationOf(doc.building);
  if (!loc.latitude && !loc.longitude) throw new Error("the building has no location yet; use set_location first");
  return loc;
}

function requireBox(doc) {
  const box = planBox(doc);
  if (!box) throw new Error("the building has no walls or rooms yet");
  return box;
}

// Ground floor rooms sampled on a grid: points inside, area per point, centre and main wall direction (plan metres)
function footprint(doc) {
  const ground = [...doc.levels].filter((l) => (l.rooms || []).some((r) => r.polygon?.length >= 3))
    .sort((a, b) => (a.elevation ?? 0) - (b.elevation ?? 0))[0];
  if (!ground) throw new Error("the building has no rooms to compare with the map");
  const rooms = ground.rooms.filter((r) => r.polygon?.length >= 3).map((r) => {
    const xs = r.polygon.map((p) => p[0]), ys = r.polygon.map((p) => p[1]);
    return { poly: r.polygon, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
  });
  const [x0, y0, x1, y1] = [0, 1, 2, 3].map((i) => (i < 2 ? Math.min : Math.max)(...rooms.map((r) => r.box[i])));
  const step = Math.max(0.2, Math.sqrt(((x1 - x0) * (y1 - y0)) / SAMPLES));
  const points = [];
  for (let x = x0 + step / 2; x < x1; x += step) {
    for (let y = y0 + step / 2; y < y1; y += step) {
      if (rooms.some((r) => x >= r.box[0] && x <= r.box[2] && y >= r.box[1] && y <= r.box[3] && pointInPolygon([x, y], r.poly))) points.push([x, y]);
    }
  }
  const centre = [points.reduce((t, p) => t + p[0], 0) / points.length, points.reduce((t, p) => t + p[1], 0) / points.length];
  return { points, centre, cell: step * step, area: points.length * step * step, axis: mainAxis(rooms.flatMap((r) => r.poly)) };
}

// Intersection over union of the footprint turned to heading h and centred on the outline's centre
function overlap(fp, outline, h) {
  let inside = 0;
  for (const [x, y] of fp.points) {
    const [e, n] = toWorld([x - fp.centre[0], y - fp.centre[1]], h);
    if (pointInPolygon([e + outline.centre[0], n + outline.centre[1]], outline.polygon)) inside++;
  }
  const shared = inside * fp.cell;
  return shared / (fp.area + outline.area - shared);
}

export function registerSurroundingsTools(server) {
  server.registerTool("find_place", {
    title: "Find a place on the map",
    description: "Look up where a named place is (a building, mall, campus, street or town) with OpenStreetMap's search, e.g. \"Northpoint City, Yishun\". "
      + "Returns matches best first: name, address, latitude / longitude, kind and size in metres (a building is tens to a few hundred metres across, a town kilometres). "
      + "Use it to get coordinates for set_location instead of guessing them, and when several places match, ask the user which one is theirs.",
    inputSchema: {
      query: z.string().min(2).max(200),
      country: z.string().regex(/^[A-Za-z]{2}$/).optional().describe('Two-letter country code to search in, e.g. "sg"'),
      limit: z.number().int().min(1).max(10).default(5),
    },
    annotations: { ...READ_ONLY, openWorldHint: true },
  }, async ({ query, country, limit }) => {
    const places = await findPlace(query, { limit, country: country?.toLowerCase() });
    return reply({ found: places.length, places, hint: places.length ? undefined : "Try a fuller name, with the street or town", attribution: ATTRIBUTION });
  });

  server.registerTool("fetch_surroundings", {
    title: "Fetch surroundings from OpenStreetMap",
    description: "Fill in what is around the building (roads, footpaths, water, parks, neighbouring buildings, bus stops, MRT and other landmarks) "
      + "from OpenStreetMap, for the building's location and heading, within radius metres of it. The Navigator draws these under the floors. "
      + "Needs the location set first (set_location or align_to_map). Replaces earlier surroundings; link bridge colours are kept. "
      + "Downloads from the public Overpass servers, usually a few seconds.",
    inputSchema: { building: buildingId, radius: z.number().int().min(50).max(800).default(200).describe("Metres around the building"), dryRun: dryRunFlag },
    annotations: { ...EDIT, openWorldHint: true },
  }, async ({ building, radius, dryRun }) => reply(await editDraft(building, async (doc) => {
    const loc = requireLocation(doc);
    const box = requireBox(doc);
    const site = await surroundings({ ...loc, bounds: grow(box, radius), exclude: grow(box, 2) });
    const next = doc.site?.bridges ? { ...site, bridges: doc.site.bridges } : site;
    const same = JSON.stringify(next) === JSON.stringify(doc.site);
    const before = countsOf(doc.site) || null;
    doc.site = next;
    return {
      changes: same ? [] : [{ field: "site", before, after: countsOf(next) }],
      rebuildPaths: false,
      note: `surroundings from OpenStreetMap, ${radius} m`,
      info: { attribution: ATTRIBUTION },
    };
  }, { dryRun })));

  server.registerTool("align_to_map", {
    title: "Line the plan up with the map",
    description: "Find the building's own outline on OpenStreetMap near its current location and set the heading and position so the floor plan sits exactly on it. "
      + "Needs a rough location first (set_location, within a few tens of metres). Reports how well the outline matched; "
      + "below 60% nothing is changed and the location should be set by hand. Run with dryRun first and tell the user the match and how far it moves.",
    inputSchema: { building: buildingId, dryRun: dryRunFlag },
    annotations: { ...EDIT, openWorldHint: true },
  }, async ({ building, dryRun }) => reply(await editDraft(building, async (doc) => {
    const loc = requireLocation(doc);
    const box = requireBox(doc);
    const fp = footprint(doc);
    const half = Math.hypot(box[2] - box[0], box[3] - box[1]) / 2;
    const [ce, cn] = toWorld(boxCentre(box), loc.heading);
    const reach = half + 60;
    // OpenStreetMap buildings in world metres from the current plan origin: heading 0, nothing left out
    const site = await surroundings({ ...loc, heading: 0, bounds: [ce - reach, cn - reach, ce + reach, cn + reach], exclude: null });
    const outlines = site.buildings.map((b) => ({ ...b, ...polygonInfo(b.polygon) }))
      .filter((o) => o.area > fp.area * 0.5 && o.area < fp.area * 2 && Math.hypot(o.centre[0] - ce, o.centre[1] - cn) < half + 40);
    if (!outlines.length) {
      throw new Error(`no building outline on OpenStreetMap near the current location has about the plan's size (${Math.round(fp.area)} m2). `
        + "Check the location with set_location first");
    }

    // best refinement of each quarter turn of each outline; near-ties between those keep the current heading's side
    const turns = [];
    for (const o of outlines) {
      const axis = mainAxis(o.polygon);
      for (let k = 0; k < 4; k++) {
        let turn = null;
        for (let d = -2; d <= 2; d += 0.5) {
          const h = Math.round(normaliseHeading(fp.axis - axis + 90 * k + d) * 10) / 10;
          const score = overlap(fp, o, h);
          if (!turn || score > turn.score) turn = { outline: o, h, score };
        }
        turns.push(turn);
      }
    }
    const top = Math.max(...turns.map((t) => t.score));
    const best = turns.filter((t) => t.score >= top - TIE).sort((a, b) => headingGap(a.h, loc.heading) - headingGap(b.h, loc.heading))[0];

    // plan point (0, 0) in world metres from the current origin: the outline's centre minus the turned footprint centre
    const c = toWorld(fp.centre, best.h);
    const shift = [best.outline.centre[0] - c[0], best.outline.centre[1] - c[1]];
    const before = locationOf(doc.building);
    // already lined up: differences this small are rounding in the map data, not worth a change
    if (Math.hypot(...shift) >= SETTLED_M || headingGap(best.h, loc.heading) >= SETTLED_DEG) {
      const [latitude, longitude] = moveLatLon(loc.latitude, loc.longitude, shift);
      Object.assign(doc.building, { latitude, longitude, heading: best.h });
    }
    const changes = fieldChanges(before, locationOf(doc.building));
    const match = Math.round(best.score * 100);
    const [oe, on] = toWorld(fp.centre, loc.heading); // where the footprint centre was before
    return {
      changes,
      rebuildPaths: false,
      note: `aligned to the OpenStreetMap outline, ${match}% match`,
      conflicts: best.score < MIN_MATCH ? [`the best outline match is only ${match}%, too low to trust; set the location by hand`] : [],
      info: {
        match: `${match}%`,
        outline: best.outline.name || `unnamed ${best.outline.kind}`,
        movedMetres: round1(Math.hypot(best.outline.centre[0] - oe, best.outline.centre[1] - on)),
        ...outdatedSurroundings(doc, changes),
      },
    };
  }, { dryRun })));
}
