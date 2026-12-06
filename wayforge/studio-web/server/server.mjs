/*!
 * \file server.mjs
 * \brief small backend for the Studio website. it runs wf_cli for real so an
 *        uploaded blueprint actually turns into a 2D/3D building
 *
 * it does what API.md says, nothing more:
 *   POST /api/buildings            pictures -> wf_cli build -> .wfb
 *   PUT  /api/buildings/:id/wfb    save edits -> wf_cli graph (rebuild walking paths)
 *   POST /api/buildings/:id/publish  copy the draft to the published version
 *   GET  /api/buildings/:id/route?from=&to=[&stepFree=1]  wf_cli route on the draft
 *   GET  /api/buildings/:id/history  saved drafts before each change, newest first
 *   POST /api/buildings/:id/undo?entry=<at>  put back the newest saved draft
 *   GET  /api/published...         what the Navigator reads
 *
 * no npm packages, just node. buildings are folders in server/data/<id>/:
 *   meta.json  draft.wfb  published.wfb  src/L1.png ...  history/index.json + <at>.wfb.gz
 *
 * run it:   npm run server        (port 8080, or PORT=xxxx)
 * wf_cli is found from WF_CLI, or by looking in wayforge/build for wf_cli / wf_cli.exe
 *
 * the Studio's own backend. drafts stay here; the Navigator side (Kervin's
 * API in wayforge/backend) only reads what's published, through
 * GET /api/published and /api/published/:id/wfb
 *
 * \author Katie Lim
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 *
 * Contribution: Katie Lim 85%, Ananthan Elangovan 15%
 *   - Ananthan: route endpoint on the draft, draft history and undo, save options for the
 *     MCP server (wayforge/mcp): who made the change, stale-save check, skipping the path rebuild
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { summary, validate } from "../src/lib/wfb.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.WF_DATA || path.join(HERE, "data");
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "127.0.0.1"; // only nginx / vite talk to it
const MAX_UPLOAD = 60 * 1024 * 1024; // 60 MB, big scans add up

fs.mkdirSync(DATA, { recursive: true });

// ---------- finding and running wf_cli ----------

function findCli() {
  if (process.env.WF_CLI && fs.existsSync(process.env.WF_CLI)) return process.env.WF_CLI;
  const exe = process.platform === "win32" ? "wf_cli.exe" : "wf_cli";
  const root = path.resolve(HERE, "../../build");
  // the usual places the CMake presets put it
  for (const preset of ["desktop-release", "desktop", "vs2022/Release", "vs2022/Debug"]) {
    for (const sub of ["Sandbox/wf_cli", "Sandbox/wf_cli/Release", "Sandbox/wf_cli/Debug"]) {
      const p = path.join(root, preset, sub, exe);
      if (fs.existsSync(p)) return p;
    }
  }
  // otherwise look through wayforge/build. some folders can't be read, skip those instead of crashing
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name === exe) found.push(p);
    }
  };
  walk(root, 0);
  return found[0] || null;
}

const CLI = findCli();

function runCli(args, timeout = 180000) {
  return new Promise((resolve, reject) => {
    if (!CLI) return reject(new Error("wf_cli not found. Build the core first, or set WF_CLI to its path"));
    execFile(CLI, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || stdout || err.message).toString().trim().split("\n").slice(-4).join(" ");
        return reject(Object.assign(new Error(msg || "wf_cli failed"), { stdout: stdout.toString() }));
      }
      resolve({ stdout: stdout.toString(), stderr: stderr.toString() });
    });
  });
}

// ---------- storage ----------

const dirOf = (id) => path.join(DATA, id);
const safeId = (id) => /^[a-z0-9-]+$/.test(id);
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const writeJson = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 1));

function slug(name) {
  return (name || "building").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "building";
}

function newId(name) {
  let id = slug(name), n = 2;
  while (fs.existsSync(dirOf(id))) id = `${slug(name)}-${n++}`;
  return id;
}

// what the building list shows, worked out from the draft file
function info(id) {
  const dir = dirOf(id);
  const meta = readJson(path.join(dir, "meta.json"));
  const doc = readJson(path.join(dir, "draft.wfb"));
  const status = meta.publishedAt ? (meta.updatedAt > meta.publishedAt ? "changed" : "published") : "draft";
  return { id, name: doc.building.name || id, status, updatedAt: meta.updatedAt, publishedAt: meta.publishedAt || null,
    version: meta.version || 0, sources: meta.sources || [],
    // metres per pixel of the uploaded pictures, so the site can line them up under the plan
    scale: meta.scale || (meta.sources?.length ? 0.02 : null), ...summary(doc) };
}

function listIds() {
  return fs.readdirSync(DATA, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(DATA, e.name, "draft.wfb")))
    .map((e) => e.name);
}

// ---------- tiny multipart reader (so we don't need any npm package) ----------

function readBody(req, limit = MAX_UPLOAD) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error("upload too big (max 60 MB)"), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// returns { fields: {name: value}, files: [{field, filename, data}] }
function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || "");
  if (!m) throw Object.assign(new Error("expected multipart/form-data"), { status: 400 });
  const boundary = Buffer.from("--" + (m[1] || m[2]));
  const out = { fields: {}, files: [] };
  let pos = buf.indexOf(boundary);
  while (pos !== -1) {
    const start = pos + boundary.length;
    if (buf.slice(start, start + 2).toString() === "--") break; // last boundary
    const headEnd = buf.indexOf("\r\n\r\n", start);
    const next = buf.indexOf(boundary, headEnd);
    if (headEnd === -1 || next === -1) break;
    const head = buf.slice(start + 2, headEnd).toString();
    const body = buf.slice(headEnd + 4, next - 2); // drop the \r\n before the boundary
    const name = /name="([^"]*)"/i.exec(head)?.[1];
    const filename = /filename="([^"]*)"/i.exec(head)?.[1];
    if (name) {
      if (filename !== undefined) out.files.push({ field: name, filename, data: body });
      else out.fields[name] = body.toString();
    }
    pos = next;
  }
  return out;
}

// ---------- handlers ----------

async function createBuilding(req) {
  const form = parseMultipart(await readBody(req), req.headers["content-type"]);
  const f = form.fields;
  const floors = form.files.filter((x) => x.field === "floors" && x.data.length);
  const wfb = form.files.find((x) => x.field === "wfb" && x.data.length);
  if (!floors.length && !wfb) throw Object.assign(new Error("add at least one floor plan picture or a .wfb"), { status: 400 });

  const id = newId(f.name || "building");
  const dir = dirOf(id);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  const now = new Date().toISOString();
  const meta = { createdAt: now, updatedAt: now, version: 0, sources: [] };

  try {
    if (wfb) {
      const doc = JSON.parse(wfb.data.toString());
      if (!doc.building || !Array.isArray(doc.levels)) throw Object.assign(new Error("that file isn't a .wfb"), { status: 400 });
      if (f.name) doc.building.name = f.name;
      writeJson(path.join(dir, "draft.wfb"), doc);
    } else {
      // keep the pictures (L1.png, L2.png ...) so we can show them under the plan later
      const files = floors.map((x, i) => {
        const ext = (path.extname(x.filename) || ".png").toLowerCase().replace(/[^.a-z]/g, "");
        const p = path.join(dir, "src", `L${i + 1}${ext}`);
        fs.writeFileSync(p, x.data);
        meta.sources.push({ level: `L${i + 1}`, file: path.basename(p), original: x.filename });
        return p;
      });
      const args = ["build", path.join(dir, "draft.wfb"), ...files, "--name", f.name || "Building",
        "--floor-height", String(Number(f.floorHeight) || 3.5)];
      if (Number(f.scale) > 0) args.push("--scale", String(Number(f.scale)));
      meta.scale = Number(f.scale) > 0 ? Number(f.scale) : 0.02; // 0.02 = wf_cli's default
      if (f.latitude) args.push("--lat", String(Number(f.latitude)));
      if (f.longitude) args.push("--lon", String(Number(f.longitude)));
      const { stdout } = await runCli(args);
      meta.buildLog = stdout.trim().split("\n").slice(-12);
    }
    const doc = readJson(path.join(dir, "draft.wfb"));
    doc.building.id = id;
    writeJson(path.join(dir, "draft.wfb"), doc);
    writeJson(path.join(dir, "meta.json"), meta);
    return { status: 201, body: { id, log: meta.buildLog || [] } };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true }); // don't leave half made buildings around
    throw e;
  }
}

// ---------- draft history (undo) ----------
// before every save the old draft is kept, gzipped (SIT Punggol: 18 MB -> under 2 MB).
// index.json lists them newest first: { at, by, note }. by is "studio" or "mcp", so the MCP
// server only undoes its own changes
const HISTORY_KEEP = 20;
const BY = new Set(["studio", "mcp"]);
const historyDir = (id) => path.join(dirOf(id), "history");
const historyFile = (id, at) => path.join(historyDir(id), at.replace(/[:.]/g, "-") + ".wfb.gz");
const readHistory = (id) => { try { return readJson(path.join(historyDir(id), "index.json")); } catch { return []; } };
const writeHistory = (id, list) => writeJson(path.join(historyDir(id), "index.json"), list);

function keepHistory(id, at, by, note) {
  fs.mkdirSync(historyDir(id), { recursive: true });
  fs.writeFileSync(historyFile(id, at), zlib.gzipSync(fs.readFileSync(path.join(dirOf(id), "draft.wfb"))));
  const list = [{ at, by, note }, ...readHistory(id)];
  for (const old of list.splice(HISTORY_KEEP)) fs.rmSync(historyFile(id, old.at), { force: true });
  writeHistory(id, list);
}

// entry must be the newest entry's "at", so a save made in between is never thrown away
function undo(id, entry) {
  const [last, ...rest] = readHistory(id);
  if (!last) throw Object.assign(new Error("nothing to undo"), { status: 400 });
  if (entry !== last.at) throw Object.assign(new Error("the draft changed since the history was read"), { status: 409 });
  fs.writeFileSync(path.join(dirOf(id), "draft.wfb"), zlib.gunzipSync(fs.readFileSync(historyFile(id, last.at))));
  fs.rmSync(historyFile(id, last.at), { force: true });
  writeHistory(id, rest);
  const meta = readJson(path.join(dirOf(id), "meta.json"));
  meta.updatedAt = new Date().toISOString();
  writeJson(path.join(dirOf(id), "meta.json"), meta);
  return { ...info(id), undone: last };
}

// query options (the Studio site sends none):
//   by=mcp      who made the change, kept in the history
//   note=...    what changed, kept in the history (up to 200 characters)
//   base=<updatedAt>  refuse (409) if the draft was saved since this time, so a stale copy can't overwrite it
//   graph=0     keep the walking paths as they are: only names, codes or starting points changed
async function saveBuilding(id, req, q) {
  const dir = dirOf(id);
  const text = (await readBody(req, 30 * 1024 * 1024)).toString();
  let doc;
  try { doc = JSON.parse(text); } catch { throw Object.assign(new Error("that isn't valid JSON"), { status: 400 }); }
  if (!doc.building || !Array.isArray(doc.levels)) throw Object.assign(new Error("that isn't a .wfb"), { status: 400 });
  const by = q.get("by") || "studio";
  if (!BY.has(by)) throw Object.assign(new Error(`by must be one of: ${[...BY].join(", ")}`), { status: 400 });
  const meta = readJson(path.join(dir, "meta.json"));
  const base = q.get("base");
  if (base && base !== meta.updatedAt) throw Object.assign(new Error("the draft was changed since it was read, read it again"), { status: 409 });

  const now = new Date().toISOString();
  keepHistory(id, now, by, (q.get("note") || "").slice(0, 200));
  const draft = path.join(dir, "draft.wfb");
  writeJson(draft, doc);
  // updatedAt moves before the path rebuild, so a second save with the old base is refused while this one runs
  meta.updatedAt = now;
  writeJson(path.join(dir, "meta.json"), meta);

  let warning = null;
  if (q.get("graph") !== "0") {
    // walls or doors may have moved, so rebuild the walking paths. tags and stair links are kept
    try { await runCli(["graph", draft, "-o", draft], 60000); } catch (e) { warning = "saved, but the paths couldn't be rebuilt: " + e.message; }
    // wf_cli only writes back the building fields it knows, so put back the Studio's own ones
    // (like blockColours, the block colours for the Navigator) if it dropped them
    const rebuilt = readJson(draft);
    const dropped = Object.keys(doc.building).filter((k) => !(k in rebuilt.building));
    if (dropped.length) {
      for (const k of dropped) rebuilt.building[k] = doc.building[k];
      writeJson(draft, rebuilt);
    }
  }
  return { body: { ...info(id), warning } };
}

function publish(id) {
  const dir = dirOf(id);
  const doc = readJson(path.join(dir, "draft.wfb"));
  const errors = validate(doc).filter((p) => p.type === "error");
  if (errors.length) throw Object.assign(new Error(`fix ${errors.length} error(s) before publishing: ${errors[0].text}`), { status: 400 });
  fs.copyFileSync(path.join(dir, "draft.wfb"), path.join(dir, "published.wfb"));
  const meta = readJson(path.join(dir, "meta.json"));
  meta.publishedAt = new Date().toISOString();
  meta.updatedAt = meta.publishedAt;
  meta.version = (meta.version || 0) + 1;
  writeJson(path.join(dir, "meta.json"), meta);
  return { body: info(id) };
}

// wf_cli route on the draft. "no route" is an answer ({ ok: false, error }), not a server error.
// from / to are a room code, room id, LEVEL:ROOMID, node or "exit"; a leading "-" would read as an option
const ROOM_REF = /^[A-Za-z0-9][\w:.-]*$/;

async function route(id, q) {
  const from = q.get("from") || "", to = q.get("to") || "";
  if (!ROOM_REF.test(from) || !ROOM_REF.test(to)) throw Object.assign(new Error("from and to must be a room code, room id or exit"), { status: 400 });
  const args = ["route", path.join(dirOf(id), "draft.wfb"), from, to];
  if (q.get("stepFree") === "1") args.push("--step-free");
  try {
    return JSON.parse((await runCli(args, 30000)).stdout);
  } catch (e) {
    try { return JSON.parse(e.stdout); } catch { throw e; }
  }
}

// ---------- which url does what ----------

const TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".bmp": "image/bmp", ".svg": "image/svg+xml" };

async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  const parts = url.pathname.replace(/\/+$/, "").split("/").filter(Boolean); // ["api","buildings",id,...]
  if (parts[0] !== "api") return send(res, 404, { error: "not found" });
  const [, area, id, sub, extra] = parts;
  const m = req.method;

  if (area === "health") return send(res, 200, { ok: true, wfCli: CLI ? (await runCli(["--version"]).then((r) => r.stdout.trim()).catch(() => "error")) : null });

  if (area === "buildings") {
    if (!id && m === "GET") return send(res, 200, listIds().map(info).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    if (!id && m === "POST") { const r = await createBuilding(req); return send(res, r.status || 200, r.body); }
    if (!id || !safeId(id) || !fs.existsSync(path.join(dirOf(id), "draft.wfb"))) return send(res, 404, { error: `building "${id}" not found` });
    if (!sub && m === "GET") return send(res, 200, info(id));
    if (!sub && m === "DELETE") { fs.rmSync(dirOf(id), { recursive: true, force: true }); return send(res, 200, { ok: true }); }
    if (sub === "wfb" && m === "GET") return sendFile(res, path.join(dirOf(id), "draft.wfb"), "application/json");
    if (sub === "wfb" && m === "PUT") { const r = await saveBuilding(id, req, url.searchParams); return send(res, 200, r.body); }
    if (sub === "history" && m === "GET") return send(res, 200, readHistory(id));
    if (sub === "undo" && m === "POST") return send(res, 200, undo(id, url.searchParams.get("entry")));
    if (sub === "publish" && m === "POST") return send(res, 200, publish(id).body);
    if (sub === "route" && m === "GET") return send(res, 200, await route(id, url.searchParams));
    if (sub === "source" && extra && m === "GET") {
      const s = (readJson(path.join(dirOf(id), "meta.json")).sources || []).find((x) => x.level === extra);
      if (!s) return send(res, 404, { error: "no picture for that level" });
      const p = path.join(dirOf(id), "src", s.file);
      return sendFile(res, p, TYPES[path.extname(p)] || "application/octet-stream");
    }
  }

  // for the Navigator / user website: only published buildings
  if (area === "published" && m === "GET") {
    if (!id) {
      return send(res, 200, listIds().filter((x) => fs.existsSync(path.join(dirOf(x), "published.wfb"))).map((x) => {
        const doc = readJson(path.join(dirOf(x), "published.wfb"));
        const meta = readJson(path.join(dirOf(x), "meta.json"));
        return { id: x, name: doc.building.name, latitude: doc.building.latitude, longitude: doc.building.longitude, version: meta.version, publishedAt: meta.publishedAt };
      }));
    }
    const p = path.join(dirOf(id), "published.wfb");
    if (safeId(id) && sub === "wfb" && fs.existsSync(p)) return sendFile(res, p, "application/json");
  }
  return send(res, 404, { error: "not found" });
}

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function sendFile(res, p, type) {
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
  fs.createReadStream(p).pipe(res);
}

http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!e.status) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e.message });
  });
}).on("error", (e) => {
  // most likely something else is already using the port
  console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is already in use. Close the other server window, or run with PORT=8081` : e);
  process.exit(1);
}).listen(PORT, HOST, () => {
  console.log(`Wayforge Studio backend on http://${HOST}:${PORT}`);
  console.log(`  data:   ${DATA}`);
  console.log(`  wf_cli: ${CLI || "NOT FOUND - build the core first, or set WF_CLI"}`);
});
