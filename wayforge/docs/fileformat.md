# building.wfb File Format

A `.wfb` file is JSON. Units are metres, y points up. It's read and written by `wf_doc` (`Serialize.cpp`) using nlohmann::json.

Example: `studio-web/public/samples/sit-punggol.wfb` (built by `tools/build_sit_punggol.py`)

## Layout

```
{
  "version": 1,
  "building": { "id": "", "name": "Square test", "unitsPerMetre": 1.0,
                "latitude": 0.0, "longitude": 0.0, "heading": 0.0 },
  "levels": [
    {
      "id": "L1", "name": "Level 1", "elevation": 0.0, "ceilingHeight": 3.0,
      "walls": [], "openings": [], "rooms": [],
      "nodes": [], "edges": [], "pois": [], "anchors": []
    }
  ],
  "links": [],
  "source": { "file": "plan.png", "pixelsPerMetre": 50.0, "rectified": false },
  "site": { }
}
```
`site` is optional (see "Site" below).

## Building
| Field | Meaning |
|---|---|
| version | file format version |
| building.name | building name |
| building.unitsPerMetre | always 1 (metres) |
| building.latitude, longitude | where point (0, 0) of the plan is on the map, in degrees. Both 0 means not set. Accurate to about 1 m |
| building.heading | which way "up" on the plan faces, in degrees clockwise from north |
| building.blockColours | optional. Colour of each block in the Navigator's 3D campus: { "E2": "#rrggbb" } |
| building.blockFacades | optional. Exterior finish of each block: { "E2": { ... } }, see "Block facades" below |
| source.file | picture or SVG it came from |
| source.pixelsPerMetre | picture scale used |
| source.rectified | true if the photo was straightened |

## Level (one floor)
| Field | Meaning |
|---|---|
| id | e.g. "L1" |
| name | e.g. "Level 1" |
| elevation | height above ground (m) |
| ceilingHeight | floor to ceiling (m) |

## Wall
| Field | Meaning |
|---|---|
| id | e.g. "w1" |
| a, b | start and end point [x, y] |
| thickness | metres |
| confidence | 0 to 1, how sure the engine is |

## Opening (door or window)
| Field | Meaning |
|---|---|
| id | e.g. "o1" |
| wall | id of the wall it is in |
| type | "door", "window" or "opening" |
| offset | distance from the wall's start point (m) |
| width, height, sill | size (m) |
| confidence | 0 to 1 |

## Room
| Field | Meaning |
|---|---|
| id | e.g. "r1" |
| code | e.g. "A1" |
| name | e.g. "Lecture Room" |
| kind | unknown, classroom, lab, office, toilet, corridor, stair, lift, lobby, food, storage, exit |
| polygon | outline points [[x, y], ...] |
| centroid | centre point [x, y] |
| area | square metres |
| boundary | ids of the walls around it |
| confidence | 0 to 1 |

## Navigation (filled in by `wf_cli build`, `wf_cli graph` or `wf_build_graph` in the DLL)
| Item | Fields |
|---|---|
| node | id, pos [x, y], room, kind (room, door, corridor, stair, lift, exit, poi) |
| edge | a, b (node ids), cost, stepFree, via (door id) |
| link (between levels) | a, b, kind (stair, lift, ramp), stepFree, cost |

- Node ids are only unique on their own floor, so links and routes write them as `"LEVEL:NODE"`, e.g. `"L2:n100045"`.
- A door with a room on only one side leads outside, so its node kind is `exit`.
- Links are made for you: a stair room is linked to the stair room in the same spot (within 3 m) on
  the floor above, and the same for lifts. Lift links are step-free, stair links are not.
- The paths are worked out again from the walls, doors and rooms every time, so nodes, edges and
  links can be deleted safely.

## Other
| Item | Fields |
|---|---|
| poi | id, kind (e.g. "toilet"), pos, label |
| anchor (QR point) | id, pos, name, heading |

## Site (optional)
What is around the building, in the same metres as the levels: along the plan's own x / y axes, so
with `heading` 0 that is x east, y north. It is only drawn
(by the Navigator), never used for the walking paths. The engine does not read inside it: `wf_cli`
and the DLL keep it as it is when they load and save a file. The SIT Punggol sample has one, made by
`tools/sit_surroundings.py` from OpenStreetMap; the MCP server's `fetch_surroundings` makes one for
any building with a location.

| Field | Meaning |
|---|---|
| source | where the data came from |
| bounds | [x0, y0, x1, y1] of the area covered |
| areas | list of { kind, name, polygon }. kind: water, park, grass, trees, plaza |
| roads | list of { kind, name, width, bridge, points }. kind: road, path, cycle. width in metres |
| buildings | neighbouring buildings: { name, kind, levels, polygon } |
| landmarks | named points to find your way by: { name, kind, pos }. kind: mrt, bus, food, shop, park |
| bridges | colours of link bridges: { room, level, colour } with the bridge's room id and "#rrggbb" |

## Block facades (optional)
`building.blockFacades` describes the outside of a block, and the Navigator draws the block's walls
from it in the 3D campus. A block without a description uses its built-in finish. The block name is the
part of the room codes before the dash ("E6" in "E6-02-01"). It is drawing only.

```
"blockFacades": {
  "E6": {
    "wall": "#f3f3f0",
    "windows": { "style": "ribbon", "glass": "#7f95a0", "spacing": 1.5, "sill": 1.35, "height": 1.95 },
    "band": { "colour": "#ffffff", "height": 0.5 },
    "planting": true
  }
}
```
Colours are "#rrggbb", sizes metres. The pattern repeats on every floor, and the window spacing
is adjusted so that only whole windows are drawn. Only `wall` is required.

| Field | Meaning |
|---|---|
| wall | main wall colour |
| windows.style | separate (single windows), ribbon (one strip along the floor) or full (glass from floor to ceiling) |
| windows.glass, frame | colours |
| windows.spacing | distance between windows, or between the frame posts of a ribbon or glass wall |
| windows.width | separate only |
| windows.height, sill | size of the glass and its height above the floor. Not used by full |
| windows.staggered | separate only. true moves every second floor along by half a spacing |
| windows.hood | separate only. Colour of a sunshade box over each window |
| band | edge of the floor slab: { colour, height } |
| fins | upright strips: { colour, width, spacing } |
| slats | level strips: { colour, height, spacing } |
| planting | true for plants along the foot of each floor |
| roof | roof colour |

The backend checks the values when it hands the building to the Navigator: a part without its colour
is left out, and sizes that don't fit on a floor are limited.

## Rules
- Ids are short (w12, o3, r5) so the file is easy to read.
- A door is stored by its wall and offset, not by x/y.
- Unknown fields are ignored when loading (except `site`, which is kept).
- A missing or broken file gives an error message instead of crashing.