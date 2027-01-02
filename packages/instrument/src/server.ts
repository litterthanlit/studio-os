import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { VitePlugin } from "./vite";

export type Server = { url: string; close(): Promise<void> };
type ViteServer = { listen(): Promise<unknown>; close(): Promise<void>; resolvedUrls: { local: string[] } | null; middlewares: { stack: { route: string; handle: unknown }[]; use(handle: unknown): void } };
type Vite = { createServer(config: object): Promise<ViteServer>; build(config: object): Promise<unknown> };

/** The app's own Vite, so its config and version are the ones it was made with. */
export async function viteOf(folder: string): Promise<Vite> {
  const manifest = resolve(folder, "package.json");
  if (!existsSync(manifest)) throw new Error(`There is no app in ${folder}.`);
  let home: string;
  try {
    home = dirname(createRequire(manifest).resolve("vite/package.json"));
  } catch {
    throw new Error("This works with apps built with Vite, and Vite is not installed here. Run npm install first.");
  }
  // Asking for "vite" from here would find its CommonJS entry, and before version 6 that one has no names to import.
  return (await import(pathToFileURL(resolve(home, "dist/node/index.js")).href)) as Vite;
}

export async function serve(folder: string, plugins: (VitePlugin | { name: string; configureServer(server: ViteServer): void })[], { port = 0, cache = "plain" } = {}): Promise<Server> {
  const vite = await viteOf(folder);
  const server = await vite.createServer({
    root: resolve(folder), plugins, logLevel: "error", clearScreen: false, cacheDir: resolve(folder, "node_modules/.cache/studio-os", cache),
    // Vite lets any page on this computer read the app by default, and the app's page holds the key.
    server: { host: "127.0.0.1", port: port || undefined, strictPort: false, open: false, cors: false },
  });
  await server.listen();
  return { url: server.resolvedUrls!.local[0], close: () => server.close() };
}
