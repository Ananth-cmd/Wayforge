/*!
 * \file navigatorBuildingAdapter.ts
 * \brief Converts published .wfb building geometry into Navigator data.
 *
 * Validates floor, wall, room, node, edge, and inter-floor link data and maps
 * them to Navigator's Building type. Includes door openings, room-based floor
 * surfaces, points of interest, and navigation edges. Actual multi-floor input
 * still needs validation against a real building published by Studio.
 * Also exports data used for drawing only, not for routing: the span of each
 * door and window, an exterior flag per wall, the file's "site" object
 * (ground, water, roads, neighbouring buildings and landmarks), and the
 * colour and facade description of each block.
 *
 * Links: wfbLinks.ts; server.ts; navigator/src/types.ts
 *
 * \author Kervin Ong Guan Cheng
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Kervin Ong Guan Cheng, Ananthan Elangovan
 *   - Kervin: Wayforge backend support and integration
 *   - Ananthan: door and window positions, outside walls, surroundings ("site"),
 *     block facade descriptions
 * AI declaration: ChatGPT assisted with refining documentation comments.
 * \date 2026-11-07
 */

export type Vec2 = [number, number];
export type NavigatorEdgeKind = "walk" | "stairs" | "lift";
export type NavigatorNodeKind = "room" | "turn" | "stairs" | "lift";

// Mirrors the fields Shri's Navigator expects for geometry and navigation.
export type NavigatorBuilding = {
    format: string;
    version: number;
    id: string;
    name: string;
    site: string;
    floorHeight: number;
    illustrative: boolean;
    units: "m";
    levels: {
        index: number;
        name: string;
        elevation: number;
        height: number;
        floors: Vec2[][];
        walls: { a: Vec2; b: Vec2; thickness: number; exterior: boolean }[];
        doors: { a: Vec2; b: Vec2 }[];                                   // door opening span in its wall: start and end points, metres
        windows: { a: Vec2; b: Vec2; sill: number; height: number; thickness: number }[];
    }[];
    nodes: { id: string; label: string; level: number; pos: Vec2; kind: NavigatorNodeKind }[];
    edges: { from: string; to: string; kind: NavigatorEdgeKind; bidirectional: boolean; blocked: boolean; extraCost: number }[];
    links: { from: string; to: string; kind: NavigatorEdgeKind; bidirectional: boolean; blocked: boolean; extraCost: number }[];
    pois: { id: string; name: string; code: string; node: string; category: string; description: string; startingPoint: boolean }[];
    surroundings?: NavigatorSite;
    blockColours?: Record<string, string>; // block name (E2) -> "#rrggbb", set in the Studio. Drawing only
    blockFacades?: Record<string, NavigatorFacade>; // block name (E2) -> exterior finish. Drawing only
};

// Exterior finish of a block, repeated on every floor. Colours are "#rrggbb", sizes metres.
export type NavigatorFacade = {
    wall: string;
    windows?: { style: "separate" | "ribbon" | "full"; glass: string; frame: string; spacing: number; width: number; height: number; sill: number; staggered: boolean; hood?: string };
    band?: { colour: string; height: number };
    fins?: { colour: string; width: number; spacing: number };
    slats?: { colour: string; height: number; spacing: number };
    planting?: boolean;
    roof?: string;
};

// Surroundings of the building in level coordinates (metres). Used for drawing only, not for routing.
export type NavigatorSite = {
    source: string;
    bounds: [number, number, number, number];
    areas: { kind: string; name: string; polygon: Vec2[] }[];           // kind: water, park, grass, trees or plaza
    roads: { kind: string; name: string; width: number; bridge?: boolean; points: Vec2[] }[];   // kind: road, path or cycle; width in metres; bridge: carried over the ground
    buildings: { name: string; kind: string; levels: number; polygon: Vec2[] }[];
    landmarks: { name: string; kind: string; pos: Vec2 }[];             // kind: mrt, bus, food, shop or park
    bridges: { room: string; colour: string }[];                         // room: place id of a link bridge ("L5:BR1_r"); colour: "#rrggbb"
};

