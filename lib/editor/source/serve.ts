// The editor on this computer, over one component of one app. Keep works out a change and builds a copy to check it.
// The person's files change only after an approval, and then only by exactly the change that was approved.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join, relative } from "node:path";
import { writeAll } from "@/packages/instrument/src/keep";
import { parseDoc, type EditorDoc } from "../document";
import { openComponent, type Opened, type Opening } from "./open";
import { changedFiles, openChanged } from "./rebuild";
import { changeFor, pathIn, type Change, type Files, type Kept, type Lost } from "./write";

export type Serving = { url: string; close(): Promise<void> };
const MOST = 8_000_000;

export async function serveEditor(opening: Opening, page: (key: string) => string, { port = 0 } = {}): Promise<Serving> {
  const folder = realpathSync(opening.folder);
  const root = opening.root ?? "";
  const key = randomBytes(18).toString("base64url");
  const kept = new Map<string, { change: Change; files: Files }>();
  const approved = new Map<string, string>();
  let open: Opened;

  /** The files the component came from, as they are now. */
  const filesNow = (): Files => Object.fromEntries(Object.keys(open.doc.source.files).filter((f) => existsSync(join(folder, f))).map((f) => [pathIn(root, f), readFileSync(join(folder, f))]));

  const actions: Record<string, (body: Record<string, unknown>) => Promise<unknown>> = {
    async open() {
      open = await openComponent({ ...opening, folder });
      return { doc: open.doc, html: open.html };
    },
    async keep({ doc: raw, lost }): Promise<Kept> {
      const theirs = parseDoc(raw);
      if (!theirs || !open) return { ok: false, why: "Open the component again." };
      // The page says what was edited. Where that goes comes from the code this server read.
      const doc: EditorDoc = { ...theirs, source: open.doc.source, parts: open.doc.parts };
      const files = filesNow();
      const change = changeFor(doc, files, Array.isArray(lost) ? lost.filter((l): l is Lost => typeof l?.part === "string" && typeof l.property === "string") : []);
      if (!change.ok || !change.edits.length) return change;
      const { html } = await openChanged({ ...opening, folder }, files, change);
      kept.set(change.id, { change, files });
      return { ...change, html };
    },
    async approve({ id, reason }) {
      if (typeof id !== "string" || !kept.has(id)) return { ok: false, why: "Keep this version again first." };
      approved.set(id, typeof reason === "string" ? reason.slice(0, 2000) : "");
      return { ok: true };
    },
    async write({ id }) {
      const it = typeof id === "string" && approved.has(id) ? kept.get(id) : undefined;
      if (!it) return { ok: false, why: "Approve this change first." };
      const after = changedFiles(it.files, it.change, root);
      const why = writeAll(folder, [...after].map(([path, text]) => {
        const file = relative(root || ".", path);
        return { file, path: join(folder, file), before: Buffer.from(it.files[path]).toString("utf8"), after: text };
      }));
      if (why) return { ok: false, why };
      approved.delete(id as string);
      return { ok: true, note: `Written to ${[...after.keys()].join(", ")}` };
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
      return void response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(page(key));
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
