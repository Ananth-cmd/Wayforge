# Wayforge MCP server

Lets an AI assistant (Claude, Claude Code or any MCP client) work with the buildings in the
Studio. It talks to the Studio backend (`studio-web/server`), so that has to be running first.

Two ways to run it, with the same tools:

| | `remote.mjs` (online) | `server.mjs` (on your own machine) |
|---|---|---|
| For | anyone: add `https://wayforgestudio.duckdns.org/mcp` as a connector | developers testing locally |
| Sign-in | Wayforge sign-in page (OAuth), checked against the Studio team login | none, it runs as you |
| Setup for the user | paste the link (steps on the Studio's **Connect AI** page) | Node, this folder, a config file |

## Tools

Looking (read-only):

| Tool | What it does |
|---|---|
| `list_buildings` | every building, its status and how many rooms are named |
| `get_building` | location, heading, surroundings, and rooms / starting points per floor |
| `list_rooms` | rooms with code, name, kind, area and centre. Filter by level, kind, unnamed or text |
| `check_building` | the Studio's publish checks (errors block publishing, warnings don't) |
| `find_route` | walking directions between two rooms, or to `exit`, optionally step-free |
| `list_changes` | the last 20 changes to the draft, and who made them (AI or Studio site) |
| `find_place` | where a named place is ("Northpoint City, Yishun"), from OpenStreetMap's search |

Changing the draft:

| Tool | What it does |
|---|---|
| `tag_rooms` | code, name, kind and starting point for up to 500 rooms in one save |
| `set_block` | puts a block (like `E2`) on the room codes of a level or the whole building |
| `set_location` | latitude / longitude of the building's middle (or a room, or plan point 0,0) and its heading |
| `set_floor_height` | spaces the floors evenly, then rebuilds the walking paths |
| `align_to_map` | finds the building's outline on OpenStreetMap and lines the plan up with it |
| `fetch_surroundings` | roads, paths, water, parks, neighbouring buildings and landmarks from OpenStreetMap |
| `undo_last_change` | takes back the newest change, only if the AI made it |

Edits only touch the draft. Publishing stays in the Studio site. Every editing tool takes
`dryRun: true` to show what would change without saving. Room codes have to stay unique, so an
edit that would duplicate one is refused and nothing is saved. Every save keeps the old draft on
the Studio server (last 20), which is what undo uses.

Placing a building: `find_place` for its coordinates, `set_location` with them (a few tens of metres
off is fine), then `align_to_map` to snap it onto its OpenStreetMap outline (it reports how well the
outline matched and changes nothing below 60%), then `fetch_surroundings`. Moving the building again
makes the surroundings out of date, and the result says so.

`find_place` uses Nominatim, OpenStreetMap's search: one search a second at most, as its usage
policy asks. The other OpenStreetMap tools run `tools/sit_surroundings.py`, so they need Python 3
(standard library only), and download from the public Overpass servers. Those are slow or busy at
times: a call can take up to a minute, and when both servers are down the tool says to try again
later. Results are kept for 10 minutes, so a dry run and the real run download once. Map data is
© OpenStreetMap contributors (ODbL), and that credit has to be shown wherever the map is shown.

## Online (remote.mjs)

`studio-web/deploy/setup-vm.sh` runs it on the team server as the `wayforge-mcp` service, and nginx
sends `/mcp` and the sign-in addresses (`/authorize`, `/token`, `/register`, `/revoke`, `/login`,
`/.well-known/oauth-*`) to it without the team login prompt, because it signs people in itself:

1. The assistant registers itself (only Claude's callback addresses, or addresses on the user's own
   machine, are accepted; `MCP_REDIRECTS` changes the list).
2. The user signs in on our page with the Studio team login. The server checks it by asking
   nginx (`LOGIN_CHECK_URL`, behind the same login), so there is one password; it refuses to start
   if that address lets anyone in. 10 sign-in attempts per 15 minutes per address.
3. The assistant gets a 1-hour access token and a 30-day refresh token (replaced on each use).
   Tokens are stored as hashes in `mcp/data/auth.json`, which a new deploy keeps.

Everyone who signs in sees every building, the same as the Studio site today. Per-company
accounts need accounts in the Studio first.

Try it locally (needs a login check: any address that answers 401 without the right Basic login):
```
PUBLIC_URL=http://localhost:3100 LOGIN_CHECK_URL=https://wayforgestudio.duckdns.org/api/health node remote.mjs
claude mcp add --transport http wayforge http://localhost:3100/mcp
```

## Setup (on your own machine)

```
cd wayforge/mcp
npm install
```

Start the Studio server (`npm run server` in `studio-web`), then add this to the client.

Claude Code:
```
claude mcp add wayforge -- node C:/path/to/wayforge/mcp/server.mjs
```

Claude Desktop (`claude_desktop_config.json`):
```json
{
  "mcpServers": {
    "wayforge": {
      "command": "node",
      "args": ["C:/path/to/wayforge/mcp/server.mjs"],
      "env": { "STUDIO_URL": "http://127.0.0.1:8080" }
    }
  }
}
```

Optional environment variables:

| Variable | Default | |
|---|---|---|
| `STUDIO_URL` | `http://127.0.0.1:8080` | the Studio server |
| `WF_PYTHON` | `python` (Windows), `python3` | Python 3 for the OpenStreetMap tools |
| `WF_OVERPASS` | the two public servers | Overpass servers to use instead, comma-separated (e.g. a self-hosted one) |
| `WF_NOMINATIM` | `https://nominatim.openstreetmap.org` | the place search server |

Example questions: "Which rooms on L2 still need a name?", "Is SIT Punggol ready to publish?",
"Is there a step-free route from W1-01-07 to the nearest exit?", "Number the unnamed rooms on L1
E2-01-01 onwards, west to east", "Undo that", "This building is Northpoint City in Yishun, put it
on the map and add what's around it".