import { parseWfbLinks, UnsupportedWfbError } from "./wfbLinks";
export { UnsupportedWfbError } from "./wfbLinks";

type Rec = Record<string, unknown>;
const object = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
// Validation helpers reject missing or malformed .wfb fields early.
function requireObject(v: unknown, description: string): Rec {
    if (!object(v)) throw new Error(`Invalid .wfb: ${description} must be an object`);
    return v;
}
function requireArray(v: unknown, description: string): unknown[] {
    if (!Array.isArray(v)) throw new Error(`Invalid .wfb: ${description} must be an array`);
    return v;
}
function requireString(v: unknown, description: string): string {
    if (typeof v !== "string" || !v) throw new Error(`Invalid .wfb: ${description} must be a nonempty string`);
    return v;
}
// Use a safe fallback only for optional numeric metadata.
function number(v: unknown, fallback: number): number {
    return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}
// A geometry coordinate must be exactly two finite numbers.
function vec2(v: unknown, description: string): Vec2 {
    if (!Array.isArray(v) || v.length !== 2 || !v.every(x => typeof x === "number" && Number.isFinite(x))) {
        throw new Error(`Invalid .wfb: ${description} must be [x, y]`);
    }
    return [v[0], v[1]];
}
function isVec2(v: unknown): v is Vec2 {
    return Array.isArray(v) && v.length === 2 && v.every(x => typeof x === "number" && Number.isFinite(x));
}
// Ray casting: is point p inside the room outline?
/**
 * Ray-casting point-in-polygon test.
 * Used to identify anchors placed inside a room's polygon.
 */
function insidePolygon(p: Vec2, poly: Vec2[]): boolean {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i], [xj, yj] = poly[j];
        if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}
// Translate engine node types into the smaller set supported by Navigator.
// A door node is represented as a generic turn/path node.
function mapNodeKind(kind: unknown): NavigatorNodeKind {
    if (kind === "room") return "room";
    if (kind === "stairs" || kind === "stair") return "stairs";
    if (kind === "lift" || kind === "elevator") return "lift";
    // Navigator's NodeKind lacks "door"; use a generic path/turn node.
    return "turn";
}

// returns a quick "does this line go through a wall" test for one level.
// walls are put into 5 m grid squares first so each line only checks the walls near it
/**
 * Build a spatial grid of wall segments and return a line-crossing checker.
 * Limits path checks to nearby walls instead of scanning every wall each time.
 */
function wallChecker(walls: { a: Vec2; b: Vec2 }[]): (p: Vec2, q: Vec2) => boolean {
    const CELL = 5;
    const grid = new Map<string, { a: Vec2; b: Vec2 }[]>();
    const cells = (p: Vec2, q: Vec2) => {
        const keys: string[] = [];
        for (let x = Math.floor(Math.min(p[0], q[0]) / CELL); x <= Math.floor(Math.max(p[0], q[0]) / CELL); x++)
            for (let y = Math.floor(Math.min(p[1], q[1]) / CELL); y <= Math.floor(Math.max(p[1], q[1]) / CELL); y++)
                keys.push(`${x},${y}`);
        return keys;
    };
    for (const w of walls) for (const k of cells(w.a, w.b)) {
        const list = grid.get(k) ?? [];
        list.push(w);
        grid.set(k, list);
    }
    // which side of line a-b point c is on (+ / - / 0)
    const side = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    // true only for a proper crossing, just touching a wall end (like a door edge) doesn't count
    const crosses = (p: Vec2, q: Vec2, w: { a: Vec2; b: Vec2 }) =>
        side(w.a, w.b, p) * side(w.a, w.b, q) < -1e-9 && side(p, q, w.a) * side(p, q, w.b) < -1e-9;

    return (p, q) => {
        const seen = new Set<{ a: Vec2; b: Vec2 }>();
        for (const k of cells(p, q)) for (const w of grid.get(k) ?? []) {
            if (seen.has(w)) continue;
            seen.add(w);
            if (crosses(p, q, w)) return true;
        }
        return false;
    };
}

