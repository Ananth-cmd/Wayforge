# Wayforge MCP server

Lets an AI assistant (Claude Desktop, Claude Code or any MCP client) work with the buildings in the
Studio. It talks to the Studio backend (`studio-web/server`), so that has to be running first.

## Tools

All of these are read-only for now.

| Tool | What it does |
|---|---|
| `list_buildings` | every building, its status and how many rooms are named |
| `get_building` | location, heading, surroundings, and rooms / starting points per floor |
| `list_rooms` | rooms with code, name, kind and area. Filter by level, kind, unnamed or text |
| `check_building` | the Studio's publish checks (errors block publishing, warnings don't) |
| `find_route` | walking directions between two rooms, or to `exit`, optionally step-free |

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
"Is there a step-free route from W1-01-07 to the nearest exit?"
