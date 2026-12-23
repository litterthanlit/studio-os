/** Browser proof of the real canvas bridge and editor. Simulate project lookup,
 * authorization and the saved thread. A reopen or redraw must cost zero builds. */
import assert from "node:assert/strict";
import { build } from "esbuild";
import { launchBrowser } from "./runner/browser";
import { screenRoute, screenStrip } from "../../lib/cloud/canvas";
import type { ReferenceItem } from "../../lib/canvas/unified-canvas-state";
import type { CloudResponse, CloudRequest } from "../../lib/cloud/types";

const item: ReferenceItem = {
  id: "current",
  kind: "reference",
  referenceKind: "current-screen",
  imageUrl: "",
  title: "Renamed",
  sourceUrl: "https://site.invalid/work/shop?private=ignored",
  width: 1440,
  height: 900,
  x: 100,
  y: 100,
  zIndex: 1,
  locked: false,
};
const original = "data:image/jpeg;base64,/9j/2Q==";
const saved: CloudResponse = {
  sessionUrl: "https://studio.invalid/cloud?projectId=project&sessionId=session",
  session: {
    sessionId: "session",
    taskId: "one",
    projectId: "project",
    baseSha: "a".repeat(40),
    revision: 10,
    repoKey: "sample/brand",
    rootPath: "",
    installationId: 17,
    intent: "Open up the layout",
    preference: "manual",
    dismissed: false,
    route: "/work/shop",
    theme: "light",
    reducedMotion: false,
    status: "ready",
    scope: "screen",
    options: [],
    paths: ["page.tsx"],
    availablePaths: ["page.tsx"],
    notes: [],
    selection: { selector: ":screen", label: "Screen", x: 0, y: 0, width: 1280, height: 800 },
    activeId: null,
    consented: true,
    canUndo: false,
    canRedo: false,
    publicationEnabled: false,
  },
  previews: [{ optionId: null, image: original }],
  frame: { image: "data:image/png;base64,iVBORw0KGgo=", targets: [], width: 1280, height: 800 },
};
async function proof() {
  assert.equal(screenRoute(item), "/work/shop");
  assert.equal(screenRoute({ ...item, sourceUrl: "https://site.invalid//elsewhere" }), undefined);
  assert.equal(screenRoute({ ...item, referenceKind: "inspiration" }), undefined);
  assert(screenStrip(saved, [item])!.y > item.y + item.height);
  const stubs: Record<string, string> = {
    "next/dynamic":
      'import {lazy} from "react"; export default fn=>lazy(()=>fn().then(component=>({default:component})));',
    "convex/react": "export const useConvexAuth=()=>({isLoading:false});",
    "@convex-dev/auth/react": 'export const useAuthToken=()=>"test-only";',
    "@/hooks/use-studio-projects":
      'export const useStudioProjects=()=>({signedIn:true,projects:[{id:"brand",convexProjectId:"project",source:"convex",cloudEligible:!location.search.includes("disabled")}]});',
    "@/lib/canvas/canvas-context":
      "export const useCanvas=()=>({savedCanvasLoaded:true,dispatch:event=>window.lastAction=event,state:{items:[" +
      JSON.stringify(item) +
      '],selection:{activeItemId:"current"}}});',
  };
  const b = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
    import {createRoot} from "react-dom/client";
    import {LiveScreens,LiveScreenRow,ScreenMenu,RedesignScreen} from "./app/canvas-v1/components/LiveScreens";
    createRoot(document.getElementById("root")).render(<LiveScreens projectId="brand"><div id="canvas">Saved canvas
    <ScreenMenu/><RedesignScreen route="/work/shop"/><LiveScreenRow/></div></LiveScreens>);`,
    },
    define: { "process.env.NODE_ENV": '"production"' },
    external: ["/studio-os-mark.svg"],
    bundle: true,
    jsx: "automatic",
    write: false,
    outfile: "canvas.js",
    plugins: [
      {
        name: "test-signed-in-provider",
        setup(b) {
          b.onResolve({ filter: /.*/ }, ({ path }) =>
            Object.hasOwn(stubs, path) ? { path, namespace: "test" } : undefined,
          );
          b.onLoad({ filter: /.*/, namespace: "test" }, ({ path }) => ({
            contents: stubs[path],
            resolveDir: process.cwd(),
          }));
        },
      },
    ],
  });
  const js = b.outputFiles
    .find((file) => file.path.endsWith(".js"))!
    .text.replace(/<\/script/gi, "<\\/script");
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const calls: CloudRequest[] = [];
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", async (r) => {
      const url = new URL(r.request().url());
      if (url.pathname === "/canvas")
        return r.fulfill({
          contentType: "text/html",
          body: '<div id="root"></div><script>' + js + "</script>",
        });
      if (url.pathname !== "/api/cloud") return r.abort();
      assert.equal(r.request().headers().authorization, "Bearer test-only");
      const body = r.request().postDataJSON() as CloudRequest;
      assert.equal(body.projectId, "project");
      calls.push(body);
      return r.fulfill({
        json:
          body.action === "discover"
            ? { recent: [{ sessionId: "session", intent: saved.session.intent }] }
            : saved,
      });
    });
    const origin = "https://studio.invalid/canvas?project=brand";
    await page.goto(origin + "&disabled");
    await page.locator("#canvas").waitFor();
    assert.equal(await page.getByTestId("canvas-live").count(), 0);
    assert.equal(calls.length, 0);
    await page.goto(origin);
    await page.getByTestId("canvas-screen-row").waitFor();
    await page.getByTestId("redesign-selected-screen").click();
    await page.getByTestId("cloud-exit").waitFor();
    const first = calls.find((b) => b.action === "open");
    assert.equal(first?.route, "/work/shop");
    await page.waitForURL(/live=session/);
    await page.reload();
    await page.getByTestId("cloud-exit").click();
    await page.getByTestId("canvas-screen-row").waitFor();
    await page.waitForURL(/screenSession=session/);
    await page.reload();
    await page.waitForFunction("window.lastAction?.type === 'SET_VIEWPORT'");
    await page.getByRole("button", { name: "Open live design · Original" }).click();
    await page.getByTestId("cloud-exit").waitFor();
    assert.equal(calls.filter((b) => b.action === "open").length, 1);
    assert.equal(calls.filter((b) => b.action === "resume").length, 2);
    assert(!calls.some((b) => !["status", "open", "resume", "discover"].includes(b.action)));
    assert.deepEqual(errors, []);
    console.log(
      "PASS canvas capture route → live screen → refresh → canvas ideas → same session. No implicit renders.",
    );
  } finally {
    await browser.close();
  }
}
proof().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
