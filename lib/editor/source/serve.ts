// The editor on this computer, over one component of one app. Keep works out a change and builds a copy to check it.
// The person's files change only after an approval, and then only by exactly the change that was approved.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { parseDoc, same, type EditorDoc } from "../document";
import type { Entry } from "../reach";
import type { Built } from "../workshop";
import { folderWorkshop } from "./folder";
import type { Opening } from "./open";
import type { Kept, Lost } from "./write";

export type Serving = { url: string; close(): Promise<void> };
const MOST = 8_000_000;

export async function serveEditor(opening: Opening, page: () => string, { port = 0 } = {}): Promise<Serving> {
  const key = randomBytes(18).toString("base64url");
  const workshop = folderWorkshop({ ...opening, commit: () => opening.commit ?? null });
  // This server holds one component. The browser owns its draft.
  const review = { designId: key, revision: 0 };
  let open: Built | undefined;
  // This server and folderWorkshop have the same lifetime. Never save a
  // receipt in browser storage or restore one on a different server.
  let written: { receipt: string; what: string } | undefined;
  let restored: { receipt: string; note: string } | undefined;
  const resultFor = (receipt: unknown) =>
    restored && restored.receipt === receipt ? { ok: true, note: restored.note } : null;
  // Match folderWorkshop's retained approvals by their unique review id.
  // A lost Write response must still retire precisely the edits that landed.
  const reviews = new Map<string, EditorDoc>();
  let applied: { reviewed: EditorDoc; unresolved: Lost[] } | undefined;

  const actions: Record<string, (body: Record<string, unknown>) => Promise<unknown>> = {
    async open() {
      open = await workshop.open(opening);
      return { ...open, written, applied };
    },
    async keep({ doc: raw, lost }): Promise<Kept> {
      const theirs = parseDoc(raw);
      if (!theirs || !open) return { ok: false, why: "Open the component again." };
      // The page says what was edited. Where that goes comes from the code this server read.
      const { source, parts } = open.doc;
      // Another tab can reopen this component and reuse IDs for different elements.
      if (!same(theirs.source, source) || !same(theirs.parts, parts))
        return { ok: false, why: "The code changed in another tab. Your edits are still here. Reopen the component to review them." };
      const reviewed = { ...theirs, source, parts };
      const result = await workshop.keep(reviewed, Array.isArray(lost) ? lost.filter((l): l is Lost => typeof l?.part === "string" && typeof l.property === "string") : [], review);
      if (result.ok && result.edits.length) {
        reviews.set(result.id, reviewed);
        for (const old of [...reviews.keys()].slice(0, -20)) reviews.delete(old);
      }
      return result;
    },
    approve: ({ id, reason }) => workshop.approve(String(id), String(reason ?? "").slice(0, 2000), review),
    async write({ id }) {
      const result = await workshop.write(String(id), review);
      if (result.ok) {
        restored = undefined;
        written = { receipt: result.receipt, what: result.note };
        const reviewed = reviews.get(String(id));
        applied = reviewed && { reviewed, unresolved: result.unresolved };
      }
      return result;
    },
    reach: async ({ parts }) => (open ? workshop.reach!(Array.isArray(parts) ? parts.filter((p): p is string => typeof p === "string") : [], open.doc.source.entry) : { of: [], parts: [], places: [], clear: [] }),
    draw: ({ places, change }) => workshop.draw!(entriesIn(places), typeof change === "string" ? change : undefined),
    async undo({ receipt }) {
      const alreadyRestored = resultFor(receipt);
      if (alreadyRestored) return alreadyRestored;
      const result = await workshop.undo!(key, String(receipt));
      if (result.ok && written && written.receipt === receipt) {
        restored = { receipt: written.receipt, note: result.note };
        written = undefined;
        applied = undefined;
      }
      return result;
    },
    // A reply may be lost after the files were restored. Only the matching
    // receipt can confirm this Undo, and only until the next successful Write.
    async undoResult({ receipt }) {
      if (written && written.receipt === receipt) return null;
      return resultFor(receipt) ?? { ok: false, why: "A newer change took its place. Open the code again to check your files." };
    },
  };

  const server = createServer((request, response) => {
    const answer = (status: number, body: unknown) => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    const { host = "", origin } = request.headers;
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    // Another site can point its own name at this computer, and any page can post here. Neither has the key.
    if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host)) return answer(403, { ok: false, why: "Not here." });
    if (request.method === "GET" && url.pathname === "/") {
      if (url.searchParams.get("key") !== key) return answer(403, { ok: false, why: "Open the address Studio printed." });
      return void response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(page());
    }
    const name = url.pathname.slice(1);
    if (request.method !== "POST" || !Object.hasOwn(actions, name)) return answer(404, { ok: false, why: "Nothing here." });
    if (request.headers["x-studio-key"] !== key || (origin && origin !== `http://${host}`)) return answer(403, { ok: false, why: "Reload the page." });
    bodyOf(request).then((body) => actions[name](body)).then((it) => answer(200, it), (error: Error) => answer(500, { ok: false, why: error.message }));
  });
  await new Promise<void>((done, fail) => server.once("error", fail).listen(port, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/?key=${key}`,
    close: () => new Promise((done) => (server.close(() => done()), server.closeAllConnections())),
  };
}

const entriesIn = (raw: unknown): Entry[] => (Array.isArray(raw) ? raw : []).filter((it) => typeof it?.file === "string" && typeof it.name === "string").map(({ file, name }) => ({ file, name }));

async function bodyOf(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MOST) throw new Error("That is too much to save at once.");
    chunks.push(chunk as Buffer);
  }
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
}
