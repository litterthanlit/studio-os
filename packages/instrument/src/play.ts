import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { planFor, readApp, type App } from "./app";
import { deckScript, pageScript } from "./bundle";
import type { Deck } from "./deck/main";
import { deckPage } from "./deck/page";
import { keep, type Pages, type Version } from "./keep";
import { serve } from "./server";
import { readMaps, readSheet, SHEET } from "./sheet";
import type { Sheet } from "./types";
import { studio } from "./vite";

export type Playing = { url: string; app: App; sheet: Sheet; close(): Promise<void> };

/** Runs the app from its own folder with its controls under it. */
export async function play(folder: string, { port, sheet: given }: { port?: number; sheet?: Sheet } = {}): Promise<Playing> {
  const app = readApp(folder);
  const sheet = given ?? readSheet(app);
  if (!sheet) throw new Error(`This app has no controls yet. They go in ${SHEET}.`);
  const key = randomBytes(18).toString("base64url");
  const [page, deck] = await Promise.all([pageScript(), deckScript()]);
  const pages: Pages = new Map();
  const cells = () => [...planFor(app, sheet).cells!].flatMap((id) => app.cells.get(id) ?? []);

  const reply = async (request: IncomingMessage, response: ServerResponse, path: string, query: string) => {
    const answer = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    const { host = "", origin } = request.headers;
    // Another site can point its own name at this computer, and any page can post here. Neither has the key.
    if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host)) return answer(403, { ok: false, why: "Not here." });
    if (path === "/__studio/" && request.method === "GET") {
      if (new URLSearchParams(query).get("key") !== key) return answer(403, { ok: false, why: "Open the address Studio printed." });
      const data: Deck = { key, app: "/", sheet, cells: cells(), maps: readMaps(app), keep: "/__studio/keep" };
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" });
      return response.end(deckPage(data, deck));
    }
    if (path === "/__studio/keep" && request.method === "POST") {
      if (request.headers["x-studio-key"] !== key || (origin && origin !== `http://${host}`)) return answer(403, { ok: false, why: "Reload the page." });
      const version = await body(request);
      if (!version || Object.keys(version.values).some((id) => !Object.hasOwn(sheet.bindings, id))) return answer(400, { ok: false, why: "That isn’t a version Studio can keep." });
      return answer(200, keep(app.folder, version, pages));
    }
    return answer(404, { ok: false, why: "Nothing here." });
  };
  const own = {
    name: "studio-instrument-deck",
    configureServer(server: { middlewares: { use(run: unknown): void } }) {
      server.middlewares.use((request: IncomingMessage, response: ServerResponse, next: () => void) => {
        const [path, query = ""] = (request.url ?? "/").split("?");
        if (!path.startsWith("/__studio")) return next();
        // Whatever arrives here, the app keeps running.
        reply(request, response, path, query).catch((error: Error) => (response.headersSent ? response.destroy() : response.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, why: `Studio couldn’t do that (${error.message}).` }))));
      });
    },
  };
  const server = await serve(app.folder, [studio({ app, sheet, key, page, pages }), own], { port, cache: "play" });
  return { url: `${new URL("/__studio/", server.url)}?key=${key}`, app, sheet, close: () => server.close() };
}

async function body(request: IncomingMessage): Promise<Version | undefined> {
  let text = "";
  request.setEncoding("utf8");
  for await (const chunk of request) if ((text += chunk).length > 200_000) return;
  try {
    const { values, from } = JSON.parse(text) as { values?: unknown; from?: unknown };
    if (plain(values) && plain(from)) return { values, from };
  } catch {
    // Falls through to the same answer as any other body that is not a version.
  }
}

const plain = (it: unknown): it is Record<string, number | string> => typeof it === "object" && it !== null && Object.values(it).every((v) => typeof v === "number" || typeof v === "string");
