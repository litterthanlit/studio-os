import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { planFor, readApp, type App } from "./app";
import { deckScript, pageScript } from "./bundle";
import type { Deck } from "./deck/main";
import { deckPage } from "./deck/page";
import { keep } from "./keep";
import { serve } from "./server";
import { readSheet, SHEET } from "./sheet";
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
  const wrote = new Map<string, string>();
  const cells = () => [...planFor(app, sheet).cells!].map((id) => app.cells.get(id)!);

  const own = {
    name: "studio-instrument-deck",
    configureServer(server: { middlewares: { use(run: unknown): void } }) {
      server.middlewares.use(async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
        const url = new URL(request.url ?? "/", "http://localhost");
        if (!url.pathname.startsWith("/__studio")) return next();
        response.setHeader("cache-control", "no-store");
        response.setHeader("referrer-policy", "no-referrer");
        const answer = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
        // Another site can point its own name at this computer, and any page can post here. Neither has the key.
        if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(request.headers.host ?? "")) return answer(403, { ok: false, why: "Not here." });
        if (url.pathname === "/__studio/" && request.method === "GET") {
          if (url.searchParams.get("key") !== key) return answer(403, { ok: false, why: "Open the address Studio printed." });
          const data: Deck = { key, app: "/", sheet, cells: cells(), keep: "/__studio/keep" };
          response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" });
          return response.end(deckPage(data, deck));
        }
        if (url.pathname === "/__studio/keep" && request.method === "POST") {
          if (request.headers["x-studio-key"] !== key || (request.headers.origin && new URL(request.headers.origin).host !== request.headers.host)) return answer(403, { ok: false, why: "Reload the page." });
          const values = await body(request);
          if (!values || Object.keys(values).some((id) => !sheet.bindings[id])) return answer(400, { ok: false, why: "That isn’t a version Studio can keep." });
          return answer(200, keep(app, values, (path, content) => void wrote.set(path, content)));
        }
        return answer(404, { ok: false, why: "Nothing here." });
      });
    },
  };
  const server = await serve(app.folder, [studio({ app, sheet, key, page, ours: (path, content) => wrote.get(path) === content }), own], { port, cache: "play" });
  return { url: `${new URL("/__studio/", server.url)}?key=${key}`, app, sheet, close: () => server.close() };
}

async function body(request: IncomingMessage): Promise<Record<string, number | string> | undefined> {
  let text = "";
  for await (const chunk of request) if ((text += chunk).length > 200_000) return;
  try {
    const { values } = JSON.parse(text) as { values?: unknown };
    if (values && typeof values === "object" && Object.values(values).every((v) => typeof v === "number" || typeof v === "string")) return values as Record<string, number | string>;
  } catch {
    // Falls through to the same answer as any other body that is not a version.
  }
}
