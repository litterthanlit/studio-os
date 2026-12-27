/** Writes the simulated chat as one file to open in a browser: npx tsx scripts/editor/demo.ts out.html */
import { writeFileSync } from "node:fs";
import * as esbuild from "esbuild";
import { STUDIO_EDITOR_APP_HTML } from "../../lib/mcp-apps/studio-editor-app-html";

const out = process.argv[2] ?? "studio-in-chat.html";
const js = esbuild.buildSync({
  entryPoints: ["scripts/editor/demo-page.ts"], bundle: true, minify: true, format: "iife", target: "safari16", write: false,
  define: { EDITOR_HTML: JSON.stringify(STUDIO_EDITOR_APP_HTML), "process.env.NODE_ENV": '"production"' },
}).outputFiles[0]!.text;
writeFileSync(out, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Studio in a simulated chat</title></head><body><script>${js.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "\\x3c!--")}</script></body></html>`);
console.log("Wrote " + out);
