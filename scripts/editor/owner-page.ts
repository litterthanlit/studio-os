import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSync } from "esbuild";

export function ownerPage() {
  const bundle = buildSync({
    stdin: { contents: `
      import {createRoot} from "react-dom/client";
      import {Workshop} from "./app/cloud/editor/Workshop";
      createRoot(document.getElementById("root")).render(<Workshop query={location.search.slice(1)} post={window.post}/>);
    `, resolveDir: process.cwd(), loader: "tsx" },
    platform: "browser", jsx: "automatic", format: "iife", write: false, bundle: true,
    minify: true, define: { "process.env.NODE_ENV": '"production"' },
    alias: { "@": process.cwd(), "node:crypto": resolve("prototypes/matter-editor/sha256.mjs") },
    outdir: "build/test",
  });
  const asset = (extension: string) => bundle.outputFiles.find(f => f.path.endsWith(extension))!.text;
  const css = ["studio", "rail", "code"].map(file =>
    readFileSync("prototypes/matter-editor/" + file + ".css", "utf8").replace(/@font-face\s*{[^}]*}/, "")).join("\n");
  return { js: asset(".js"), html: `<!doctype html><meta charset="utf-8"><style>${asset(".css")}
    @scope ([data-component-editor]) { ${css} }</style><div id="root"></div>` };
}
