# Wayforge MCP server

Lets an AI assistant (Claude Desktop, Claude Code or any MCP client) work with the buildings in the
Studio. It talks to the Studio backend (`studio-web/server`), so that has to be running first.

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

Changing the draft:

| Tool | What it does |
|---|---|
| `tag_rooms` | code, name, kind and starting point for up to 500 rooms in one save |
| `set_block` | puts a block (like `E2`) on the room codes of a level or the whole building |
| `undo_last_change` | takes back the newest change, only if the AI made it |

Edits only touch the draft. Publishing stays in the Studio site. `tag_rooms` and `set_block` take
`dryRun: true` to show what would change without saving. Room codes have to stay unique, so an
edit that would duplicate one is refused and nothing is saved. Every save keeps the old draft on
the Studio server (last 20), which is what undo uses.

## Setup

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

`STUDIO_URL` is optional and defaults to `http://127.0.0.1:8080`.

Example questions: "Which rooms on L2 still need a name?", "Is SIT Punggol ready to publish?",
"Is there a step-free route from W1-01-07 to the nearest exit?", "Number the unnamed rooms on L1
E2-01-01 onwards, west to east", "Undo that".
