/*!
 * \file studio.mjs
 * \brief HTTP client for the Studio backend API used by the MCP tools
 *
 * Wraps the endpoints in studio-web/API.md. The base URL comes from
 * STUDIO_URL (default http://127.0.0.1:8080, the Studio server's own port).
 * Non-2xx answers throw with the server's error message, which the MCP SDK
 * returns to the client as a tool error.
 *
 * Links: studio-web/server/server.mjs (the API), tools/*.mjs (callers),
 * studio-web/src/lib/wfb.js (parseWfb).
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-06
 */
import { parseWfb } from "../studio-web/src/lib/wfb.js";

const BASE = (process.env.STUDIO_URL || "http://127.0.0.1:8080").replace(/\/+$/, "") + "/api";
const TIMEOUT_MS = 60000;

async function request(path) {
  let res;
  try {
    res = await fetch(BASE + path, { signal: AbortSignal.timeout(TIMEOUT_MS) });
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

export async function getRoute(id, from, to, stepFree) {
  const q = new URLSearchParams({ from, to });
  if (stepFree) q.set("stepFree", "1");
  return JSON.parse(await request(`${building(id)}/route?${q}`));
}
