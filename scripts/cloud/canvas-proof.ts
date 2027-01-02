/** Browser proof of the real canvas bridge and editor. Simulate project lookup,
 * authorization and the saved thread. A reopen or redraw must cost zero builds. */
import assert from "node:assert/strict";
import { build } from "esbuild";
import { component } from "../../lib/editor/component";
import { packedPage } from "../../lib/editor/cloud/store";
import { newDoc, NO_LOOK } from "../../lib/editor/document";
import { PROTOCOL } from "../../lib/editor/page/protocol";
import { launchBrowser } from "./runner/browser";
import { verifyPreloader } from "./preloader-proof";
import { liveRoute, screenRoute, screenStrip } from "../../lib/cloud/canvas";
import { buildCaptureReferences } from "../../lib/repo/setup-steps";
import { CloudError } from "../../lib/cloud/edits";
import { preparePlan } from "../../lib/cloud/runner/preview";
import { cloudRouteSchema } from "../../lib/cloud/schema";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import type { CloudRecord } from "../../lib/cloud/store";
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
/** Stands in for an app that draws every page itself. It says where it is, and then waits for the code of that page. */
const wholeApp = {
  doc: component.parse(newDoc({ entry: { file: "src/App.jsx", name: "default" }, files: {}, look: NO_LOOK, root: "", repo: "sample/brand", commit: "a".repeat(40), app: true, route: "/" },
    { title: { name: "Title", file: "src/App.jsx", tag: "h1", line: 1, parent: null } })),
  html: `<!doctype html><html><body></body><script>
    addEventListener("message", ({data, ports: [port]}) => {
      if (data?.studio !== "edit") return;
      const size = {type: "size", width: 1440, height: 900};
      port.onmessage = ({data}) => {
        if (data.type === "later") port.postMessage(size);
        if (data.type !== "show") return;
        document.body.textContent = "Page " + document.documentElement.dataset.studioAt;
        port.postMessage({...size, waiting: true});
        port.postMessage({type: "drawn", seq: data.seq});
        port.postMessage({type: "later", names: ["orders.js"]});
      };
      port.postMessage({type: "ready", protocol: ${PROTOCOL}});
    });
    parent.postMessage({studio: "editable", protocol: ${PROTOCOL}}, "*");
  </script></html>`,
};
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
  const [pay] = buildCaptureReferences([
    { path: "/pay", imageUrl: "https://images.invalid/pay.jpg", width: 1440, height: 900 },
  ], "https://site.invalid/shop");
  assert.equal(screenRoute({ ...pay, title: "/checkout" }), "/pay");
  assert.equal(screenRoute({ ...pay, captureSourceRoute: "//host.invalid" }), undefined);
  assert.equal(screenRoute({ ...pay, captureSourceRoute: "/_studio/scene/halo" }), undefined);
  assert.equal(screenRoute({ ...item, sourceUrl: "https://site.invalid//elsewhere" }), undefined);
  assert.equal(screenRoute({ ...item, referenceKind: "inspiration" }), undefined);
  assert.equal(liveRoute("screen", "/"), "/");
  assert.equal(liveRoute("screen", "/products/tea/"), "/products/tea/");
  assert.equal(liveRoute("scene", "sage2"), "/_studio/scene/sage2");
  assert.equal(liveRoute("scene", "sage/2"), undefined);
  assert.equal(liveRoute("html", "my file (1).html"), "/_studio/static/my file (1).html");
  for (const route of [
    "https://out.invalid",
    "//out.invalid",
    "/x?token=1",
    "/x#tag",
    "/../x",
    "/_studio/static/hidden.html",
  ])
    assert.equal(liveRoute("screen", route), undefined);
  for (const file of [
    "//out.invalid/foo.html",
    "/a.html",
    "../a.html",
    "dir/.hidden.html",
    "dir/node_modules/a.html",
    "x.js",
  ])
    assert.equal(liveRoute("html", file), undefined);
  assert(screenStrip(saved, [item])!.y > item.y + item.height);
  const stubs: Record<string, string> = {
    "next/dynamic":
      'import {lazy} from "react"; export default fn=>lazy(()=>fn().then(component=>({default:component.default??component})));',
    "next/link": "export default ({prefetch,...props})=><a {...props}/>;",
    "convex/react": `
      import {useState} from "react";
      export const useConvexAuth=()=>({isLoading:false,isAuthenticated:true}), useConvex=()=>({});
      export const useQuery=()=>{
        const [cloudEligible,set]=useState(false);
        window.grant=()=>set(true);
        return [{_id:"project",slug:"brand",status:"active",name:"Test App",cloudEligible,
          linkedRepo:{source:"github",fullName:"sample/brand",rootPath:"apps/test-app"}}];
      };`,
    "@/components/github/useRepoResync": `
      const resync=async (project,_,github)=>{window.sync={project,github};window.grant()};
      export const useRepoResync=()=>({ready:true,statuses:{},resync});`,
    "next/navigation": `export const useRouter=()=>({}), notFound=()=>{throw Error("Not found")},
      redirect=url=>{throw Error("Redirect "+url)};`,
    "@convex-dev/auth/react": `
      import {useSyncExternalStore} from "react";
      const listen=fn=>{addEventListener("renew",fn);return ()=>removeEventListener("renew",fn)};
      export const useAuthToken=()=>useSyncExternalStore(listen,()=>window.sessionToken??"test-only");`,
    "@/lib/repo/use-repo-snapshot":
      'export const useRepoSnapshot=id=>({snapshot:{projectId:id, routes:(location.search.includes("orderDetail")?["/orders/[id]","/orders/new"]:["/pay","/(store)/pay","/shop","/invoice/:id","/docs/*"]).map(path=>({path}))}});',
    "@/hooks/use-studio-projects":
      'import {useState} from "react"; export const useStudioProjects=()=>{const [ready,set]=useState(!location.search.includes("disabled"));window.enableProject=()=>set(true);return {signedIn:true,ownerId:"current-owner",projects:ready?[{id:"brand",name:"Test App",convexProjectId:"project",source:"convex",linkedRepo:{source:"github",lastSyncedRef:new URLSearchParams(location.search).get("ref")??undefined},cloudEligible:!location.search.includes("setup")}]:[]}};',
    "@/lib/canvas/canvas-context":
      "export const useCanvas=()=>({savedCanvasLoaded:true,dispatch:event=>window.lastAction=event,state:{viewport:{zoom:0.5},items:[" +
      JSON.stringify(item) +
      '],selection:{activeItemId:null,selectedItemIds:["current"]}}});',
  };
  const text = await packedPage(wholeApp.html);
  const b = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
    import {createRoot} from "react-dom/client";
    import {LiveScreens,LiveScreenRow,LiveCanvasStart,ScreenMenu,RedesignScreen,EditScreen,ScreenEdits,SavedScreen} from "./app/canvas-v1/components/LiveScreens";
    import CloudPage from "./app/cloud/page";
    import {ProjectPlay} from "./app/(dashboard)/home/ProjectPlay";
    const params=new URLSearchParams(location.search);
    const root=createRoot(document.getElementById("root"));
    const screen=${JSON.stringify(item)};
    if (params.has("orderDetail")) screen.sourceUrl="https://site.invalid/orders/"+params.get("orderDetail");
    if (params.has("editor")) {
      const fetch=window.fetch;
      let calls=0;
      window.fetch=async (url,options)=>{
        if(url!=="/api/cloud/editor") return fetch(url,options);
        if (params.has("wholeApp")) {
          const {action, later} = JSON.parse(options.body);
          if (later) return new Promise(resolve=>window.releaseCode=()=>resolve(Response.json({code:[], missing:later})));
          if (action === "page") return Response.json({page:"page", text:${JSON.stringify(text)}, doc:${JSON.stringify(wholeApp.doc)}});
          return Response.json({recent:[{file:"src/App.jsx", name:"default", route:"/", app:true, designId:"whole", updatedAt:7, edited:!params.has("undone"),
            ...(params.get("wholeApp") ? {pages:params.get("wholeApp").split(",")} : {})}]});
        }
        if (params.has("localWords")) {
          window.readLists=(window.readLists??0)+1;
          const entry = {file:params.has("orderDetail")?"app/orders/[id]/page.tsx":"app/work/shop/page.tsx", name:"default", edited:false};
          return Response.json({recent:[{...entry, designId:"newer", updatedAt:8},{...entry, designId:"mine", updatedAt:7}]});
        }
        if (params.has("picture")) {
          if (JSON.parse(options.body).action === "page") {
            window.reads = (window.reads ?? 0) + 1;
            if (window.reads === 1) await new Promise(resolve=>window.releasePicture=resolve);
            throw new TypeError("disconnected");
          }
          return Response.json({recent:[{file:"app/work/shop/page.tsx", name:"default", designId:"same", updatedAt:7, edited:true}]});
        }
        const turn=++calls;
        if(turn===1) await new Promise(resolve=>window.releaseOld=resolve);
        if(turn===2 && params.has("returning")) await new Promise(resolve=>window.releaseReturn=resolve);
        if(turn===3 && params.has("denied")) return Response.json({}, {status:403});
        if(turn===3) throw new TypeError("disconnected");
        return Response.json({recent:[{file:"app/work/shop/page.tsx", name:"default", designId:"saved-"+turn, updatedAt:turn, edited:turn===2}]});
      };
    }
    window.cloudEnabled=params.has("off")?"0":"1";
    if (location.pathname==="/cloud")
      CloudPage({searchParams: Promise.resolve(Object.fromEntries(params))}).then(node=>root.render(node),e=>root.render(e.message));
    else if (location.pathname==="/home")
      root.render(["one","two"].map(id=><ProjectPlay key={id} projectId={id} name={id} version="abc"/>));
    else root.render(<LiveScreens projectId="brand" editorEnabled={params.has("editor")}><div id="canvas">{params.has("wholeApp")&&["/","/work/shop"].map(path=>{
      const item={...screen, id:path, width:480, height:300, sourceUrl:"https://site.invalid"+path};
      return <section key={path} aria-label={path}><div style={{position:"relative", width:480, height:300}}><SavedScreen item={item}/></div><EditScreen item={item}/><ScreenEdits item={item}/></section>;
    })}{(params.has("picture")||params.has("returning")||params.has("localWords"))&&<SavedScreen item={screen}/>}Saved canvas
    <input aria-label="Local edit"/>{params.has("editor")&&<><EditScreen item={screen}/><ScreenEdits item={screen}/></>}<LiveCanvasStart>Local start</LiveCanvasStart><ScreenMenu/><RedesignScreen route="/work/shop"/><LiveScreenRow/></div></LiveScreens>);`,
    },
    define: { "process.env.NODE_ENV": '"production"', "process.env.STUDIO_CLOUD_ENABLED": "window.cloudEnabled",
      "process.env.STUDIO_HELPER_BUILD": '"test"',
      "process.env.NEXT_PUBLIC_CONVEX_URL": '"https://test.convex.cloud"' },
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
            loader: "jsx" as const,
            resolveDir: process.cwd(),
          }));
        },
      },
    ],
  });
  const js = b.outputFiles
    .find((file) => file.path.endsWith(".js"))!
    .text.replace(/<\/script/gi, "<\\/script");
  const css = b.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
  const browser = await launchBrowser();
  try {
    await verifyPreloader(browser);
    const page = await (await browser.newContext()).newPage();
    const calls: CloudRequest[] = [];
    const errors: string[] = [];
    let granted = false, changeHint = true;
    let accounts: string[] = [];
    let organization = false;
    const hint = "apps/test-app/src/field.js";
    const command = "node node_modules/vite/bin/vite.js --host 127.0.0.1";
    let arranging = false;
    let refusal = "";
    let checks = 0;
    let expectedToken = "test-only";
    let landing: "first" | "resume" | "saved" = "saved";
    const options = ["Blue", "Green", "Gold"].map((id) => ({
      id,
      title: id,
      summary: id,
      controls: [],
      edits: [{ path: "page.tsx", find: "Red", replace: id }],
    }));
    let record: CloudRecord = {
      session: {
        ...saved.session,
        options,
        plan: { digest: "a".repeat(64), command: "stub", install: "stub" },
      },
      link: { ...saved.session, repoId: 7, branch: "main" },
      previews: [...saved.previews!, ...options.map((o) => ({ optionId: o.id, image: original }))],
      undo: [],
      redo: [],
    };
    const unexpected = () => {
      throw new Error("Layout unexpectedly requested a build.");
    };
    const owner: CloudServices = {
      projectId: "project",
      role: "owner",
      origin: "https://studio.invalid",
      plan: unexpected,
      source: unexpected,
      head: unexpected,
      runner: { render: unexpected },
      store: {
        async read() {
          return { record, link: record.link, frame: saved.frame, preference: "manual" };
        },
        async write(write) {
          assert.equal(write.expected, record.session.revision);
          assert(!write.start && !write.frame);
          record = structuredClone(write.record);
        },
      },
    };
    const ask = (role: "owner" | "agent", source: CloudServices["source"]) => cloudSession({
      ...owner, role, source, plan: preparePlan, store: {
        async read() { return { record: undefined, link: { ...record.link, rootPath: "apps/test-app" }, frame: undefined, preference: "manual" }; },
        async write() { throw new Error("A check saves nothing."); },
      },
    }, { action: "check", projectId: "project", taskId: "check" });
    const manifest = Buffer.from(JSON.stringify({ scripts: { dev: "vite" }, dependencies: { vite: "7.0.0" } }));
    assert.deepEqual(await ask("owner", async () => ({ "apps/test-app/package.json": manifest, "pnpm-lock.yaml": Buffer.from("") })),
      { playable: false, reason: "This app uses pnpm. Studio can only install apps that use npm for now." });
    await assert.rejects(ask("owner", async () => { throw new CloudError("GitHub is busy.", 503); }), /busy/,
      "an outage is never reported as an app that can't open");
    await assert.rejects(ask("agent", unexpected), /Owner access/);
    page.on("pageerror", (e) => errors.push(e.message));
    let resolveDiscovery!: () => void;
    const waitForDiscovery = new Promise<void>(resolve => { resolveDiscovery = resolve; });
    await page.route("**/*", async (r) => {
      const url = new URL(r.request().url());
      if (url.pathname === "/api/integrations/github/status") return r.fulfill({ json: {
        connected: accounts.length > 0,
        installations: organization ? [{ accountLogin: "sample", accountType: "Organization", blockedReason: "Organization" }]
          : accounts.map(accountLogin => ({ accountLogin, accountType: "User", blockedReason: null })),
      } });
      if (url.pathname === "/api/integrations/github/repos") return r.fulfill({ json: { repos: accounts.includes("Sample") ? [
        { id: 8, installationId: 7, fullName: "sample/brand", accountLogin: granted ? "Sample" : "another", defaultBranch: "main" },
      ] : [] } });
      if (url.pathname === "/api/auth/github/install") {
        assert.equal(r.request().postDataJSON().returnTo, "/cloud?projectId=project");
        return r.fulfill({json:{authorizeUrl:"https://github.invalid"}});
      }
      if (["/canvas", "/cloud", "/home"].includes(url.pathname))
        return r.fulfill({
          contentType: "text/html",
          body: "<style>body{margin:0}" + css + '</style><div id="root"></div><script>' + js + "</script>",
        });
      if (url.pathname !== "/api/cloud") return r.abort();
      assert.equal(r.request().headers().authorization, "Bearer " + expectedToken);
      const body = r.request().postDataJSON() as CloudRequest;
      if (body.action === "check") {
        checks++;
        const playable = !refusal || body.projectId === "one";
        return r.fulfill({ json: playable ? { playable } : { playable, reason: refusal } });
      }
      assert.equal(body.projectId, "project");
      calls.push(body);
      if (refusal && body.action === "open") return r.fulfill({ status: 422, json: { error: refusal } });
      if (granted && body.action !== "discover") {
        const rendered = body.action === "consent" || body.action === "select" || body.action === "discover_controls";
        const selected = body.action === "select";
        return r.fulfill({ json: { frame: rendered ? saved.frame : undefined, session: {
          ...saved.session, rootPath: "apps/test-app", consented: rendered, revision: selected ? 13 : rendered ? 12 : 10,
          status: selected ? "waiting_for_agent" : rendered ? "ready" : "consent",
          selection: selected ? saved.session.selection : undefined, paths: selected ? [hint] : [], availablePaths: [hint],
          suggestedDrawing: changeHint && rendered ? "other.js" : hint,
          plan: { digest: "a".repeat(64), command, install: "install-command" },
        } } });
      }
      if (body.action === "discover") await waitForDiscovery;
      if (landing === "first" && body.action === "discover") return r.fulfill({ json: { recent: [] } });
      if (landing === "resume" && body.action === "status") return r.fulfill({ json: { session: saved.session } });
      if (arranging && body.action !== "discover")
        return r.fulfill({ json: await cloudSession(owner, body) });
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
    await page.getByText("Local start").waitFor();
    assert.equal(await page.getByTestId("canvas-open-preview").count(), 0);
    const localEdit = page.getByLabel("Local edit");
    await localEdit.fill("in progress");
    await page.evaluate(url => history.replaceState(null, "", url), origin);
    await page.evaluate("window.enableProject()");
    await page.getByText("Checking for a saved preview…").waitFor();
    assert.equal(await page.getByText("Local start").count(), 0, "A project with an app offers one thing, and its app is that");
    assert.equal(await localEdit.inputValue(), "in progress");
    resolveDiscovery();
    await page.getByTestId("canvas-screen-row").waitFor();
    assert.equal(await localEdit.inputValue(), "in progress");
    assert.equal(await page.getByTestId("canvas-open-preview").count(), 0, "a saved preview replaces the start cue");
    await page.getByTestId("redesign-selected-screen").click();
    // The opening notice also offers Back. Wait for the session and URL
    // before leaving or reloading, even on a slow client.
    await page.getByTestId("cloud-editor").waitFor();
    const first = calls.find((b) => b.action === "open");
    assert.equal(first?.route, "/work/shop");
    assert.equal(first.legacyCapture, undefined);
    await page.waitForURL(/live=session/);
    await page.reload();
    await page.getByTestId("cloud-editor").waitFor();
    await page.getByTestId("cloud-exit").click();
    await page.getByTestId("canvas-screen-row").waitFor();
    await page.waitForURL(/screenSession=session/);
    await page.reload();
    await page.waitForFunction("window.lastAction?.type === 'SET_VIEWPORT'");
    await page.getByRole("button", { name: "Open live design · Original" }).click();
    await page.getByTestId("cloud-editor").waitFor();
    await page.waitForURL(/live=session/);
    assert.equal(calls.filter((b) => b.action === "open").length, 1);
    assert.equal(calls.filter((b) => b.action === "resume").length, 2);
    assert(!calls.some((b) => !["status", "open", "resume", "discover"].includes(b.action)));
    assert.deepEqual(errors, []);
    arranging = true;
    await page.reload();
    const titles = page.locator(".ce-card .ce-tile-heading strong");
    const expectTitles = async (revision: number, labels: string[]) => {
      await page
        .locator('[data-testid="cloud-editor"][aria-busy="false"][data-revision="' + revision + '"]')
        .waitFor();
      assert.deepEqual(await titles.allTextContents(), ["Original", ...labels]);
      assert.match(await page.getByTestId("cloud-option-Gold").innerText(), /^C/);
    };
    await expectTitles(10, ["Blue", "Green", "Gold"]);
    await page.getByRole("button", { name: "Move Gold earlier" }).click();
    await expectTitles(11, ["Blue", "Gold", "Green"]);
    await page.getByTestId("cloud-preview-Gold").dragTo(page.getByTestId("cloud-preview-Blue"));
    await expectTitles(12, ["Gold", "Blue", "Green"]);
    await page.getByTestId("cloud-undo").click();
    await expectTitles(13, ["Blue", "Gold", "Green"]);
    await page.getByTestId("cloud-exit").click();
    const handle = page.getByRole("button", { name: "Move Gold on canvas" });
    await handle.waitFor();
    const row = screenStrip({ ...saved, session: record.session, previews: record.previews }, [item])!;
    const card = row.cards.find((c) => c.id === "Gold")!;
    await handle.scrollIntoViewIfNeeded();
    const bounds = await handle.boundingBox();
    assert(bounds);
    await page.mouse.move(bounds.x + 8, bounds.y + 8);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 58, bounds.y + 38, { steps: 4 });
    await page.mouse.up();
    const undo = page.getByRole("button", { name: "Undo live layout" });
    await page.getByRole("button", { name: "Tidy up" }).waitFor();
    assert.deepEqual(record.session.layout?.positions, [
      { optionId: "Gold", x: card.x + 100, y: card.y + 60 },
    ]);
    await page.reload();
    await undo.click();
    await page.getByRole("button", { name: "Redo live layout" }).waitFor();
    assert.equal(record.session.layout?.positions, undefined);
    await handle.press("ArrowLeft");
    await page.getByRole("button", { name: "Tidy up" }).waitFor();
    assert.deepEqual(record.session.layout?.positions, [{ optionId: "Gold", x: card.x - 8, y: card.y }]);
    assert(await handle.evaluate(e => e === document.activeElement));
    const previousRevision = record.session.revision;
    const moved = page.waitForResponse(r => r.url().endsWith("/api/cloud") && r.request().postDataJSON().action === "arrange");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await moved;
    assert.equal(record.session.revision, previousRevision + 1);
    assert.deepEqual(record.session.layout?.positions, [{ optionId: "Gold", x: card.x - 24, y: card.y }]);
    await page.getByRole("button", { name: "Tidy up" }).click();
    await page.getByRole("button", { name: "Tidy up" }).waitFor({ state: "hidden" });
    assert.deepEqual(record.session.layout, { order: ["Blue", "Gold", "Green"] });
    arranging = false;
    await page.goto(origin);
    await page.getByTestId("canvas-live").click();
    await page.getByText("Open a screen or artwork").click();
    const launch = page.getByRole("button", { name: "Review launch" });
    const choices = page.locator("#live-screen-paths option");
    await choices.first().waitFor({ state: "attached" });
    assert.deepEqual(await choices.evaluateAll(options => options.map(o => o.getAttribute("value"))), ["/pay", "/shop"]);
    await page.getByLabel("Path in this app").fill("/invoice/:id");
    await launch.click();
    await page.getByText(/Replace each placeholder/).waitFor();
    await page.getByLabel("Path in this app").fill("//outside.invalid");
    await launch.click();
    await page.getByRole("alert").waitFor();
    assert.equal(calls.filter((b) => b.action === "open").length, 1);
    await page.getByTestId("canvas-live-new").click();
    await page.getByTestId("cloud-editor").waitFor();
    const legacy = calls.filter(b => b.action === "open").at(-1);
    assert.equal(legacy?.route, "/work/shop");
    assert.equal(legacy.legacyCapture, true);
    assert(!JSON.stringify(legacy).includes("private=ignored"));
    await page.goto(origin);
    await page.getByTestId("canvas-live").click();
    await page.getByText("Open a screen or artwork").click();
    await page.getByLabel("Path in this app").fill("/work/shop");
    await launch.click();
    await page.getByTestId("cloud-editor").waitFor();
    const typed = calls.filter(b => b.action === "open").at(-1);
    assert.equal(typed?.route, "/work/shop");
    assert.equal(typed.legacyCapture, undefined);
    await page.goto(origin);
    await page.getByTestId("canvas-live").click();
    await page.getByText("Open a screen or artwork").click();
    await page.getByLabel("Preview type").selectOption("html");
    await page.getByLabel("File in the app folder").fill("art/Poster v2.html");
    await launch.click();
    await page.getByTestId("cloud-editor").waitFor();
    const artwork = calls.filter((b) => b.action === "open").at(-1)?.route;
    assert.equal(artwork, "/_studio/static/art/Poster v2.html");
    assert.equal(cloudRouteSchema.safeParse(artwork).success, true);
    landing = "resume";
    await page.goto(origin + "&editor");
    await page.getByRole("button", { name: "Resume preview" }).waitFor();
    landing = "first";
    const sessions = page.waitForResponse(r => r.url().endsWith("/api/cloud") && r.request().postDataJSON().action === "discover");
    await page.goto(origin + "&editor");
    const app = page.getByRole("link", { name: "Open my app" });
    await app.waitFor();
    assert.equal(await app.getAttribute("href"), "/cloud/editor?projectId=project&canvas=brand&route=%2F",
      "A connected app without screenshots opens from its empty canvas");
    assert.equal(await page.getByRole("link", { name: "Choose another page" }).getAttribute("href"), "/cloud/editor?projectId=project&canvas=brand");
    await (await sessions).finished();
    assert.equal(await page.getByTestId("canvas-open-preview").count(), 0, "Play is no second way in, unless there is a session to go back to");
    // A cold canvas read can finish after the new edit has been saved.
    await page.waitForFunction("!!window.releaseOld");
    const refresh = () => page.evaluate(() => dispatchEvent(new Event("studio:refresh-pages")));
    const edit = page.getByTestId("edit-selected-screen");
    await refresh();
    await page.getByText(/Edited in Studio/).waitFor();
    assert.match((await edit.getAttribute("href"))!, /designId=saved-2/);
    await page.evaluate("window.releaseOld()");
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))));
    assert.match((await edit.getAttribute("href"))!, /designId=saved-2/, "A late read replaced the latest canvas picture");
    await refresh();
    await page.getByText("These pictures may be out of date.", { exact: false }).waitFor();
    assert.equal(await page.getByText(/Edited in Studio/).count(), 1, "A connection failure must not undo the last known edit on the canvas");
    assert.match((await edit.getAttribute("href"))!, /designId=saved-2/, "Keep the last confirmed design while offline");
    await page.getByRole("button", { name: "Retry pictures" }).click();
    await page.waitForFunction(() => document.querySelector("[data-testid=edit-selected-screen]")?.getAttribute("href")?.includes("saved-4"));
    assert.equal(await page.getByText(/Edited in Studio/).count(), 0, "Undo all clears the picture and label");
    assert.equal(await page.getByRole("button", { name: "Retry pictures" }).count(), 0);
    await page.goto(origin + "&editor&denied");
    await page.waitForFunction("!!window.releaseOld");
    await refresh();
    await page.getByText(/Edited in Studio/).waitFor();
    await refresh();
    await page.getByRole("button", { name: "Retry pictures" }).waitFor();
    assert.equal(await page.getByText(/Edited in Studio/).count(), 0, "Keep no saved picture after an access refusal");
    assert.doesNotMatch((await edit.getAttribute("href"))!, /designId=/);
    await page.goto(origin + "&editor&picture");
    await page.waitForFunction("window.reads === 1");
    const loading = page.getByText("Loading saved page…", { exact: true });
    assert(await loading.isVisible(), "A delayed picture must not present the original capture as the saved edit");
    await page.evaluate("window.releasePicture()");
    const retryPictures = page.getByRole("button", { name: "Retry pictures" });
    await retryPictures.waitFor();
    assert.equal(await loading.count(), 0, "Failed pictures must stop loading");
    assert(await page.getByText("Picture unavailable", { exact: true }).isVisible(),
      "Keep a missing picture distinct from the original capture");
    await retryPictures.click();
    await page.waitForFunction("window.reads === 2");
    await retryPictures.waitFor();
    assert.equal(await page.evaluate("window.reads"), 2, "A failed picture retries only on request");
    // Both the cold read and the return from Edit are still in flight
    // when another refresh fails. Neither old response can clear the error.
    for (const renew of [false, true]) {
      await page.goto(origin + "&editor&returning");
      await page.waitForFunction("!!window.releaseOld");
      await page.evaluate(id => dispatchEvent(new CustomEvent("studio:refresh-pages", { detail: [id] })), item.id);
      await page.waitForFunction("!!window.releaseReturn");
      const checking = page.getByText("Checking saved edits…", { exact: true });
      assert(await checking.isVisible());
      if (renew) {
        expectedToken = "renewed";
        await page.evaluate('window.sessionToken="renewed";dispatchEvent(new Event("renew"))');
      } else await refresh();
      await retryPictures.waitFor();
      await page.evaluate("window.releaseOld();window.releaseReturn()");
      const unavailable = page.getByText("Picture unavailable", { exact: true });
      assert(await unavailable.isVisible(), "A failed lookup cannot uncover the old picture as the current version");
      assert.equal(await checking.count(), 0);
      await retryPictures.click();
      await page.waitForFunction(() => document.querySelector("[data-testid=edit-selected-screen]")?.getAttribute("href")?.includes("saved-4"));
      assert.equal(await unavailable.count() + await checking.count() + await retryPictures.count(), 0,
        "A successful retry with no active edits uncovers the original");
    }
    expectedToken = "test-only";
    // A backup is scoped to the signed-in owner, project and an actual
    // design. Only the editor itself may inspect the stored words.
    const journal = 'studio:unsaved:["current-owner","project","mine"]:tab';
    await page.evaluate(key => {
      for (const other of [key.replace("current-owner", "guest"), key.replace("project", "project2"), key.replace("mine", "mine2")])
        localStorage.setItem(other, "private text");
    }, journal);
    await page.goto(origin + "&editor&localWords");
    const lastSaved = () => page.waitForFunction(() => document.querySelector("[data-testid=edit-selected-screen]")?.getAttribute("href")?.includes("designId=newer"));
    await lastSaved();
    const pending = page.getByText("Edits in this browser");
    assert.equal(await pending.count(), 0, "Other people's drafts never change the canvas");
    await page.evaluate(key => {
      localStorage.setItem(key, "private text");
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function(name) {
        if (name.startsWith("studio:unsaved:")) document.body.dataset.readJournal = "yes";
        return read.call(this, name);
      };
    }, journal);
    await refresh();
    await pending.waitFor();
    assert(await pending.isVisible(), "A second design at this address cannot hide the local edit");
    assert.match((await edit.getAttribute("href"))!, /designId=mine/, "Check the design with the backup");
    assert.equal(await page.locator("body").getAttribute("data-read-journal"), null, "Don't read the journal on the canvas");
    assert.doesNotMatch(await page.locator("body").innerText(), /private text/);
    await page.evaluate(key => {
      localStorage.removeItem(key);
      dispatchEvent(new StorageEvent("storage", { key, oldValue: "private text", storageArea: localStorage }));
    }, journal);
    await lastSaved();
    assert.equal(await pending.count(), 0);
    // Both windows remain visible while a previously clean design gets
    // its first edit in another tab. There is no visibility event on save.
    const peer = await page.context().newPage();
    await peer.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<main>Other tab</main>" }));
    await peer.goto(origin);
    await page.bringToFront();
    await lastSaved();
    const start = Number(await page.evaluate("window.readLists"));
    await peer.evaluate(key => {
      for (let i = 0; i < 10; i++) localStorage.setItem(key, "private text " + i);
    }, journal);
    const sawEdit = await pending.waitFor({ timeout: 5000 }).then(() => true, () => false);
    await peer.evaluate(key => localStorage.removeItem(key), journal);
    await lastSaved();
    const reads = Number(await page.evaluate("window.readLists")) - start;
    await peer.close();
    assert(reads <= 2, "A new edit and its save must not cause a lookup for every character");
    await page.evaluate(key => localStorage.setItem(key, "private text"), journal);
    await page.goto(origin + "&editor&localWords&orderDetail=42");
    await pending.waitFor();
    const id = new URL((await edit.getAttribute("href"))!, origin).searchParams.get("designId");
    assert.deepEqual({ sawEdit, id }, { sawEdit: true, id: "mine" },
      "A second window sees the new backup and Check edits opens its verified design even on a dynamic page");
    await page.goto(origin + "&editor&localWords&orderDetail=new");
    await edit.waitFor();
    await page.waitForFunction("window.readLists === 1");
    assert.equal(await pending.count(), 0, "A more specific page never inherits another page's draft");
    assert.doesNotMatch((await edit.getAttribute("href"))!, /designId=/);
    await page.evaluate(key => localStorage.removeItem(key), journal);
    console.log("PASS stale reads cannot replace the last edit, failed picture refresh can be retried");

    const onCanvas = (path: string) => page.getByRole("region", { name: path, exact: true });
    const leads = async (path: string) => {
      const link = onCanvas(path).getByTestId("edit-selected-screen"), to = new URL((await link.getAttribute("href"))!, origin).searchParams;
      return [(await link.innerText()).trim(), to.get("designId"), to.get("route")];
    };
    const marked = async () => (await Promise.all(["/", "/work/shop"].map(async path => await onCanvas(path).getByText(/Edited in Studio/).count() ? [path] : []))).flat();
    const loadingPage = onCanvas("/work/shop").getByText("Loading saved page…", { exact: true });
    await page.goto(origin + "&editor&wholeApp=/work/shop");
    await page.waitForFunction("!!window.releaseCode");
    assert.deepEqual(await marked(), ["/work/shop"], "A change shows on the page that has it, not on the app's first one");
    assert.deepEqual([await leads("/"), await leads("/work/shop")], [["Edit", "whole", "/"], ["Continue editing", "whole", "/work/shop"]]);
    assert(await loadingPage.isVisible(), "A page whose code is still on its way is no picture yet");
    await page.evaluate("window.releaseCode()");
    await loadingPage.waitFor({ state: "detached" });
    assert.equal(await onCanvas("/work/shop").frameLocator("iframe").frameLocator("iframe").locator("body").innerText(), "Page /work/shop",
      "The app opens at the address of its card");
    await page.goto(origin + "&editor&wholeApp");
    await onCanvas("/").getByText(/Edited in Studio/).waitFor();
    assert.deepEqual(await marked(), ["/"], "A change that nobody has seen on a page counts for the first");
    await page.goto(origin + "&editor&wholeApp=/work/shop&undone");
    await page.waitForFunction(() => document.querySelector("[aria-label='/'] a")?.getAttribute("href")?.includes("designId=whole"));
    assert.deepEqual(await marked(), []);
    const words = 'studio:unsaved:["current-owner","project","whole"]:tab';
    await page.evaluate(key => {
      localStorage.setItem(key, "private text");
      localStorage.setItem("studio-os:opened:project", JSON.stringify({ route: "/work/shop", at: 1 }));
    }, words);
    await page.goto(origin + "&editor&wholeApp=/");
    await onCanvas("/work/shop").getByText("Edits in this browser").waitFor();
    assert.deepEqual([await marked(), await leads("/"), await leads("/work/shop")],
      [["/"], ["Continue editing", "whole", "/"], ["Check edits", "whole", "/work/shop"]], "What only this browser has is on the page that was open last");
    await page.evaluate(key => { localStorage.removeItem(key); localStorage.removeItem("studio-os:opened:project"); }, words);
    console.log("PASS an app with one design for all of its pages shows each change on the page that has it");
    for (const mode of ["first", "resume"] as const) {
      landing = mode;
      const before: number = calls.length;
      await page.goto(origin);
      await page.getByText("Test App").waitFor();
      const start = page.getByRole("button", { name: mode === "first" ? "Open live preview" : "Resume preview" });
      await start.waitFor();
      assert.equal(await page.getByText("Local start").count(), 0);
      assert(calls.slice(before).every(b => b.action === "discover" || b.action === "status"));
      await start.click();
      await page.getByTestId("cloud-editor").waitFor();
      const actions: CloudRequest[] = calls.slice(before).filter(b => b.action !== "discover" && b.action !== "status");
      assert.equal(actions.length, 1, "no implicit consent or execution");
      const action = actions[0]!;
      if (mode === "first") assert(action.action === "open" && action.route === "/");
      else assert(action.action === "resume" && action.sessionId === "session");
    }
    await page.goto("about:blank"); // Stop the previous session’s status polling.
    const beforeSetup = calls.length;
    await page.goto("https://studio.invalid/cloud?project=brand&off");
    await page.getByText("Not found").waitFor();
    await page.goto("https://studio.invalid/cloud");
    await page.getByText("Redirect /home").waitFor();
    await page.goto(origin + "&setup");
    await page.getByRole("link", { name: "Set up Play" }).click();
    await page.getByText("Open Test App in Play").waitFor();
    await page.goto("https://studio.invalid/cloud?project=missing");
    await page.getByText(/isn’t available/).waitFor();
    await page.goto("https://studio.invalid/cloud?project=brand");
    const connect = page.getByRole("button", { name: "Connect GitHub" });
    await connect.waitFor();
    await page.evaluate("window.setupCount=0; window.open=()=>{window.setupCount++;return {closed:false}}");
    let attempts = 0;
    const connected = async () => {
      await connect.click();
      await page.waitForFunction("window.setupCount === " + ++attempts);
      await page.evaluate(() => window.postMessage({type:"studio-os:github-auth",status:"connected"}, location.origin));
    };
    // Connecting a personal account cannot grant access to somebody else's repo.
    accounts = ["another"];
    await connected();
    const fork = page.getByRole("link", { name: "Fork on GitHub" });
    await page.getByText(/open the fork in Studio/i).waitFor({ timeout: 5000 });
    assert.equal(await fork.getAttribute("href"), "https://github.com/sample/brand/fork");
    assert.equal(await connect.count(), 0);
    await page.reload();
    await fork.waitFor();
    assert.equal(await connect.count(), 0);
    accounts = [];
    organization = true;
    await page.goto("https://studio.invalid/cloud?projectId=project&github=connected");
    await fork.waitFor();
    assert.equal(await connect.count(), 0);
    assert.equal(await page.evaluate("window.sync"), undefined);
    assert.equal(calls.length, beforeSetup, "A foreign repo must not start Play");

    // An owned but unselected repo needs a grant, even with multiple accounts.
    organization = false;
    accounts = ["another", "Sample"];
    await page.reload();
    await page.evaluate("window.setupCount=0; window.open=()=>{window.setupCount++;return {closed:false}}");
    attempts = 0;
    await connected();
    await page.getByText(/Choose this repository/).waitFor();
    assert.equal(await fork.count(), 0);
    assert.equal(await page.evaluate("window.sync"), undefined);
    assert.equal(calls.length, beforeSetup, "A popup alone cannot grant access");
    granted = true;
    await connected();
    await page.getByTestId("cloud-editor").waitFor();
    await page.getByText("Open Test App in Play?").waitFor();
    const commands = page.getByLabel("Startup commands");
    assert.equal(await commands.isVisible(), false);
    await page.getByText("View startup commands").click();
    assert.equal(await commands.innerText(), "install-command\n" + command);
    assert.deepEqual(await page.evaluate("window.sync"), { project: { id:"brand", convexProjectId:"project",
      linkedRepo:{source:"github",fullName:"sample/brand",rootPath:"apps/test-app",installationId:7,githubRepoId:8,defaultBranch:"main"} },
      github:{connected:true,configured:true,play:true} });
    assert.deepEqual(calls.slice(beforeSetup).filter(b => b.action !== "status").map(b => b.action), ["open"]);
    const play = page.getByTestId("cloud-open-play");
    await page.getByText(hint).waitFor();
    await play.click();
    await page.getByTestId("cloud-screen").waitFor();
    assert.deepEqual(calls.slice(beforeSetup).filter(b => b.action !== "status").map(b => b.action), ["open", "consent"]);
    changeHint = false;
    await page.goto("https://studio.invalid/cloud?projectId=project&github=connected");
    await page.getByRole("button", { name: "Re-sync & open Play" }).click();
    const discovered = page.waitForResponse(r => r.url().endsWith("/api/cloud") && r.request().postDataJSON().action === "discover_controls");
    await play.click();
    await discovered;
    const writes = calls.slice(beforeSetup).filter(b => b.action !== "status").slice(-3);
    assert.deepEqual(writes.map(b => [b.action, b.revision]), [["consent",10],["select",12],["discover_controls",13]]);
    assert(writes[1].action === "select" && writes[1].paths.length === 1 && writes[1].paths[0] === hint);
    await page.goto("about:blank");
    granted = false;
    landing = "first";
    refusal = "This app uses pnpm. Studio can only install apps that use npm for now.";
    const beforeRefusal = calls.length;
    const copy = page.getByRole("button", { name: "Copy message for your agent" });
    await page.goto(origin + "&ref=abc");
    const cue = page.getByTestId("play-blocked");
    await cue.getByText(refusal).waitFor();
    assert.equal(await page.getByTestId("canvas-open-preview").count(), 0, "an app Play can't open has no button that fails");
    assert.equal(await page.getByTestId("redesign-selected-screen").count(), 0);
    await page.evaluate("Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } })");
    await copy.click();
    await cue.getByText("Copied").waitFor();
    assert.match(await page.evaluate("window.copied"), /studio\.invalid\/helper\/test\.tgz ideas "http:\/\/localhost:3000" --project project --url https:\/\/studio\.invalid$/);
    await page.getByTestId("canvas-live").click();
    assert.equal(await page.getByTestId("canvas-live-new").count(), 0);
    await page.getByText("Open a screen or artwork").waitFor();
    assert(calls.slice(beforeRefusal).every(b => b.action === "discover"), "saying so opens nothing");

    // A direct link reaches Play before Studio has checked the app.
    await page.goto("https://studio.invalid/cloud?projectId=project");
    await page.evaluate("window.grant()");
    await page.getByRole("heading", { name: "Play can’t open this app yet" }).waitFor();
    await page.getByText(refusal).waitFor();
    await copy.waitFor();
    assert.equal(await page.getByRole("button", { name: "Try again" }).count(), 0);

    checks = 0;
    await page.goto("https://studio.invalid/home");
    await page.getByText("Play can’t open this app yet").click();
    await page.getByText(refusal).waitFor();
    assert.equal(await page.getByRole("link", { name: "Open one in the live editor" }).count(), 1);
    assert.equal(await page.getByRole("link").count(), 1);
    assert.equal(checks, 2);
    refusal = "";
    await page.reload();
    await page.getByRole("link", { name: "Open two in the live editor" }).waitFor();
    await page.waitForFunction("sessionStorage.length === 2");
    assert.equal(checks, 3, "a yes is remembered and a refusal is checked again");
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
