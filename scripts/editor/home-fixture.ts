/** Home and the editor's own account checks in a real browser, without a server. */
import type { TestContext } from "node:test";
import { build } from "esbuild";
import { launchBrowser } from "./browser";

/** Real Home, Owner and draft storage. The signed-in account and mutation
 * use fixtures so a test click can never reach a project outside this page. */
async function bundle() {
  const mocks: Record<string, string> = {
    "next/link": "export default 'a'",
    "next/navigation": "export const useRouter = () => ({push: path => window.pushed.push(path)}), useSearchParams = () => new URLSearchParams(location.search)",
    "@/components/new-project-modal": "export const useNewProjectModal = () => ({})",
    "./ProjectPlay": "export const ProjectPlay = () => null",
    "@/convex/_generated/api": `export const api = { users: { current: 'user' }, canvasPresence: {}, editorDesigns: { lastWork: 'work' },
      projects: { getBySlug: 'get', listMine: 'list', deleteProject: 'delete' } }`,
    "@/lib/convex/is-configured": "export const isConvexConfigured = () => true",
    "convex/react": `
      export const useConvex = () => ({ url: location.origin });
      export const useConvexAuth = () => ({ isAuthenticated: !!window.account, isLoading: !!window.checking });
      export const useQueries = args => ({user: {_id: window.account}, canvas: args.canvas && window.canvasDoc, work: args.work && window.work});
      export const useQuery = (key, args) => args === "skip" ? undefined : key === "user" ? window.account && {_id: window.account}
        : key === "get" ? window.projects[0] ?? null : key === "list" ? window.projects : null;
      const noop = async () => {};
      const remove = async ({projectId}) => {
        window.attempts.push(projectId);
        if (window.delay) await new Promise(resolve => { window.finishDelete = resolve; });
        if (window.fail) throw new Error("CONVEX private diagnostic");
        window.removed.push(projectId);
        return { deleted: true };
      };
      export const useMutation = name => name === "delete" ? remove : noop;`,
    "@convex-dev/auth/react": "export const useAuthToken = () => window.account ? 'fixture' : null, useConvexAuth = () => ({})",
    "convex/browser": "export class ConvexHttpClient {}",
    "./Workshop": `
      import { useEffect } from "react";
      import { ownerDraft } from "./lib/editor/cloud/draft";
      export const Status = ({children}) => <main>{children}</main>;
      export function Workshop({ ownerId, query, onOpened }) {
        useEffect(() => {
          const projectId = new URLSearchParams(query).get("projectId");
          const controller = new AbortController();
          const draft = ownerDraft(ownerId, projectId, "home", () => {});
          const doc = { source: {commit: "a"}, variants: [{id:"a", edits:{}}], captures: [], active: "a" };
          draft.reserve(controller.signal).then(() => {
            if (controller.signal.aborted) return;
            onOpened();
            window.backup = text => draft.save(doc, {...doc, variants:[{id:"a", edits:{title:{style:{},text}}}]}, 1);
            window.backup("offline");
          });
          return () => { controller.abort(); window.backup?.("last save"); };
        }, [ownerId, query, onOpened]);
        return <p>Current design</p>;
      }`,
  };
  const result = await build({
    stdin: { contents: `
      import {createRoot} from "react-dom/client";
      import {HomeClient} from "./app/(dashboard)/home/home-client";
      import {Owner} from "./app/cloud/editor/Owner";
      import {CanvasProvider, useCanvas} from "./lib/canvas/canvas-context";
      import {createEmptyCanvas, createCodeItem} from "./lib/canvas/unified-canvas-state";
      window.canvasDoc = {state: {...createEmptyCanvas(), items: [createCodeItem({id:"item", x:0, y:0})]},
        revision: 1, updatedAt: 1, lastSavedAt: 1};
      function Canvas() {
        const { savedCanvasLoaded, dispatch } = useCanvas();
        if (!savedCanvasLoaded) return null;
        return guest ? <button onClick={() => dispatch({
          type: "ADD_ITEM", item: createCodeItem({ id: "private-change", x: 0, y: 0 }),
        })}>Edit sample</button> : <p>{window.projects.length ? "Canvas loaded" : "Lookup empty"}</p>;
      }
      const guest = location.search === "?guest";
      window.account = guest ? null : "owner";
      window.pushed = [];
      window.attempts = [];
      window.removed = [];
      window.projects = location.search === "?missing" ? [] : [{_id:"cloud", slug:"studio", ownerId:"owner", name:"Tea", preview:{rects:[]}}];
      const root = createRoot(document.querySelector("#app"));
      window.unmount = () => root.unmount();
      window.leaveHome = () => root.render(null);
      window.show = patch => {
        Object.assign(window, patch);
        root.render(location.pathname === "/home" ? <HomeClient {...window.home} /> : location.pathname === "/canvas"
          ? <CanvasProvider projectId={guest ? "starter-canvas" : "studio"}><Canvas /></CanvasProvider> : <Owner query={location.search.slice(1)} />);
      };
      window.show({});
    `, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, write: false, outdir: "build/test", platform: "browser", jsx: "automatic", minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "test-projects", setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => {
        if (Object.hasOwn(mocks, path)) return { path, namespace: "fixture" };
      });
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) =>
        ({ contents: mocks[path], loader: "tsx", resolveDir: process.cwd() }));
    } }],
  });
  return result.outputFiles.find(file => !file.path.endsWith(".css"))!.text;
}

export const origin = "https://studio.invalid";
export async function homeFixture(suite: TestContext) {
  const script = await bundle();
  const browser = await launchBrowser();
  suite.after(() => browser.close());
  async function open() {
    const home = await (await browser.newContext()).newPage();
    home.context().setDefaultTimeout(10_000);
    await home.context().route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: script });
      return route.fulfill({ contentType: "text/html", body: '<div id="app"></div><script src="/fixture.js"></script>' });
    });
    await home.goto(origin + "/home");
    const ask = () => home.getByRole("button", { name: "Delete Tea" }).click();
    const dialog = home.getByRole("dialog");
    const confirm = () => dialog.getByRole("button", { name: "Delete Project" }).click();
    return { home, dialog, ask, confirm };
  }
  return open;
}
