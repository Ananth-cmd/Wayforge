/*!
 * \file osm.mjs
 * \brief OpenStreetMap access for the MCP tools: surroundings in plan metres and place search
 *
 * surroundings() runs tools/sit_surroundings.py, which downloads from the
 * Overpass API (two public servers, tried twice) and returns the Wayforge
 * "site" object: areas, roads, buildings and landmarks. findPlace() asks
 * Nominatim, OpenStreetMap's search, where a named place is. Nominatim's
 * usage policy allows one request a second from an application that names
 * itself, so searches wait their turn and send a User-Agent.
 *
 * Answers are kept for 10 minutes, so a dry run followed by the real run, or
 * the same search twice, asks the public servers only once.
 *
 * Environment: WF_PYTHON, the Python 3 to run (default "python" on
 * Windows, "python3" elsewhere); WF_OVERPASS, Overpass servers to use
 * instead of the public ones (read by the script); WF_NOMINATIM, the
 * Nominatim server (default https://nominatim.openstreetmap.org).
 *
 * Links: tools/surroundings.mjs, ../tools/sit_surroundings.py.
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-08
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../tools/sit_surroundings.py");
const PYTHON = process.env.WF_PYTHON || (process.platform === "win32" ? "python" : "python3");
const NOMINATIM = (process.env.WF_NOMINATIM || "https://nominatim.openstreetmap.org").replace(/\/+$/, "");
const USER_AGENT = "wayforge-mcp/1.0";
const TIMEOUT_MS = 300000;   // a normal download takes seconds; the script's own limit is 120 s per server and round
const SEARCH_TIMEOUT_MS = 30000;
const SEARCH_GAP_MS = 1000;  // Nominatim: at most one request a second
const KEEP_MS = 10 * 60 * 1000;
const M_PER_DEG = 111320;

// Promise for key, made by make() the first time and kept for KEEP_MS; a failure is not kept, so it is tried again
const cache = new Map();
function remembered(key, make) {
  const now = Date.now();
  for (const [k, v] of cache) if (now - v.at > KEEP_MS) cache.delete(k);
  if (!cache.has(key)) {
    const value = make();
    value.catch(() => cache.delete(key));
    cache.set(key, { at: now, value });
  }
  return cache.get(key).value;
}

const box = (b) => b.map((v) => v.toFixed(1)).join(",");

function run(args) {
  return new Promise((resolve, reject) => {
    execFile(PYTHON, [SCRIPT, ...args], { timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        if (err.code === "ENOENT") return reject(new Error(`Python not found ("${PYTHON}"); install Python 3 or set WF_PYTHON`));
        if (err.killed) return reject(new Error("the OpenStreetMap download took over 5 minutes; try again later"));
        return reject(new Error(`OpenStreetMap: ${(stderr || err.message).toString().trim().split("\n").pop()}`));
      }
      resolve(JSON.parse(stdout));
    });
  });
}

// lat / lon of plan point (0, 0), heading, bounds and exclude as [x0, y0, x1, y1] plan metres (exclude may be null)
export function surroundings({ latitude, longitude, heading, bounds, exclude }) {
  const args = ["--lat", String(latitude), "--lon", String(longitude), "--heading", String(heading), `--bounds=${box(bounds)}`];
  if (exclude) args.push(`--exclude=${box(exclude)}`);
  return remembered(args.join(" "), () => run(args));
}

// Searches go out one at a time, at least SEARCH_GAP_MS apart
let lastSearch = 0;
let queue = Promise.resolve();
function nextSearchSlot() {
  const slot = queue.then(() => new Promise((r) => setTimeout(r, Math.max(0, lastSearch + SEARCH_GAP_MS - Date.now()))))
    .then(() => { lastSearch = Date.now(); });
  queue = slot;
  return slot;
}

async function search(query, limit, country) {
  const q = new URLSearchParams({ q: query, format: "jsonv2", limit: String(limit) });
  if (country) q.set("countrycodes", country);
  await nextSearchSlot();
  let res;
  try {
    res = await fetch(`${NOMINATIM}/search?${q}`, { headers: { "User-Agent": USER_AGENT, "Accept-Language": "en" }, signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) });
  } catch (e) {
    throw new Error(`cannot reach the OpenStreetMap search (${e.cause?.code || e.name}); try again in a minute`);
  }
  let list;
  try { list = res.ok ? await res.json() : null; } catch { list = null; }
  if (!Array.isArray(list)) throw new Error(`the OpenStreetMap search is busy (HTTP ${res.status}); try again in a minute`);
  return list.map((p) => {
    const [s, n, w, e] = (p.boundingbox || []).map(Number);
    const lat = Number(p.lat);
    return {
      name: p.name || null, address: p.display_name, latitude: lat, longitude: Number(p.lon), kind: `${p.category}/${p.type}`,
      // size of the place's bounding box, to tell a building (tens of metres) from a town (kilometres)
      sizeMetres: Number.isFinite(s) ? [Math.round((e - w) * M_PER_DEG * Math.cos(lat * Math.PI / 180)), Math.round((n - s) * M_PER_DEG)] : null,
    };
  });
}

// Places matching a name, best first. country: ISO 3166-1 alpha-2 code ("sg") or null
export function findPlace(query, { limit = 5, country = null } = {}) {
  const key = ["search", query.trim().toLowerCase(), limit, country || ""].join("|");
  return remembered(key, () => search(query.trim(), limit, country));
}
