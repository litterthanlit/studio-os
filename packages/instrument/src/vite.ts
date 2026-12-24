import { join } from "node:path";
import { lift, ownFile, planFor, setupFor, type App } from "./app";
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
export function studio({ app, sheet, key, page, before = "", workshop = false, ours }: { app: App; sheet?: Sheet; key: string; page: string; before?: string; workshop?: boolean; ours?: (file: string, code: string) => boolean }): VitePlugin {
  const plan = planFor(app, sheet);
  return {
    name: "studio-instrument",
    enforce: "pre",
    transform(code, id, options) {
      const [path, query] = id.split("?");
      const file = options?.ssr ? undefined : ownFile(app.folder, path);
      if (!file || /\b(?:raw|url|worker)\b/.test(query ?? "")) return;
      if (app.skipped.some((s) => s.file === file)) return;
      const lifted = lift(code, file, plan);
      return lifted.code !== code ? { code: lifted.code, map: null } : undefined;
    },
    transformIndexHtml: () => [{ tag: "script", children: `${before}${page};StudioPage.start(${JSON.stringify({ ...setupFor(app, key, sheet), workshop: workshop || !sheet }).replace(/</g, "\\u003c")});`, injectTo: "head-prepend" }],
    // The page already shows what Keep wrote, so it does not reload.
    async handleHotUpdate({ file, read }) {
      const own = ownFile(app.folder, file);
      if (own && ours?.(join(app.folder, own), await read())) return [];
    },
  };
}
