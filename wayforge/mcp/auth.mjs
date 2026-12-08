/*!
 * \file auth.mjs
 * \brief OAuth sign-in for the remote MCP server: Studio login page, codes and tokens
 *
 * Implements the SDK's OAuthServerProvider (used by mcpAuthRouter in
 * remote.mjs): dynamic client registration, the authorization page, PKCE
 * codes, access and refresh tokens, revocation. Signing in uses the Studio
 * login itself: the name and password are tried against LOGIN_CHECK_URL, an
 * address behind the Studio's login (nginx checks it), so there is one
 * password and changing it in nginx changes it here.
 *
 * Safety:
 *  - redirect addresses must be on the allowed list (Claude's callbacks by
 *    default) or on the user's own machine (http loopback), so a code can't
 *    be sent to someone else's site
 *  - the page keeps the request on the server and the form only carries its
 *    random id, so the request can't be altered between page and sign-in
 *  - codes are single use, last 5 minutes and are bound to the client, the
 *    redirect address and the PKCE challenge
 *  - tokens are stored as SHA-256 hashes; access tokens last 1 hour, refresh
 *    tokens 30 days and are replaced each time they are used
 *  - the page can't be framed by another site and isn't cached
 *
 * Clients and tokens are kept in <dataDir>/auth.json, so a restart or a new
 * deploy doesn't sign everyone out.
 *
 * Links: remote.mjs (routes and settings), SDK server/auth/provider.d.ts.
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-08
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { InvalidClientMetadataError, InvalidGrantError, InvalidTargetError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_S = 30 * 24 * 60 * 60;
const CODE_TTL_MS = 5 * 60 * 1000;
const PENDING_TTL_MS = 15 * 60 * 1000;
const LOGIN_TIMEOUT_MS = 10000;
const MAX_CLIENTS = 500;  // registered apps kept; the oldest go first

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const nowS = () => Math.floor(Date.now() / 1000);
const newSecret = () => crypto.randomBytes(32).toString("base64url");
const hashOf = (token) => crypto.createHash("sha256").update(token).digest("hex");
const sameResource = (a, b) => a.href.replace(/#.*$/, "").replace(/\/$/, "") === b.href.replace(/#.*$/, "").replace(/\/$/, "");
const html = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const basic = (name, password) => "Basic " + Buffer.from(`${name}:${password}`, "utf8").toString("base64");

// A redirect address is allowed when it is on the list exactly, or is http on the user's own machine (any port)
export function redirectAllowed(uri, allowed) {
  if (allowed.includes(uri)) return true;
  try {
    const u = new URL(uri);
    return u.protocol === "http:" && LOOPBACK.has(u.hostname);
  } catch {
    return false;
  }
}

// Throws unless url refuses requests without a login and with a wrong one; otherwise every password would pass
export async function checkLoginUrl(url) {
  for (const auth of [null, basic("wayforge-check", newSecret())]) {
    const res = await fetch(url, { headers: auth ? { Authorization: auth } : {}, redirect: "manual", signal: AbortSignal.timeout(LOGIN_TIMEOUT_MS) });
    if (res.status !== 401) throw new Error(`LOGIN_CHECK_URL ${url} answered ${res.status} ${auth ? "to a wrong password" : "without a login"}; it must answer 401`);
  }
}

export class WayforgeAuth {
  // resource: URL of the MCP endpoint, the only audience tokens are issued for
  constructor({ dataDir, loginCheckUrl, redirects, resource }) {
    this.file = path.join(dataDir, "auth.json");
    this.loginCheckUrl = loginCheckUrl;
    this.redirects = redirects;
    this.resource = resource;
    this.codes = new Map();    // code -> { clientId, user, challenge, redirectUri, scopes, expires }
    this.pending = new Map();  // request id -> { client, params, expires }
    fs.mkdirSync(dataDir, { recursive: true });
    try { this.data = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { this.data = { clients: {}, tokens: {} }; }
  }

  save() {
    const t = nowS();
    for (const [h, tok] of Object.entries(this.data.tokens)) if (tok.expiresAt <= t) delete this.data.tokens[h];
    const clients = Object.values(this.data.clients).sort((a, b) => (b.client_id_issued_at ?? 0) - (a.client_id_issued_at ?? 0));
    for (const c of clients.slice(MAX_CLIENTS)) delete this.data.clients[c.client_id];
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  get clientsStore() {
    return {
      getClient: (id) => this.data.clients[id],
      registerClient: (client) => {
        const bad = (client.redirect_uris || []).find((u) => !redirectAllowed(u, this.redirects));
        if (bad) throw new InvalidClientMetadataError(`redirect_uri ${bad} is not allowed on this server (MCP_REDIRECTS)`);
        this.data.clients[client.client_id] = client;
        this.save();
        return client;
      },
    };
  }

  // Shows the sign-in page; the request stays here and the form carries only its id
  async authorize(client, params, res) {
    if (params.resource && !sameResource(params.resource, this.resource)) throw new InvalidTargetError(`tokens are only issued for ${this.resource.href}`);
    const t = Date.now();
    for (const [id, p] of this.pending) if (p.expires <= t) this.pending.delete(id);
    const id = newSecret();
    this.pending.set(id, { client, params, expires: t + PENDING_TTL_MS });
    this.page(res, id, client, params);
  }

  page(res, id, client, params, error = "") {
    const app = client.client_name || "An AI assistant";
    const to = new URL(params.redirectUri).host;
    res.set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY",
      // no form-action rule: browsers apply it to the redirect after sign-in too, which goes to the client's site
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", "Referrer-Policy": "no-referrer" });
    res.status(error ? 401 : 200).send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in - Wayforge Studio</title>
<style>
body{font:16px/1.5 system-ui,sans-serif;background:#f4f5f7;color:#1c1e21;margin:0;display:grid;place-items:center;min-height:100vh}
main{background:#fff;border-radius:12px;box-shadow:0 2px 12px #0001;padding:28px;width:min(380px,calc(100vw - 32px));box-sizing:border-box}
h1{font-size:20px;margin:0 0 8px}p{margin:0 0 16px;color:#4b4f56}label{display:block;margin:0 0 12px;font-weight:600}
input{display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:9px 10px;border:1px solid #c9ccd1;border-radius:8px;font:inherit}
.row{display:flex;flex-direction:row-reverse;gap:8px;margin-top:8px}button{flex:1;padding:10px;border-radius:8px;border:0;font:inherit;font-weight:600;cursor:pointer}
.go{background:#2563eb;color:#fff}.no{background:#e4e6eb;color:#1c1e21}.err{color:#b42318;font-weight:600}.small{font-size:13px}
</style></head><body><main>
<h1>Sign in to Wayforge Studio</h1>
<p><b>${html(app)}</b> wants to read and edit the buildings in Wayforge Studio. It can change drafts; publishing stays with you in the Studio.</p>
${error ? `<p class="err" role="alert">${html(error)}</p>` : ""}
<form method="post" action="/login">
<input type="hidden" name="request" value="${html(id)}">
<label>Name <input name="username" autocomplete="username" required autofocus></label>
<label>Password <input name="password" type="password" autocomplete="current-password" required></label>
<div class="row"><button class="go" name="action" value="allow">Sign in and allow</button><button class="no" name="action" value="cancel" formnovalidate>Cancel</button></div>
</form>
<p class="small">Use your Wayforge Studio login. You will be sent back to ${html(to)}.</p>
</main></body></html>`);
  }

  // POST /login: check the Studio login, then send a single-use code back to the client
  async login(req, res) {
    const { request, username = "", password = "", action } = req.body || {};
    const p = this.pending.get(request);
    if (!p || p.expires <= Date.now()) {
      this.pending.delete(request);
      return res.status(400).type("text/plain").send("This sign-in page has expired. Start connecting again from your AI assistant.");
    }
    const back = new URL(p.params.redirectUri);
    if (p.params.state !== undefined) back.searchParams.set("state", p.params.state);
    if (action === "cancel") {
      this.pending.delete(request);
      back.searchParams.set("error", "access_denied");
      return res.redirect(302, back.href);
    }
    let ok;
    try {
      ok = !username.includes(":") && (await fetch(this.loginCheckUrl, {
        headers: { Authorization: basic(username, password) }, redirect: "manual", signal: AbortSignal.timeout(LOGIN_TIMEOUT_MS),
      })).status === 200;
    } catch {
      return this.page(res, request, p.client, p.params, "The login can't be checked right now. Try again in a minute.");
    }
    if (!ok) return this.page(res, request, p.client, p.params, "Wrong name or password.");
    this.pending.delete(request);
    const code = newSecret();
    this.codes.set(code, { clientId: p.client.client_id, user: username, challenge: p.params.codeChallenge,
      redirectUri: p.params.redirectUri, scopes: p.params.scopes || [], expires: Date.now() + CODE_TTL_MS });
    back.searchParams.set("code", code);
    res.redirect(302, back.href);
  }

  // The code's entry, or InvalidGrantError when it is unknown, expired or belongs to another client
  codeFor(client, code) {
    const c = this.codes.get(code);
    if (!c || c.expires <= Date.now() || c.clientId !== client.client_id) {
      this.codes.delete(code);
      throw new InvalidGrantError("invalid or expired authorization code");
    }
    return c;
  }

  async challengeForAuthorizationCode(client, code) {
    return this.codeFor(client, code).challenge;
  }

  async exchangeAuthorizationCode(client, code, _verifier, redirectUri, resource) {
    const c = this.codeFor(client, code);
    this.codes.delete(code); // single use, even when the checks below fail
    if (redirectUri && redirectUri !== c.redirectUri) throw new InvalidGrantError("redirect_uri does not match the authorization request");
    if (resource && !sameResource(resource, this.resource)) throw new InvalidTargetError(`tokens are only issued for ${this.resource.href}`);
    return this.issue(client.client_id, c.user, c.scopes);
  }

  async exchangeRefreshToken(client, refreshToken, scopes, resource) {
    const h = hashOf(refreshToken);
    const t = this.data.tokens[h];
    if (!t || t.kind !== "refresh" || t.clientId !== client.client_id || t.expiresAt <= nowS()) throw new InvalidGrantError("invalid or expired refresh token");
    if (resource && !sameResource(resource, this.resource)) throw new InvalidTargetError(`tokens are only issued for ${this.resource.href}`);
    delete this.data.tokens[h]; // replaced by the new one below
    return this.issue(client.client_id, t.user, scopes?.length ? scopes.filter((s) => t.scopes.includes(s)) : t.scopes);
  }

  issue(clientId, user, scopes) {
    const access = newSecret(), refresh = newSecret(), t = nowS();
    this.data.tokens[hashOf(access)] = { kind: "access", clientId, user, scopes, expiresAt: t + ACCESS_TTL_S };
    this.data.tokens[hashOf(refresh)] = { kind: "refresh", clientId, user, scopes, expiresAt: t + REFRESH_TTL_S };
    this.save();
    return { access_token: access, token_type: "bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: scopes.join(" ") };
  }

  async verifyAccessToken(token) {
    const t = this.data.tokens[hashOf(token)];
    if (!t || t.kind !== "access" || t.expiresAt <= nowS()) throw new InvalidTokenError("invalid or expired access token");
    return { token, clientId: t.clientId, scopes: t.scopes, expiresAt: t.expiresAt, resource: this.resource, extra: { user: t.user } };
  }

  async revokeToken(client, { token }) {
    const h = hashOf(token);
    if (this.data.tokens[h]?.clientId === client.client_id) {
      delete this.data.tokens[h];
      this.save();
    }
  }
}
