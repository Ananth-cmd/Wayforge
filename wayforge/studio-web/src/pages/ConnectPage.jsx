/*!
 * \file ConnectPage.jsx
 * \brief "Connect your AI": how to add the Studio to Claude (or another AI assistant) as a connector
 *
 * Shows the connector link (this site's /mcp, served by wayforge/mcp/remote.mjs) with a copy
 * button, the steps for Claude and Claude Code, and what the assistant can and can't do.
 * Written for building managers, like Guide.jsx, so no protocol words beyond "connector".
 *
 * Links: App.jsx (#/connect), wayforge/mcp/README.md, studio-web/deploy/setup-vm.sh (nginx /mcp).
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-08
 */
import { useState } from "react";
import { api } from "../api/api.js";

const EXAMPLES = [
  "Which rooms on Level 2 still need a name?",
  "Number the unnamed rooms on Level 1 from E2-01-01, west to east. Show me first.",
  "Is this building ready to publish? What's missing?",
  "Is there a step-free route from the lobby to E2-05-12?",
  "This building is Northpoint City in Yishun. Put it on the map and add what's around it.",
  "Undo that.",
];

export default function ConnectPage() {
  const link = `${window.location.origin}/mcp`;
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy this link:", link); // clipboard blocked (plain http or browser setting)
    }
  };

  return (
    <div className="page help-page connect-page">
      <h1>Connect your AI assistant</h1>
      <p>
        Add the Studio to Claude, or another AI assistant that takes connectors, and ask it in plain words to
        name rooms, check a building before publishing, test routes, or put a building on the map with what's around it.
      </p>
      {api.mode === "mock" && (
        <p className="error-text">This is the offline demo. Connecting needs the Studio server.</p>
      )}

      <h2>Connector link</h2>
      <div className="connect-link">
        <code>{link}</code>
        <button className="primary" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      </div>

      <h2>Claude (claude.ai or the Claude app)</h2>
      <ol>
        <li>Open <b>Settings</b>, then <b>Connectors</b>.</li>
        <li>Click <b>Add custom connector</b>, call it <b>Wayforge Studio</b> and paste the link above.</li>
        <li>Click <b>Connect</b>. A Wayforge sign-in page opens: sign in with your Studio login.</li>
        <li>Start a new chat and ask away. Claude asks before it changes anything.</li>
      </ol>

      <h2>Claude Code</h2>
      <p>Run this, then type <code>/mcp</code> in Claude Code and sign in:</p>
      <p><code>claude mcp add --transport http wayforge {link}</code></p>

      <h2>Things to ask</h2>
      <ul>{EXAMPLES.map((e) => <li key={e}>"{e}"</li>)}</ul>

      <h2>Good to know</h2>
      <ul>
        <li>The assistant only changes the <b>draft</b>. Publishing and deleting buildings stay with you, here in the Studio.</li>
        <li>Every change is kept. Ask <b>"what did you change?"</b> to see them, or <b>"undo that"</b> to take the last one back.</li>
        <li>Close the building in the Studio while the assistant works on it, then open it again to see the changes. Saving an editor that was already open would replace them.</li>
        <li>Map data comes from OpenStreetMap: <span className="muted">© OpenStreetMap contributors</span>.</li>
      </ul>
    </div>
  );
}
