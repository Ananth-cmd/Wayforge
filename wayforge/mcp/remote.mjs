#!/usr/bin/env node
/*!
 * \file remote.mjs
 * \brief Wayforge MCP server over HTTPS with sign-in, for assistants added by link (a Claude.ai connector)
 *
 * Routes (behind nginx, which adds HTTPS):
 *   POST /mcp                          the MCP endpoint (Streamable HTTP), needs a Bearer token
 *   /.well-known/oauth-*               how clients find the sign-in (RFC 8414, RFC 9728)
 *   /register /authorize /token /revoke  OAuth, from the SDK's mcpAuthRouter
 *   POST /login                        the sign-in form (auth.mjs)
 * The MCP endpoint is stateless: each request gets a new server object, so
 * nothing is lost between requests or restarts. Edits to one building still
 * run one at a time (the queue in tools/common.mjs is shared by the process).
 *
 * Environment:
 *   PUBLIC_URL       address people use, e.g. https://wayforgestudio.duckdns.org (required)
 *   PORT, HOST       where to listen (default 3100 on 127.0.0.1; nginx sends requests here)
 *   STUDIO_URL       the Studio backend (studio.mjs, default http://127.0.0.1:8080)
 *   LOGIN_CHECK_URL  an address behind the Studio login (default PUBLIC_URL/api/health);
 *                    must answer 401 without a login, checked at start
 *   MCP_DATA         folder for registered clients and tokens (default mcp/data)
 *   MCP_REDIRECTS    allowed redirect addresses, comma-separated (default Claude's callbacks);
 *                    http addresses on the user's own machine are always allowed
 *   WF_PYTHON, WF_OVERPASS, WF_NOMINATIM  as for server.mjs (OpenStreetMap tools)
 *
 * Links: auth.mjs (sign-in), wayforge.mjs (the tools), server.mjs (stdio version),
 * studio-web/deploy/setup-vm.sh (service and nginx on the server).
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-08
 */
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rateLimit } from "express-rate-limit";
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { WayforgeAuth, checkLoginUrl } from "./auth.mjs";
import { createServer } from "./wayforge.mjs";

const CLAUDE_CALLBACKS = "https://claude.ai/api/mcp/auth_callback,https://claude.com/api/mcp/auth_callback";

if (!process.env.PUBLIC_URL) {
  console.error("PUBLIC_URL is required, e.g. https://wayforgestudio.duckdns.org");
  process.exit(2);
}
const PUBLIC_URL = new URL(process.env.PUBLIC_URL);
const PORT = Number(process.env.PORT || 3100);
const HOST = process.env.HOST || "127.0.0.1";
const LOGIN_CHECK_URL = process.env.LOGIN_CHECK_URL || new URL("/api/health", PUBLIC_URL).href;
const DATA = process.env.MCP_DATA || path.join(path.dirname(fileURLToPath(import.meta.url)), "data");
const REDIRECTS = (process.env.MCP_REDIRECTS || CLAUDE_CALLBACKS).split(",").map((s) => s.trim()).filter(Boolean);
const MCP_URL = new URL("/mcp", PUBLIC_URL);

try {
  await checkLoginUrl(LOGIN_CHECK_URL);
} catch (e) {
  console.error(`not starting: ${e.cause?.code ? `${LOGIN_CHECK_URL} unreachable (${e.cause.code})` : e.message}`);
  process.exit(1);
}

const auth = new WayforgeAuth({ dataDir: DATA, loginCheckUrl: LOGIN_CHECK_URL, redirects: REDIRECTS, resource: MCP_URL });
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", "loopback"); // client addresses for the rate limits come from nginx's X-Forwarded-For

app.use(mcpAuthRouter({ provider: auth, issuerUrl: PUBLIC_URL, resourceServerUrl: MCP_URL, resourceName: "Wayforge Studio" }));

// 10 wrong or right passwords per 15 minutes from one address; nginx's own login has no limit of its own
app.post("/login",
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false,
    handler: (req, res) => res.status(429).type("text/plain").send("Too many sign-in attempts. Wait 15 minutes and try again.") }),
  express.urlencoded({ extended: false, limit: "10kb" }),
  (req, res, next) => auth.login(req, res).catch(next));

app.post("/mcp",
  requireBearerAuth({ verifier: auth, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(MCP_URL), expectedResource: MCP_URL }),
  express.json({ limit: "2mb" }),
  async (req, res) => {
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
    }
  });

// stateless: no event stream to open (GET) and no session to end (DELETE)
app.all("/mcp", (req, res) => res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null }));

app.listen(PORT, HOST, () => {
  console.log(`Wayforge MCP server on http://${HOST}:${PORT}, public address ${MCP_URL.href}`);
  console.log(`  sign-in checked against ${LOGIN_CHECK_URL}; redirects allowed: ${REDIRECTS.join(", ")} and http loopback`);
}).on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is already in use` : e);
  process.exit(1);
});
