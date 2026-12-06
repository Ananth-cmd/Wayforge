/*!
 * \file rooms.mjs
 * \brief MCP tools that name rooms: code, name, kind, starting point, and the block on room codes
 *
 * Edits go to the draft through editDraft (common.mjs): one save per call,
 * nothing saved if any part of the request is invalid, and every save kept in
 * the draft history so undo_last_change can take it back. Room codes stay
 * unique, as the publish checks require. Paths are rebuilt only when a room
 * kind changes; codes, names and starting points do not affect them.
 *
 * Links: server.mjs (registers these), common.mjs (editDraft),
 * studio-web/src/lib/wfb.js (setStartPoint, withBlock, the same rules as the
 * Studio's room table).
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-06
 */
import { z } from "zod";
import { BLOCK_NAME, ROOM_KINDS, isStartPoint, needsName, setStartPoint, withBlock } from "../../studio-web/src/lib/wfb.js";
import { EDIT, buildingId, dryRunFlag, editDraft, findLevel, reply } from "./common.mjs";

const FIELDS = ["code", "name", "kind", "startPoint"];
const MAX_EDITS = 500;

const roomRef = (level, room) => `${level.id}:${room.id}`;
const fieldsOf = (level, room) => ({ code: room.code || "", name: room.name || "", kind: room.kind, startPoint: isStartPoint(level, room.id) });

// A room by id ("r26"), LEVEL:ID ("L1:r26") or its current code ("W1-01-07", case ignored)
function findRoom(doc, ref) {
  const [levelId, id] = ref.includes(":") ? ref.split(":", 2) : [null, ref];
  const levels = levelId ? [findLevel(doc, levelId)] : doc.levels;
  const match = (test) => levels.flatMap((level) => (level.rooms || []).filter(test).map((room) => ({ level, room })));
  const found = match((r) => r.id === id);
  if (!found.length) {
    const code = id.trim().toLowerCase();
    found.push(...match((r) => r.code?.trim().toLowerCase() === code));
  }
  if (found.length === 1) return found[0];
  if (found.length > 1) throw new Error(`"${ref}" matches ${found.map((f) => roomRef(f.level, f.room)).join(", ")}; use LEVEL:ID`);
  throw new Error(`no room "${ref}". Use list_rooms to find ids`);
}

// Codes a touched room now shares with another room (publishing treats a duplicate as an error)
function duplicateCodes(doc, touched) {
  const seen = new Map();
  const out = [];
  for (const level of doc.levels) {
    for (const room of level.rooms || []) {
      const key = room.code?.trim().toLowerCase();
      if (!key) continue;
      const other = seen.get(key);
      if (other && (touched.has(room) || touched.has(other.room))) {
        out.push(`code "${room.code}" would be on both ${roomRef(other.level, other.room)} and ${roomRef(level, room)}`);
      }
      seen.set(key, { level, room });
    }
  }
  return out;
}

// One change entry with only the fields that differ, or null when nothing did
function diff(level, room, before) {
  const after = fieldsOf(level, room);
  const keys = FIELDS.filter((k) => before[k] !== after[k]);
  if (!keys.length) return null;
  const pick = (o) => Object.fromEntries(keys.map((k) => [k, o[k]]));
  return { room: roomRef(level, room), before: pick(before), after: pick(after) };
}

const noteFor = (verb, changes) =>
  `${verb} ${changes.length} room${changes.length === 1 ? "" : "s"}: ${changes.slice(0, 5).map((c) => c.after.code || c.room).join(", ")}${changes.length > 5 ? ", ..." : ""}`;

const roomEdit = z.object({
  room: z.string().min(1).describe('Room id ("r26"), LEVEL:ID ("L1:r26") or current code ("W1-01-07")'),
  code: z.string().max(40).optional().describe('Block-level-room, like "E2-01-05". "" removes the code'),
  name: z.string().max(80).optional().describe('Display name, like "Lecture Theatre 1". "" removes it'),
  kind: z.enum(ROOM_KINDS).optional(),
  startPoint: z.boolean().optional().describe('Offer the room as a starting point ("where am I") in the Navigator'),
});

export function registerRoomTools(server) {
  server.registerTool("tag_rooms", {
    title: "Name rooms",
    description: "Set the code, name, kind and/or starting point of up to 500 rooms in one save. Fields left out stay as they are. "
      + "Codes must stay unique; if any edit is invalid nothing is saved. For more than a few rooms, run with dryRun first and show the user the changes. "
      + "Every save can be taken back with undo_last_change.",
    inputSchema: { building: buildingId, edits: z.array(roomEdit).min(1).max(MAX_EDITS), dryRun: dryRunFlag },
    annotations: EDIT,
  }, async ({ building, edits, dryRun }) => reply(await editDraft(building, (doc) => {
    const listed = new Set(), touched = new Set();
    const changes = [];
    let rebuildPaths = false;
    for (const e of edits) {
      if (!FIELDS.some((k) => e[k] !== undefined)) throw new Error(`edit for "${e.room}" has nothing to change`);
      const { level, room } = findRoom(doc, e.room);
      if (listed.has(room)) throw new Error(`${roomRef(level, room)} is in the list twice`);
      listed.add(room);
      const before = fieldsOf(level, room);
      if (e.code !== undefined) room.code = e.code.trim();
      if (e.name !== undefined) room.name = e.name.trim();
      if (e.kind !== undefined) room.kind = e.kind;
      if (e.startPoint !== undefined && e.startPoint !== before.startPoint) setStartPoint(level, room, e.startPoint);
      const change = diff(level, room, before);
      if (!change) continue;
      changes.push(change);
      touched.add(room);
      if ("kind" in change.after) rebuildPaths = true;
    }
    return { changes, rebuildPaths, note: noteFor("tagged", changes), conflicts: duplicateCodes(doc, touched) };
  }, { dryRun })));

  server.registerTool("set_block", {
    title: "Set the block",
    description: 'Put a block (which building of a campus, like "E2") at the start of room codes: "05-12" becomes "E2-05-12" and "W1-01-15" becomes "E2-01-15"; '
      + 'rooms without a code get "E2-<room id>". "" takes the block off. Applies to every room except corridors, on one level or all. '
      + "Without a block the Navigator shows a flat plan instead of 3D buildings. Codes must stay unique, so on a campus with several blocks "
      + "use tag_rooms for the rooms of one block instead. Run with dryRun first; it lists any duplicate codes.",
    inputSchema: {
      building: buildingId,
      block: z.union([z.string().regex(BLOCK_NAME), z.literal("")]).describe('One or two letters and one or two digits, like "E2" or "W1"; "" removes it'),
      level: z.string().optional().describe("Only this level; omit for the whole building"),
      dryRun: dryRunFlag,
    },
    annotations: EDIT,
  }, async ({ building, block, level, dryRun }) => reply(await editDraft(building, (doc) => {
    const touched = new Set();
    const changes = [];
    for (const l of level ? [findLevel(doc, level)] : doc.levels) {
      for (const room of (l.rooms || []).filter(needsName)) {
        const before = fieldsOf(l, room);
        room.code = withBlock(room, block);
        const change = diff(l, room, before);
        if (!change) continue;
        changes.push(change);
        touched.add(room);
      }
    }
    return { changes, rebuildPaths: false, note: `set block ${block || "(none)"} on ${changes.length} rooms${level ? ` on ${level}` : ""}`,
      conflicts: duplicateCodes(doc, touched) };
  }, { dryRun })));
}