/**
 * Parse the optional "site" object of a .wfb into a NavigatorSite.
 * Returns undefined when the object or its bounds are missing. A malformed
 * entry is skipped, so one bad entry does not reject the building.
 */
function parseSite(v: unknown): NavigatorSite | undefined {
    if (!object(v)) return undefined;
    const list = (x: unknown) => (Array.isArray(x) ? x.filter(object) : []);
    const points = (x: unknown) => (Array.isArray(x) ? x.filter(isVec2) : []);
    const text = (x: unknown) => (typeof x === "string" ? x : "");
    const b = Array.isArray(v.bounds) && v.bounds.length === 4 && v.bounds.every(n => typeof n === "number" && Number.isFinite(n))
        ? v.bounds as [number, number, number, number] : undefined;
    if (!b) return undefined;
    return {
        source: text(v.source),
        bounds: b,
        areas: list(v.areas).map(a => ({ kind: text(a.kind), name: text(a.name), polygon: points(a.polygon) })).filter(a => a.polygon.length >= 3),
        roads: list(v.roads).map(r => ({ kind: text(r.kind), name: text(r.name), width: number(r.width, 3), ...(r.bridge === true ? { bridge: true } : {}), points: points(r.points) })).filter(r => r.points.length >= 2),
        buildings: list(v.buildings).map(x => ({ name: text(x.name), kind: text(x.kind), levels: number(x.levels, 3), polygon: points(x.polygon) })).filter(x => x.polygon.length >= 3),
        landmarks: list(v.landmarks).filter(m => isVec2(m.pos) && text(m.name)).map(m => ({ name: text(m.name), kind: text(m.kind), pos: m.pos as Vec2 })),
        bridges: list(v.bridges).filter(x => text(x.room) && /^#[0-9a-fA-F]{6}$/.test(text(x.colour)))
            .map(x => ({ room: `${text(x.level)}:${text(x.room)}`, colour: text(x.colour) }))
    };
}

const isColour = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v);
const isBlock = (name: string) => /^[A-Za-z]{1,2}\d{1,2}$/.test(name);

/**
 * Parse one block's facade description (building.blockFacades in the .wfb).
 * Only the wall colour is required: a block without it uses its built-in finish.
 * A part without its colour or style is left out, missing sizes get a
 * default, and every size is limited to fit a floor of floorHeight metres.
 */
function parseFacade(v: unknown, floorHeight: number): NavigatorFacade | undefined {
    if (!object(v) || !isColour(v.wall)) return undefined;
    const size = (x: unknown, usual: number, min: number, max: number) => Math.max(min, Math.min(max, number(x, usual)));
    const out: NavigatorFacade = { wall: v.wall };
    const { windows: w, band, fins, slats } = v;
    if (object(w) && (w.style === "separate" || w.style === "ribbon" || w.style === "full")) {
        const spacing = size(w.spacing, 3, 0.6, 12), sill = size(w.sill, 1, 0, floorHeight - 0.6);
        out.windows = {
            style: w.style, spacing, sill,
            glass: isColour(w.glass) ? w.glass : "#7f95a0",
            frame: isColour(w.frame) ? w.frame : "#eef0ed",
            width: size(w.width, spacing / 2, 0.3, spacing - 0.2),
            height: size(w.height, 2, 0.3, floorHeight - sill - 0.2),
            staggered: w.staggered === true,
            ...(isColour(w.hood) ? { hood: w.hood } : {})
        };
    }
    if (object(band) && isColour(band.colour)) out.band = { colour: band.colour, height: size(band.height, 0.4, 0.05, floorHeight / 2) };
    if (object(fins) && isColour(fins.colour)) { const width = size(fins.width, 0.2, 0.03, 1); out.fins = { colour: fins.colour, width, spacing: size(fins.spacing, 1.5, width + 0.1, 12) }; }
    if (object(slats) && isColour(slats.colour)) { const height = size(slats.height, 0.2, 0.03, 1); out.slats = { colour: slats.colour, height, spacing: size(slats.spacing, 0.5, height + 0.05, floorHeight) }; }
    if (v.planting === true) out.planting = true;
    if (isColour(v.roof)) out.roof = v.roof;
    return out;
}

