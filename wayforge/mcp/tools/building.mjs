/*!
 * \file building.mjs
 * \brief MCP tools for building details: location on the map, heading and floor-to-floor height
 *
 * The file stores the latitude / longitude of plan point (0, 0), which means
 * nothing to a person, so set_location takes the position of a point they
 * know (the middle of the building, a room, or plan point (0, 0)) and works
 * out the stored values from it and the heading. Surroundings drawn for an
 * old location or heading no longer line up, so the result says when they
 * need fetching again.
 *
 * Links: server.mjs (registers these), geo.mjs (plan <-> map),
 * common.mjs (editDraft, findRoom), tools/surroundings.mjs.
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-07
 */
import { z } from "zod";
import { roomCentre } from "../../studio-web/src/lib/wfb.js";
import { boxCentre, moveLatLon, normaliseHeading, planBox, toWorld } from "../geo.mjs";
import { EDIT, buildingId, dryRunFlag, editDraft, fieldChanges, findRoom, reply } from "./common.mjs";

// Plan point that "at" names: "centre" (middle of the building), "origin" (0, 0) or a room
function pointOf(doc, at) {
  if (at === "origin") return [0, 0];
  if (at === "centre") {
    const box = planBox(doc);
    if (!box) throw new Error("the building has no walls or rooms yet, so it has no centre; use at: \"origin\"");
    return boxCentre(box);
  }
  return roomCentre(findRoom(doc, at).room);
}

export const locationOf = (b) => ({ latitude: b.latitude ?? 0, longitude: b.longitude ?? 0, heading: b.heading ?? 0 });

// Result info shared with align_to_map: surroundings made for the old placement no longer line up
export const outdatedSurroundings = (doc, changes) =>
  doc.site && changes.length ? { surroundingsOutdated: true, next: "Run fetch_surroundings again so the surroundings line up with the new location" } : undefined;

export function registerBuildingTools(server) {
  server.registerTool("set_location", {
    title: "Set the location",
    description: "Place the building on the map: latitude / longitude of a point of the building, and optionally its heading "
      + "(which way \"up\" on the floor plan faces, degrees clockwise from north; 0 when up is north). "
      + "at says which point the coordinates are for: \"centre\" (middle of the building, the default), \"origin\" (plan point 0, 0) "
      + "or a room id / code such as the entrance lobby. For a named place, get the coordinates with find_place rather than from memory; "
      + "align_to_map then works out the exact position and heading from the building's outline on OpenStreetMap.",
    inputSchema: {
      building: buildingId,
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      heading: z.number().min(-360).max(360).optional().describe("Omit to keep the current heading"),
      at: z.string().min(1).default("centre"),
      dryRun: dryRunFlag,
    },
    annotations: EDIT,
  }, async ({ building, latitude, longitude, heading, at, dryRun }) => {
    if (!latitude && !longitude) throw new Error("0, 0 means \"no location\" in the building file; give the real coordinates");
    return reply(await editDraft(building, (doc) => {
      const before = locationOf(doc.building);
      const h = normaliseHeading(heading ?? before.heading);
      const p = toWorld(pointOf(doc, at), h);
      const [lat, lon] = moveLatLon(latitude, longitude, [-p[0], -p[1]]);
      Object.assign(doc.building, { latitude: lat, longitude: lon, heading: h });
      const changes = fieldChanges(before, locationOf(doc.building));
      return { changes, rebuildPaths: false, note: `location ${latitude}, ${longitude} at ${at}, heading ${h}`, info: outdatedSurroundings(doc, changes) };
    }, { dryRun }));
  });

  server.registerTool("set_floor_height", {
    title: "Set the floor height",
    description: "Space the floors evenly: each level's elevation becomes its position (lowest first) times this height. "
      + "Used for the 3D view and for stair / lift times between floors, so the walking paths are rebuilt (about 20 s on a large campus).",
    inputSchema: { building: buildingId, metres: z.number().min(2).max(10).describe("Floor-to-floor height in metres"), dryRun: dryRunFlag },
    annotations: EDIT,
  }, async ({ building, metres, dryRun }) => reply(await editDraft(building, (doc) => {
    const changes = [];
    [...doc.levels].sort((a, b) => (a.elevation ?? 0) - (b.elevation ?? 0)).forEach((level, i) => {
      const elevation = Math.round(i * metres * 100) / 100;
      if ((level.elevation ?? 0) !== elevation) changes.push({ level: level.id, before: level.elevation ?? 0, after: elevation });
      level.elevation = elevation;
    });
    return { changes, rebuildPaths: true, note: `floor height ${metres} m` };
  }, { dryRun })));
}
