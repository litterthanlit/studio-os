import { build } from "esbuild";
import type { Page } from "playwright";
import { origin } from "../editor/owner-browser";

/** Reopen the real Workshop over the real screen dialog. Only the canvas
 * selection is supplied, so Back actually removes the editor document. */
export async function overlay(page: Page) {
  const target = new URL(page.url());
  target.searchParams.set("canvas", "orders");
  target.searchParams.set("item", "one");
  const { outputFiles } = await build({
    outdir: "build/test", stdin: { contents: `
      import { createRoot } from "react-dom/client";
      import { ScreenEditor, ScreenEditorHost } from "./app/canvas-v1/components/ScreenEditor";
      const target = new URL(${JSON.stringify(target.href)});
      createRoot(document.querySelector("main")).render(
        <ScreenEditorHost canvas="orders">
          <ScreenEditor projectId={target.searchParams.get("projectId")} />
          <a data-screen-editor href={target.href}>Edit</a>
        </ScreenEditorHost>);
    `, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, write: false, platform: "browser", jsx: "automatic", minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "selection", setup(builder) {
      builder.onResolve({ filter: /canvas\/canvas-context$/ }, ({ path }) => ({ path, namespace: "selection" }));
      builder.onLoad({ filter: /.*/, namespace: "selection" }, () => ({
        contents: `export const useCanvas = () => ({
          savedCanvasLoaded:true, state:{ items:[{id:"one"}], selection:{selectedItemIds:["one"]} }
        })`,
      }));
    } }],
  });
  const canvas = origin + "/canvas?project=orders";
  await page.route(canvas, route => route.fulfill({
    contentType: "text/html", body: "<main></main><style>dialog,iframe{border:0;padding:0;width:100%;height:100%}</style>",
  }));
  await page.goto(canvas);
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith(".js"))!.text });
  await page.getByRole("link", { name: "Edit" }).click();
  return page.frameLocator('iframe[title="Screen editor"]');
}
