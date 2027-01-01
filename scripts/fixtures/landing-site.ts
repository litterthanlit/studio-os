import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import tailwind from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";

/** The real landing page with its real styles, without a Next server or a Convex deployment. */
export async function landingSite() {
  const root = process.cwd();
  const bundle = await build({
    stdin: {
      contents: `import { createRoot } from "react-dom/client"; import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime"; import { ThemeProvider } from "@/components/theme-provider"; import { CursorSite } from "@/components/marketing-cursor/cursor-site"; createRoot(document.querySelector("#root")).render(<PathnameContext.Provider value={location.pathname}><ThemeProvider><CursorSite /></ThemeProvider></PathnameContext.Provider>);`,
      resolveDir: root, loader: "tsx",
    },
    bundle: true, write: false, outfile: "site.js", format: "iife", platform: "browser", jsx: "automatic", tsconfig: "tsconfig.json",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" }, logLevel: "error",
  });
  const built = (end: string) => bundle.outputFiles.find((file) => file.path.endsWith(end))!.text;
  const from = path.join(root, "app/globals.css");
  const styles = await postcss([tailwind({ base: root })]).process(readFileSync(from, "utf8"), { from });
  const font = readFileSync(path.join(root, "node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2"));
  const serif = readFileSync(path.join(root, "app/fonts/StudioSerif.woff2"));
  const files: Record<string, [string, string | Buffer]> = {
    "/": ["text/html", '<!doctype html><html lang="en" data-theme="light"><title>Studio OS</title><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/site.css"><body><div id="root"></div><script src="/site.js"></script>'],
    "/site.css": ["text/css", `@font-face{font-family:Geist;src:url(/geist.woff2);font-weight:100 900}\n@font-face{font-family:"Studio Serif";src:url(/studio-serif.woff2);font-weight:400 700}\n:root{--font-studio-serif:"Studio Serif"}\n${styles.css}\n${built(".css")}\nbody{font-family:Geist,sans-serif}`],
    "/site.js": ["text/javascript", built(".js")],
    "/geist.woff2": ["font/woff2", font],
    "/studio-serif.woff2": ["font/woff2", serif],
  };
  const server = createServer((req, res) => {
    const known = files[req.url!];
    if (known) return res.setHeader("Content-Type", known[0]).end(known[1]);
    const picture = /^\/(landing\/[\w-]+\.(?:webp|bin)|studio-os-mark\.svg)$/.test(req.url!) && path.join(root, "public", req.url!);
    if (picture && existsSync(picture)) return res.setHeader("Content-Type", picture.endsWith("svg") ? "image/svg+xml" : picture.endsWith("bin") ? "application/octet-stream" : "image/webp").end(readFileSync(picture));
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => { server.close(); server.closeAllConnections(); } };
}
