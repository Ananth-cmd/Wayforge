#!/usr/bin/env node
/*!
 * \file server.mjs
 * \brief Wayforge MCP server over stdio, for an assistant on the same machine
 *
 * The assistant (Claude Desktop, Claude Code, any MCP client) starts this as
 * a child process and talks to it over stdin / stdout, so stdout carries the
 * protocol and logging goes to stderr only. For assistants elsewhere (a
 * Claude.ai connector) the same tools are served over HTTPS by remote.mjs.
 *
 * Environment: STUDIO_URL, the Studio server (default http://127.0.0.1:8080);
 * WF_PYTHON, the Python 3 that runs tools/sit_surroundings.py for the
 * OpenStreetMap tools (default "python" on Windows, "python3" elsewhere).
 *
 * Links: wayforge.mjs (the tools), remote.mjs, README.md (client setup).
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-06
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./wayforge.mjs";

await createServer().connect(new StdioServerTransport());
console.error("wayforge MCP server ready (stdio)");
