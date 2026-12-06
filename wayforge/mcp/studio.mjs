/*!
 * \file studio.mjs
 * \brief HTTP client for the Studio backend API used by the MCP tools
 *
 * Wraps the endpoints in studio-web/API.md. The base URL comes from
 * STUDIO_URL (default http://127.0.0.1:8080, the Studio server's own port).
 * Non-2xx answers throw with the server's error message, which the MCP SDK
 * returns to the client as a tool error. Saves are tagged by=mcp so the
 * draft history tells them apart from edits made in the Studio site.
 *
 * Links: studio-web/server/server.mjs (the API), tools/*.mjs (callers),
 * studio-web/src/lib/wfb.js (parseWfb, toWfbText).
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-06
 */
import { parseWfb, toWfbText } from "../studio-web/src/lib/wfb.js";

const BASE = (process.env.STUDIO_URL || "http://127.0.0.1:8080").replace(/\/+$/, "") + "/api";
const TIMEOUT_MS = 90000; // a save that rebuilds the paths of a large campus takes about 20 s

async function request(path, init = {}) {
  let res;
  try {
    res = await fetch(BASE + path, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new Error(`cannot reach the Studio server at ${BASE} (${e.cause?.code || e.name}). Is it running?`);
  }
  const text = await res.text();
  if (!res.ok) {
    let msg = text;
    try { msg = JSON.parse(text).error || text; } catch { /* plain-text error body */ }
    throw new Error(`Studio server: ${msg} (HTTP ${res.status})`);
  }
  return text;
}

const building = (id) => `/buildings/${encodeURIComponent(id)}`;

export const listBuildings = async () => JSON.parse(await request("/buildings"));
export const getBuilding = async (id) => JSON.parse(await request(building(id)));
export const getDraft = async (id) => parseWfb(await request(building(id) + "/wfb"));
export const getHistory = async (id) => JSON.parse(await request(building(id) + "/history"));

export async function getRoute(id, from, to, stepFree) {
  const q = new URLSearchParams({ from, to });
  if (stepFree) q.set("stepFree", "1");
  return JSON.parse(await request(`${building(id)}/route?${q}`));
}

// base: the updatedAt the draft was read at (the server refuses the save if it moved on).
// rebuildPaths false: only names, codes or starting points changed, so the walking paths stay valid
export async function saveDraft(id, doc, { base, note, rebuildPaths }) {
  const q = new URLSearchParams({ by: "mcp", base, note });
  if (!rebuildPaths) q.set("graph", "0");
  return JSON.parse(await request(`${building(id)}/wfb?${q}`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: toWfbText(doc),
  }));
}

export async function undoChange(id, entry) {
  return JSON.parse(await request(`${building(id)}/undo?${new URLSearchParams({ entry })}`, { method: "POST" }));
}
