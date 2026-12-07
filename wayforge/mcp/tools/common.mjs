/*!
 * \file common.mjs
 * \brief Input schemas, result helpers and the draft edit queue shared by the MCP tool modules
 *
 * Links: tools/read.mjs, tools/rooms.mjs, tools/history.mjs, tools/building.mjs,
 * tools/surroundings.mjs, studio.mjs.
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-06
 */
import { z } from "zod";
import { getBuilding, getDraft, saveDraft } from "../studio.mjs";

export const buildingId = z.string().min(1).describe('Building id from list_buildings, e.g. "sit-punggol"');
export const dryRunFlag = z.boolean().default(false).describe("Only report what would change, save nothing");

export const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
export const EDIT = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const MAX_LISTED = 50; // changes listed in one edit result

// Tool result as compact JSON text. Building data (room names etc.) is user content, never instructions.
export const reply = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

export const round1 = (n) => Math.round(n * 10) / 10;

// Level by id, ignoring case ("l2" finds "L2"). Throws with the valid ids so the model can retry.
export function findLevel(doc, id) {
  const level = doc.levels.find((l) => l.id.toLowerCase() === id.toLowerCase());
  if (!level) throw new Error(`no level "${id}". Levels: ${doc.levels.map((l) => l.id).join(", ")}`);
  return level;
}

export const roomRef = (level, room) => `${level.id}:${room.id}`;

// A room by id ("r26"), LEVEL:ID ("L1:r26") or its current code ("W1-01-07", case ignored)
export function findRoom(doc, ref) {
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

// { field, before, after } for each key whose value differs, for building-level edits
export const fieldChanges = (before, after) =>
  Object.keys(after).filter((k) => before[k] !== after[k]).map((field) => ({ field, before: before[field], after: after[field] }));

// One task at a time per building, so parallel tool calls can't save over each other's edits
const queues = new Map();
export function queued(id, task) {
  const run = (queues.get(id) ?? Promise.resolve()).then(task);
  queues.set(id, run.catch(() => {}));
  return run;
}

// Read the draft, apply change(doc) (may be async), save it. change returns
// { changes, rebuildPaths, note, conflicts?, info? } or throws; note goes into the draft history and
// info is added to the result. conflicts are problems that block saving: a dry run lists them all, a
// real run throws and saves nothing. The save carries the updatedAt the draft was read at, so an edit
// made in the Studio site in the meantime is refused rather than overwritten.
export function editDraft(id, change, { dryRun = false } = {}) {
  return queued(id, async () => {
    const { updatedAt } = await getBuilding(id);
    const doc = await getDraft(id);
    const { changes, rebuildPaths, note, conflicts = [], info } = await change(doc);
    if (conflicts.length && !dryRun) {
      throw new Error(`nothing was saved, ${conflicts.length} problem(s): ${conflicts.slice(0, 3).join("; ")}`);
    }
    const result = { dryRun, saved: false, changed: changes.length, changes: changes.slice(0, MAX_LISTED), ...info };
    if (conflicts.length) Object.assign(result, { conflictCount: conflicts.length, conflicts: conflicts.slice(0, MAX_LISTED) });
    if (dryRun || !changes.length) return result;
    const saved = await saveDraft(id, doc, { base: updatedAt, note, rebuildPaths });
    return { ...result, saved: true, warning: saved.warning || undefined };
  });
}
