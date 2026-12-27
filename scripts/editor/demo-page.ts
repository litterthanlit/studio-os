/** The simulated chat with Studio's real rules behind it and a scripted agent. Runs from one file with no server. */
import { designRequest, designSession, type DesignRecord, type DesignStore } from "../../lib/editor/session";
import type { Op } from "../../lib/editor/kind";
import { chatPage, chatStyle, type Json } from "./host";

declare const EDITOR_HTML: string;
const designs = new Map<string, DesignRecord>();
const store: DesignStore = {
  latest: async () => [...designs.keys()].at(-1),
  head: async (id) => designs.get(id),
  read: async (id) => structuredClone(designs.get(id)),
  async write(record, expected) {
    if ((designs.get(record.designId)?.revision ?? 0) !== expected) return false;
    designs.set(record.designId, structuredClone(record));
    return true;
  },
  async select(id, selection) { const it = designs.get(id); if (it) it.selection = selection; },
};
const run = (input: object) =>
  designSession(store, designRequest.parse({ projectId: "demo", ...input }), { id: () => "demo-" + Math.random().toString(36).slice(2, 12) }) as Promise<Json>;

async function call(name: string, args: object) {
  await new Promise((done) => setTimeout(done, 90));
  if (name === "app_sync_design") return { content: [], structuredContent: await run({ ...args, projectId: "demo", action: "sync" }) };
  const { doc, ...identity } = await run({ ...args, action: "open" });
  return { content: [], structuredContent: { ...identity, projectId: "demo" }, _meta: { "studio-os/design": doc } };
}

const ideas: Record<string, { note: string; reply: string; ops(selected: string): Op[] }> = {
  "Make it calmer": { note: "Calmer spacing and color", reply: "I opened up the spacing and softened the fields.", ops: () => [
    { op: "layout", gap: 24 },
    { op: "style", part: "amount", set: { background: "#F7F7F5", padding: 22 } },
    { op: "style", part: "person", set: { background: "#F7F7F5", padding: 22 } },
    { op: "style", part: "send", set: { background: "#3A3F4B" } },
  ] },
  "Match what I selected to the balance card": { note: "Matched to the balance card", reply: "Done. It now shares the balance card’s blue.", ops: (selected) => [
    { op: "style", part: selected, set: { background: "#364EE1", ...(selected === "send" ? {} : { borderRadius: 17 }) } },
  ] },
  "Show me another idea": { note: "A stacked version", reply: "I added a second version with one column and the recipient first. Your version is still there. Use Compare to see both.", ops: () => [
    { op: "variant", id: "idea" + Date.now().toString(36), name: "Stacked" },
    { op: "layout", order: ["person", "amount", "wallet", "activity"], columns: 1, gap: 20 },
    { op: "text", part: "heading", text: "Who’s it for?" },
  ] },
};

document.head.append(Object.assign(document.createElement("style"), { textContent: chatStyle }));
let designId = "";
const chat = chatPage({
  html: EDITOR_HTML, call, theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light", suggestions: Object.keys(ideas),
  async onSay(text) {
    chat.say("you", text);
    const heard = chat.state.context;
    const revision = Number(/revision (\d+)/.exec(heard)?.[1] ?? 1);
    const selected = /\(part ([^)]+)\)/.exec(heard)?.[1] ?? "person";
    const fresh = /since your last edit:\n((?:- .*\n?)+)/.exec(heard)?.[1]?.trim().split("\n").map((line) => line.slice(2)) ?? [];
    const idea = ideas[text];
    await new Promise((done) => setTimeout(done, 900));
    if (!idea) return chat.say("agent", "This is a scripted stand-in for an agent. It only answers the suggestions below.");
    if (fresh.length) chat.say("tool", "It sees your edits: " + fresh.join(". "));
    const result = await run({ action: "edit", designId, revision, note: idea.note, ops: idea.ops(selected) });
    chat.say("agent", idea.reply + (result.keptHandEdits ? ` You had just changed ${result.keptHandEdits.join(" and ")}, so I left that as you set it.` : ""));
  },
});
chat.say("you", "Open the money transfer screen in Studio.");
void chat.open({}).then((result) => { designId = (result as { structuredContent: { designId: string } }).structuredContent.designId; });
(window as unknown as { chat: unknown }).chat = chat;
