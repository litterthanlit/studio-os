import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { buildSync } from "esbuild";
import { railCss } from "../../prototypes/matter-editor/page.mjs";

export async function ownerPage(split = false, http = false) {
  const bundle = buildSync({
    stdin: { contents: `
      import {createRoot} from "react-dom/client";
      import {Workshop} from "./app/cloud/editor/Workshop";
      import EditorError from "./app/cloud/editor/error";
      ${http ? 'import {ownerRequest} from "./app/cloud/editor/request"; const post = (body, signal) => ownerRequest(body, "fixture-token", signal);' : 'const post = body => window.post(body);'}
      createRoot(document.getElementById("root")).render(location.hash === "#editor-error"
        ? <EditorError retry={() => document.body.dataset.retry = "refetch"} reset={() => document.body.dataset.retry = "reset"} />
        : <Workshop ownerId="fixture-owner" query={location.search.slice(1)} post={post}/>);
    `, resolveDir: process.cwd(), loader: "tsx" },
    platform: "browser", jsx: "automatic", format: split ? "esm" : "iife", splitting: split, write: false, bundle: true,
    // Shortened class names would clash with the editor's own, such as .b.
    minifySyntax: true, minifyWhitespace: true, define: { "process.env.NODE_ENV": '"production"' },
    alias: { "@": process.cwd(), "node:crypto": resolve("prototypes/matter-editor/sha256.mjs") },
    outdir: "build/test",
  });
  const asset = (extension: string) => bundle.outputFiles.find(f => f.path.endsWith(extension))!.text;
  const scripts = new Map(bundle.outputFiles.filter(f => f.path.endsWith(".js")).map(f => ["/" + basename(f.path), f.text]));
  const css = ["studio", "rail", "code", "look"].map(file =>
    readFileSync("prototypes/matter-editor/" + file + ".css", "utf8").replace(/@font-face\s*{[^}]*}/, "")).join("\n");
  return { js: asset(".js"), scripts, html: `<!doctype html><meta charset="utf-8"><style>${await railCss()}</style><style>${asset(".css")}
    @scope ([data-component-editor]) { ${css} }
    /* The few utilities that place the picture of a saved page. */
    .absolute{position:absolute}.left-0{left:0}.top-0{top:0}.inset-0{inset:0}.origin-top-left{transform-origin:top left}.border-0{border:0}
    [data-testid=saved-screen]{opacity:0}[data-testid=saved-screen][data-drawn]{opacity:1}</style><div id="root"></div>` };
}
