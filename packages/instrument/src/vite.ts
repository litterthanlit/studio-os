import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lift, ownFile, planFor, readApp, setupFor, type App } from "./app";
import type { Pages } from "./keep";
import type { Sheet } from "./types";

type Tag = { tag: string; attrs?: Record<string, string>; children: string; injectTo: "head-prepend" };
/** The parts of Vite's plugin interface this uses. The app brings its own Vite, whichever version that is. */
export type VitePlugin = {
  name: string;
  enforce: "pre";
  transform(code: string, id: string, options?: { ssr?: boolean }): { code: string; map: null } | undefined;
  transformIndexHtml(): Tag[];
  handleHotUpdate(change: { file: string; read(): string | Promise<string> }): Promise<[] | undefined>;
};

/** Makes the app playable on its way to the browser. The app's folder and its Vite config stay as they are. */
export function studio({ app, sheet, key, page, before = "", workshop = false, pages = new Map() }: { app: App; sheet?: Sheet; key: string; page: string; before?: string; workshop?: boolean; pages?: Pages }): VitePlugin {
  return {
    name: "studio-instrument",
    enforce: "pre",
    transform(code, id, options) {
      const [path, query] = id.split("?");
      const file = options?.ssr ? undefined : ownFile(app.folder, path);
      if (!file || /\b(?:raw|url|worker)\b/.test(query ?? "")) return;
      if (app.skipped.some((s) => s.file === file)) return;
      pages.set(file, readFileSync(join(app.folder, file), "utf8"));
      const lifted = lift(code, file, planFor(app, sheet));
      return lifted.code !== code ? { code: lifted.code, map: null } : undefined;
    },
    transformIndexHtml: () => [{ tag: "script", children: `${before}${page};StudioPage.start(${JSON.stringify({ ...setupFor(app, key, sheet), workshop: workshop || !sheet }).replace(/</g, "\\u003c")});`, injectTo: "head-prepend" }],
    async handleHotUpdate({ file, read }) {
      const own = ownFile(app.folder, file);
      if (!own) return;
      // Suppress a reload for Keep, but refresh the values used by the next
      // deck and page load, including the CSS injected by transformIndexHtml.
      const current = pages.get(own) === (await read());
      Object.assign(app, readApp(app.folder, app.slot));
      if (current) return [];
    },
  };
}