/**
 * Convert one published Wayforge document into a Navigator Building.
 * Validates inputs, sorts levels by elevation, and builds floor geometry,
 * nodes, edges, points of interest and cross-floor links.
 */
export function toNavigatorBuilding(input: unknown): NavigatorBuilding {
    const doc = requireObject(input, "document");
    const meta = requireObject(doc.building, "building");
    const rawLevels = requireArray(doc.levels, "levels");
    const rawLinks = parseWfbLinks(doc.links ?? []);
    const parsed = rawLevels.map((value, i) => {
        const level = requireObject(value, `levels[${i}]`);
        return { level, id: requireString(level.id, `levels[${i}].id`), elevation: number(level.elevation, 0) };
    });
    // Navigator uses numeric level indices, so keep floors in elevation order.
    parsed.sort((a, b) => a.elevation - b.elevation);

    const gaps = parsed.slice(1).map((l, i) => l.elevation - parsed[i].elevation).filter(n => n > 0);
    const floorHeight = number(meta.floorHeight, gaps[0] ?? 3.5);

    const result: NavigatorBuilding = {
        format: "wayforge-navigator-v1",
        version: number(doc.version, 1),
        id: requireString(meta.id, "building.id"),
        name: requireString(meta.name, "building.name"),
        site: typeof meta.site === "string" ? meta.site : "",
        floorHeight,
        illustrative: meta.illustrative === true,
        units: "m",
        levels: [], nodes: [], edges: [], links: [], pois: []
    };
    const site = parseSite(doc.site);
    if (site) result.surroundings = site;
    // block colours from the Studio (Building details > Block > Colours), only well formed ones
    if (object(meta.blockColours)) {
        const colours = Object.fromEntries(Object.entries(meta.blockColours)
            .filter((e): e is [string, string] => isBlock(e[0]) && isColour(e[1])));
        if (Object.keys(colours).length) result.blockColours = colours;
    }
    if (object(meta.blockFacades)) {
        const storey = Math.max(2, Math.min(6, floorHeight));
        const facades = Object.fromEntries(Object.entries(meta.blockFacades).filter(([name]) => isBlock(name))
            .map(([name, v]) => [name.toUpperCase(), parseFacade(v, storey)] as const)
            .filter((e): e is [string, NavigatorFacade] => e[1] !== undefined));
        if (Object.keys(facades).length) result.blockFacades = facades;
    }

    // Convert each .wfb level, keeping a map from original node IDs to positions.
    for (const [index, { level, id: levelId, elevation }] of parsed.entries()) {
        const rooms = requireArray(level.rooms ?? [], `${levelId}.rooms`).map((r, i) => requireObject(r, `${levelId}.rooms[${i}]`));
        const rawNodes = requireArray(level.nodes ?? [], `${levelId}.nodes`);
        const roomMap = new Map(rooms.map((room, i) => [requireString(room.id, `${levelId}.rooms[${i}].id`), room]));
        const knownNodes = new Map<string, { id: string; pos: Vec2; kind: NavigatorNodeKind; raw: Rec }>();

        for (const [i, value] of rawNodes.entries()) {
            const node = requireObject(value, `${levelId}.nodes[${i}]`);
            const id = requireString(node.id, `${levelId}.nodes[${i}].id`);
            const pos = vec2(node.pos, `${levelId}.nodes[${i}].pos`);
            const kind = mapNodeKind(node.kind);
            if (knownNodes.has(id)) throw new Error(`Invalid .wfb: duplicate node ${levelId}:${id}`);
            knownNodes.set(id, { id, pos, kind, raw: node });
            const room = typeof node.room === "string" ? roomMap.get(node.room) : undefined;
            // unnamed rooms get no map label (the node id like "n100017" means nothing to visitors)
            const label = (typeof room?.name === "string" && room.name) ||
                (typeof room?.code === "string" && room.code) ||
                (kind === "stairs" ? "Stairs" : kind === "lift" ? "Lift" : "");
            result.nodes.push({ id: `${levelId}:${id}`, label, level: index, pos, kind });
        }

        // doors live in level.openings, not in the walls, so cut a gap in each wall where a door is
        // (Navigator draws every wall piece as solid, a gap is how it shows a door). windows stay as wall
        const doorsOnWall = new Map<string, { offset: number; width: number }[]>();
        const windowsOnWall = new Map<string, { offset: number; width: number; sill: number; height: number }[]>();
        for (const value of Array.isArray(level.openings) ? level.openings : []) {
            if (!object(value) || typeof value.wall !== "string") continue;
            if (value.type === "window") {
                const list = windowsOnWall.get(value.wall) ?? [];
                list.push({ offset: number(value.offset, 0), width: number(value.width, 0), sill: number(value.sill, 0.9), height: number(value.height, 1.2) });
                windowsOnWall.set(value.wall, list);
                continue;
            }
            if (value.type !== "door" && value.type !== "opening") continue;
            const list = doorsOnWall.get(value.wall) ?? [];
            list.push({ offset: number(value.offset, 0), width: number(value.width, 0) });
            doorsOnWall.set(value.wall, list);
        }

        // Exterior wall test: one point 0.35 m off each face of the wall is tested against the room
        // outlines. The wall is exterior when exactly one of the two points lies inside a room.
        const outlines = rooms.map(r => (Array.isArray(r.polygon) ? r.polygon.filter(isVec2) : [])).filter(p => p.length >= 3);
        const boxes = outlines.map(p => [Math.min(...p.map(q => q[0])), Math.min(...p.map(q => q[1])), Math.max(...p.map(q => q[0])), Math.max(...p.map(q => q[1]))]);
        const inRoom = (p: Vec2) => outlines.some((poly, i) => p[0] >= boxes[i][0] && p[0] <= boxes[i][2] && p[1] >= boxes[i][1] && p[1] <= boxes[i][3] && insidePolygon(p, poly));
        const facesOutside = (a: Vec2, b: Vec2, thickness: number) => {
            const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
            if (len < 0.05) return false;
            const reach = thickness / 2 + 0.35, nx = (-(b[1] - a[1]) / len) * reach, ny = ((b[0] - a[0]) / len) * reach;
            const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
            return inRoom([mid[0] + nx, mid[1] + ny]) !== inRoom([mid[0] - nx, mid[1] - ny]);
        };

        // Split each wall around door openings so Navigator shows visible gaps.
        const walls: NavigatorBuilding["levels"][number]["walls"] = [];
        const doorGaps: NavigatorBuilding["levels"][number]["doors"] = [];
        const windowPanes: NavigatorBuilding["levels"][number]["windows"] = [];
        for (const [i, value] of requireArray(level.walls ?? [], `${levelId}.walls`).entries()) {
            const wall = requireObject(value, `${levelId}.walls[${i}]`);
            const a = vec2(wall.a, `${levelId}.walls[${i}].a`);
            const b = vec2(wall.b, `${levelId}.walls[${i}].b`);
            const thickness = number(wall.thickness, 0.15);
            const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
            const doors = (typeof wall.id === "string" ? doorsOnWall.get(wall.id) : undefined) ?? [];

            // point along the wall, d metres from a
            const at = (d: number): Vec2 => len ? [a[0] + (b[0] - a[0]) * d / len, a[1] + (b[1] - a[1]) * d / len] : a;

            // walk from a to b, adding a wall piece before each door and skipping over the door itself
            const exterior = facesOutside(a, b, thickness);
            let from = 0;
            for (const door of [...doors].sort((x, y) => x.offset - y.offset)) {
                const start = Math.min(Math.max(door.offset, 0), len);
                const end = Math.min(Math.max(door.offset + door.width, 0), len);
                if (start - from > 0.05) walls.push({ a: at(from), b: at(start), thickness, exterior });
                if (end - start > 0.3) doorGaps.push({ a: at(start), b: at(end) });
                from = Math.max(from, end);
            }
            if (len - from > 0.05 || (!doors.length)) walls.push({ a: from ? at(from) : a, b, thickness, exterior });

            // Windows do not split the wall. Each is exported as a span with its sill and height, and the
            // Navigator draws glass over that part of the wall.
            for (const w of (typeof wall.id === "string" ? windowsOnWall.get(wall.id) : undefined) ?? []) {
                const start = Math.min(Math.max(w.offset, 0), len), end = Math.min(Math.max(w.offset + w.width, 0), len);
                if (end - start > 0.3) windowPanes.push({ a: at(start), b: at(end), sill: w.sill, height: w.height, thickness });
            }
        }

        // Use explicit floor-slab polygons when provided by the .wfb. Otherwise,
        // approximate visible floor surfaces using each room's polygon, including
        // corridors if they are represented as rooms. These polygons are not a
        // verified outline of the entire building.
        const floors = Array.isArray(level.floors) && level.floors.length
            ? level.floors.map((polygon, i) => requireArray(polygon, `${levelId}.floors[${i}]`)
                .map((p, j) => vec2(p, `${levelId}.floors[${i}][${j}]`)))
            : rooms.map(r => (Array.isArray(r.polygon) ? r.polygon.filter(isVec2) : [])).filter(p => p.length >= 3);
        result.levels.push({
            index, name: typeof level.name === "string" ? level.name : levelId,
            elevation, height: number(level.ceilingHeight, 3), floors, walls, doors: doorGaps, windows: windowPanes
        });

        // paths that cut straight through a solid wall (bad links in the path data, the route would
        // be drawn through the wall). they get checked below once all the paths are in
        // Check navigation paths that may cross walls before exporting edges.
        const levelEdges: NavigatorBuilding["edges"] = [];
        const throughWall = new Set<NavigatorBuilding["edges"][number]>();
        const hitsWall = wallChecker(walls);

        for (const [i, value] of requireArray(level.edges ?? [], `${levelId}.edges`).entries()) {
            const edge = requireObject(value, `${levelId}.edges[${i}]`);
            const a = requireString(edge.a, `${levelId}.edges[${i}].a`);
            const b = requireString(edge.b, `${levelId}.edges[${i}].b`);
            const n1 = knownNodes.get(a), n2 = knownNodes.get(b);
            if (!n1 || !n2) throw new Error(`Invalid .wfb: unknown edge nodes ${levelId}:${a}/${b}`);
            const kind: NavigatorEdgeKind = edge.kind === "stair" || edge.kind === "stairs" ? "stairs"
                : edge.kind === "lift" ? "lift" : "walk";
            // A non-step-free edge without an explicit stair/lift type cannot be accurately
            // represented by Navigator's current client-side step-free routing model.
            if (edge.stepFree === false && kind === "walk") {
                throw new UnsupportedWfbError(`Cannot safely classify non-step-free connection ${levelId}:${a} -> ${levelId}:${b}`);
            }
            const dx = n1.pos[0] - n2.pos[0], dy = n1.pos[1] - n2.pos[1];
            const directDistance = Math.hypot(dx, dy);
            const edgeCost = number(edge.cost, directDistance);
            const out = {
                from: `${levelId}:${a}`, to: `${levelId}:${b}`, kind,
                bidirectional: edge.bidirectional !== false,
                blocked: edge.blocked === true,
                extraCost: Math.max(0, edgeCost - directDistance)
            };
            levelEdges.push(out);
            if (kind === "walk" && hitsWall(n1.pos, n2.pos)) throughWall.add(out);
        }

        // drop a through-wall path only if its two ends can still reach each other another way,
        // so nothing gets cut off (a room with no door at all keeps it until someone adds a door)
        const links = new Map<string, Set<NavigatorBuilding["edges"][number]>>();
        for (const e of levelEdges) for (const n of [e.from, e.to]) {
            if (!links.has(n)) links.set(n, new Set());
            links.get(n)!.add(e);
        }
        const stillJoined = (from: string, to: string) => {
            const seen = new Set([from]);
            const todo = [from];
            while (todo.length) {
                const n = todo.pop()!;
                if (n === to) return true;
                for (const e of links.get(n) ?? []) {
                    const next = e.from === n ? e.to : e.from;
                    if (!seen.has(next)) { seen.add(next); todo.push(next); }
                }
            }
            return false;
        };
        for (const e of throughWall) {
            links.get(e.from)!.delete(e);
            links.get(e.to)!.delete(e);
            if (stillJoined(e.from, e.to)) continue; // fine without it
            links.get(e.from)!.add(e); // only way through, put it back
            links.get(e.to)!.add(e);
        }
        for (const e of levelEdges) {
            if (links.get(e.from)!.has(e)) result.edges.push(e);
        }

        // Starting points come from the level's anchors (Studio saves one per room ticked as
        // "Starting point", id "a-<room id>"). An anchor that just sits inside a room counts too.
        // Match each room to its graph node and any matching start-point anchor.
        const anchors = (Array.isArray(level.anchors) ? level.anchors : []).filter(object);
        for (const room of rooms) {
            const id = requireString(room.id, `${levelId}.room.id`);
            const polygon = Array.isArray(room.polygon) ? room.polygon.filter(isVec2) : [];
            const anchored = anchors.some(a => a.id === `a-${id}` || (isVec2(a.pos) && insidePolygon(a.pos, polygon)));
            const node = [...knownNodes.values()].find(n => n.raw.room === id);
            if (!node) continue; // No point of interest without a navigable node.
            result.pois.push({
                id: `${levelId}:${id}`,
                name: (typeof room.name === "string" && room.name) ||
                    (typeof room.code === "string" && room.code) || `Room ${id}`,
                code: typeof room.code === "string" ? room.code : "",
                node: `${levelId}:${node.id}`,
                category: typeof room.kind === "string" ? room.kind : "unknown",
                description: typeof room.description === "string" ? room.description : "",
                startingPoint: room.startingPoint === true || anchored
            });
        }
    }
    // No starting points marked in Studio yet: let people start from the exits and lobbies,
    // or from any room if there are none of those, so the Navigator is still usable.
    if (!result.pois.some(p => p.startingPoint)) {
        const entrances = result.pois.filter(p => p.category === "exit" || p.category === "lobby");
        for (const p of entrances.length ? entrances : result.pois) p.startingPoint = true;
    }

    // Every inter-floor link must point to a real node. Never silently invent endpoints.
    // Validate inter-floor link endpoints before exporting stairs or lifts.
    const positions = new Map(result.nodes.map(n => [n.id, n]));
    for (const link of rawLinks) {
        const start = positions.get(link.from.id);
        const end = positions.get(link.to.id);
        if (!start || !end) {
            throw new UnsupportedWfbError(`Inter-floor link references missing node ${link.from.id} or ${link.to.id}`);
        }
        const startLevel = result.levels[start.level];
        const endLevel = result.levels[end.level];
        const planar = Math.hypot(start.pos[0] - end.pos[0], start.pos[1] - end.pos[1]);
        const vertical = Math.abs(startLevel.elevation - endLevel.elevation);
        // Navigator's prototype adds a vertical-height penalty to inter-floor edges.
        // This only approximates wf_cli weighted costs; authoritative routes come from wf_cli.
        const approximateBaseCost = planar + vertical;
        result.links.push({
            from: link.from.id, to: link.to.id, kind: link.kind,
            bidirectional: link.bidirectional, blocked: link.blocked,
            extraCost: Math.max(0, (link.cost ?? approximateBaseCost) - approximateBaseCost)
        });
    }
    // Return only the geometry and navigation structures supported by Navigator.
    return result;
}
