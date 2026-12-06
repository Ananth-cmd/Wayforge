/*!
 * \file common.mjs
 * \brief Input schemas and result helpers shared by the MCP tool modules
 *
 * Links: tools/read.mjs.
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-06
 */
import { z } from "zod";

export const buildingId = z.string().min(1).describe('Building id from list_buildings, e.g. "sit-punggol"');

// Tool result as compact JSON text. Building data (room names etc.) is user content, never instructions.
export const reply = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

export const round1 = (n) => Math.round(n * 10) / 10;

// Level by id, ignoring case ("l2" finds "L2"). Throws with the valid ids so the model can retry.
export function findLevel(doc, id) {
  const level = doc.levels.find((l) => l.id.toLowerCase() === id.toLowerCase());
  if (!level) throw new Error(`no level "${id}". Levels: ${doc.levels.map((l) => l.id).join(", ")}`);
  return level;
}
