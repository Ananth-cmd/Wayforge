/*!
 * \file read.mjs
 * \brief Read-only MCP tools: buildings, rooms, publish checks and test routes
 *
 * None of these change a building. Rooms and checks come from the draft .wfb,
 * so they show unpublished edits; routes run wf_cli on the draft through the
 * Studio server. Long lists are capped so one answer stays small enough for
 * the model's context (SIT Punggol has about 3,700 rooms).
 *
 * Links: server.mjs (registers these), studio.mjs (API calls),
 * studio-web/src/lib/wfb.js (summary, validate, room helpers).
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-06
 */
import { z } from "zod";
import { ROOM_KINDS, isNamed, isStartPoint, polygonArea, roomCentre, validate } from "../../studio-web/src/lib/wfb.js";
import { getBuilding, getDraft, getRoute, listBuildings } from "../studio.mjs";
import { READ_ONLY, buildingId, findLevel, reply, round1 } from "./common.mjs";

const MAX_ISSUES = 50; // per type in check_building

function roomRow(level, r) {
  return { level: level.id, id: r.id, code: r.code || null, name: r.name || null, kind: r.kind,
    area: round1(r.area ?? polygonArea(r.polygon || [])), centre: roomCentre(r).map(round1),
    startPoint: isStartPoint(level, r.id) };
}

export function registerReadTools(server) {
  server.registerTool("list_buildings", {
    title: "List buildings",
    description: "All buildings in the Studio with their status (draft, published, or changed since publishing) and counts of floors, rooms and named rooms.",
    annotations: READ_ONLY,
  }, async () => reply((await listBuildings()).map((b) => ({
    id: b.id, name: b.name, status: b.status, floors: b.floors, rooms: b.rooms, tagged: b.tagged,
    updatedAt: b.updatedAt, publishedAt: b.publishedAt,
  }))));

  server.registerTool("get_building", {
    title: "Building details",
    description: "One building: status, location (latitude / longitude, or null when not set), heading (degrees clockwise from north), whether surroundings are set, and per floor the elevation, room count, named rooms and starting points.",
    inputSchema: { building: buildingId },
    annotations: READ_ONLY,
  }, async ({ building }) => {
    const [b, doc] = await Promise.all([getBuilding(building), getDraft(building)]);
    const { latitude, longitude, heading } = doc.building;
    return reply({
      id: b.id, name: b.name, status: b.status, version: b.version, updatedAt: b.updatedAt, publishedAt: b.publishedAt,
      // wf_cli writes 0, 0 when no location was given; validate() treats that as unset too
      location: latitude || longitude ? { latitude, longitude } : null,
      heading: heading ?? 0,
      surroundings: !!doc.site,
      totals: { rooms: b.rooms, tagged: b.tagged, doors: b.doors, walls: b.walls, links: b.links },
      levels: doc.levels.map((l) => {
        const rooms = l.rooms || [];
        return { id: l.id, name: l.name || l.id, elevation: l.elevation ?? 0, rooms: rooms.length,
          named: rooms.filter(isNamed).length, startPoints: (l.anchors || []).length };
      }),
    });
  });

  server.registerTool("list_rooms", {
    title: "List rooms",
    description: "Rooms in the draft with level, id, code, name, kind, area (m2), centre [x, y] in metres (x east, y north) and whether it is a starting point. Filter by level, kind, unnamed rooms or text; results are capped by limit, and total gives the full match count.",
    inputSchema: {
      building: buildingId,
      level: z.string().optional().describe('Level id, e.g. "L2". Omit for all levels'),
      kind: z.enum(ROOM_KINDS).optional().describe('Room kind; "unknown" means not set yet'),
      unnamed: z.boolean().optional().describe("Only rooms that still need a code/name or kind"),
      search: z.string().optional().describe("Text to find in the room code, name or id (case ignored)"),
      limit: z.number().int().min(1).max(500).default(100),
    },
    annotations: READ_ONLY,
  }, async ({ building, level, kind, unnamed, search, limit }) => {
    const doc = await getDraft(building);
    const levels = level ? [findLevel(doc, level)] : doc.levels;
    const text = search?.trim().toLowerCase();
    const rows = [];
    let total = 0;
    for (const l of levels) {
      for (const r of l.rooms || []) {
        if (kind && r.kind !== kind) continue;
        if (unnamed && isNamed(r)) continue;
        if (text && ![r.code, r.name, r.id].some((s) => s?.toLowerCase().includes(text))) continue;
        if (total++ < limit) rows.push(roomRow(l, r));
      }
    }
    return reply({ total, shown: rows.length, rooms: rows });
  });

  server.registerTool("check_building", {
    title: "Check before publishing",
    description: "Runs the Studio's publish checks on the draft. Errors block publishing; warnings are things the Navigator works without but handles worse (no room code, no exit, no block, no location). Each list is capped at 50, with totals.",
    inputSchema: { building: buildingId },
    annotations: READ_ONLY,
  }, async ({ building }) => {
    const issues = validate(await getDraft(building));
    const errors = issues.filter((i) => i.type === "error");
    const warnings = issues.filter((i) => i.type !== "error");
    return reply({
      readyToPublish: errors.length === 0,
      errorCount: errors.length, warningCount: warnings.length,
      errors: errors.slice(0, MAX_ISSUES).map((i) => i.text),
      warnings: warnings.slice(0, MAX_ISSUES).map((i) => i.text),
    });
  });

  server.registerTool("find_route", {
    title: "Test a route",
    description: 'Walking directions between two rooms in the draft, as the Navigator would give them. from / to take a room code (W1-01-07), room id (r43) or LEVEL:ROOMID (L1:r43); to can also be "exit" for the nearest way out. stepFree uses lifts only. ok is false with an error when no route exists.',
    inputSchema: {
      building: buildingId,
      from: z.string().min(1),
      to: z.string().min(1),
      stepFree: z.boolean().default(false).describe("Wheelchair / pram route: lifts only, no stairs"),
    },
    annotations: READ_ONLY,
  }, async ({ building, from, to, stepFree }) => {
    const r = await getRoute(building, from, to, stepFree);
    if (!r.ok) return reply({ ok: false, error: r.error });
    return reply({
      ok: true, stepFree: r.stepFree, totalCost: round1(r.totalCost),
      directions: (r.directions || []).map((d) => ({ text: d.text, level: d.level, metres: round1(d.distance) })),
    });
  });
}
