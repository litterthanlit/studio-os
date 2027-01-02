import assert from "node:assert/strict";
import { build } from "esbuild";
import type { Page } from "playwright";
import type { ReferenceItem } from "../../lib/canvas/unified-canvas-state";
import { origin } from "./owner-browser";

/** Mount the production canvas Edit action with the imported picture already
 * selected. Only the surrounding project, sign-in and canvas hooks are fixtures.
 * The app smoke suite also selects the card in the full signed-in canvas. */
export async function editScreen(page: Page, projectId: string, item: ReferenceItem, slug: string) {
  const fixtures: Record<string, string> = {
    "@convex-dev/auth/react": 'export const useAuthToken = () => "fixture-token"',
    "@/hooks/use-studio-projects": `export const useStudioProjects = () => ({
      signedIn: true, projects: [{ id: window.slug, source: "convex", cloudEligible: true, convexProjectId: window.projectId }]
    })`,
    "@/lib/repo/use-repo-snapshot": "export const useRepoSnapshot = () => ({})",
    "@/lib/canvas/canvas-context": `export const useCanvas = () => ({
      state: { items: [window.item], selection: { activeItemId: window.item.id } }, savedCanvasLoaded: true
    })`,
    "next/dynamic": "export default () => () => null",
    "@/app/cloud/Account": "export const Account = () => null",
    "./SavedScreen": "export default () => null",
    "@/components/new-project/ProjectWave": "export const ProjectWave = () => null, appIdentity = repo => repo?.fullName",
  };
  const { outputFiles } = await build({
    outdir: "build/test", stdin: { contents: `
      import { createRoot } from "react-dom/client";
      import { EditScreen, LiveScreens } from "./app/canvas-v1/components/LiveScreens";
      createRoot(document.querySelector("main")).render(<LiveScreens projectId={window.slug} editorEnabled>
        <img width="400" src={window.item.imageUrl} /><EditScreen item={window.item}/>
      </LiveScreens>);
    `, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, write: false, platform: "browser", jsx: "automatic", minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "canvas-fixtures", setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => {
        if (Object.hasOwn(fixtures, path)) return { path, namespace: "fixture" };
      });
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: fixtures[path] }));
    } }],
  });
  const canvas = origin + "/canvas?" + new URLSearchParams({ project: slug });
  await page.route(canvas, request => request.fulfill({ contentType: "text/html", body: "<main></main>" }));
  await page.route(origin + "/api/cloud", request => request.fulfill({ json: { recent: [] } }));
  await page.goto(canvas);
  await page.evaluate(data => { Object.assign(window, data); }, { projectId, item, slug });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith(".js"))!.text });
  await page.getByTestId("edit-selected-screen").click();
  await page.waitForURL(/\/cloud\/editor\?/);
  const params = new URL(page.url()).searchParams;
  assert.equal(params.get("item"), item.id);
  assert.equal(params.get("route"), item.captureSourceRoute);
  assert.equal(params.get("canvas"), slug);
}
