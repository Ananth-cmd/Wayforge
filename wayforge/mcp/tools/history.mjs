/*!
 * \file history.mjs
 * \brief MCP tools for the draft history: list recent changes and undo the last AI change
 *
 * The Studio server keeps the draft as it was before each save (last 20),
 * with who saved it ("studio" or "mcp") and a note. undo_last_change only
 * takes back a change made through MCP: if someone saved in the Studio site
 * after it, that edit is theirs to undo, so the tool refuses.
 *
 * Links: server.mjs (registers these), studio.mjs (history and undo calls),
 * common.mjs (queued, shared with the edit tools).
 *
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 * Contribution: Ananthan Elangovan
 * AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.
 * \date 2026-12-06
 */
import { getHistory, undoChange } from "../studio.mjs";
import { READ_ONLY, buildingId, queued, reply } from "./common.mjs";

const by = (who) => (who === "mcp" ? "AI assistant" : "Studio site");

export function registerHistoryTools(server) {
  server.registerTool("list_changes", {
    title: "Recent changes",
    description: "The last changes saved to a building's draft (up to 20), newest first: when, made by the AI assistant or in the Studio site, and what changed. canUndo says whether undo_last_change can take back the newest one.",
    inputSchema: { building: buildingId },
    annotations: READ_ONLY,
  }, async ({ building }) => {
    const list = await getHistory(building);
    return reply({
      canUndo: list[0]?.by === "mcp",
      changes: list.map((h) => ({ at: h.at, by: by(h.by), note: h.note || null })),
    });
  });

  server.registerTool("undo_last_change", {
    title: "Undo the last AI change",
    description: "Puts the draft back to how it was before the newest change, if that change was made by the AI assistant. Call it again to go back further. Published versions are not affected.",
    inputSchema: { building: buildingId },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, async ({ building }) => reply(await queued(building, async () => {
    const [last] = await getHistory(building);
    if (!last) throw new Error("nothing to undo");
    if (last.by !== "mcp") throw new Error(`the newest change (${last.at}) was made in the Studio site; undo it there`);
    await undoChange(building, last.at);
    return { undone: { at: last.at, note: last.note || null } };
  })));
}
