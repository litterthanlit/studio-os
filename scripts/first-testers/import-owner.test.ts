/** Account switches during an import must never transfer the target, UI or project. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { convexTest } from "convex-test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { build } from "esbuild";
import { api } from "../../convex/_generated/api";
import schema from "../../convex/schema";
import { getConvexErrorCode } from "../../lib/convex/convex-error";
import { analyzeRepoFiles } from "../../lib/repo/analyze-repo";
import { createProjectFromAnalysis } from "../../lib/repo/create-project-from-analysis";
import { launchBrowser } from "../editor/browser";

const fullName = "owner/private-shop";
const input = [
  { path: "package.json", content: JSON.stringify({ name: "private-shop", dependencies: { next: "16.0.0", react: "19" } }) },
  { path: "app/page.tsx", content: 'export default function Shop() { return <h1>Private orders</h1> }' },
];
const analysis = analyzeRepoFiles({
  source: "github", fullName, rootPath: "", ref: "a".repeat(40), defaultBranch: "main",
  githubRepoId: 7, installationId: 21, files: input, allPaths: input.map(file => file.path),
});

async function accounts() {
  const db = convexTest(schema, {
    "/convex/_generated/api.ts": () => import("../../convex/_generated/api"),
    "/convex/projects.ts": () => import("../../convex/projects"),
    "/convex/users.ts": () => import("../../convex/users"),
  });
  const a = await db.run(ctx => ctx.db.insert("users", { status: "active" }));
  const b = await db.run(ctx => ctx.db.insert("users", { status: "active" }));
  const original = db.withIdentity({ subject: a });
  const replacement = db.withIdentity({ subject: b });
  return { db, a, b, original, replacement };
}

// convex-test gives us the wire JSON. The real browser client deserializes this field.
function clientError(error: unknown) {
  if (error instanceof ConvexError && typeof error.data === "string") {
    return new ConvexError(JSON.parse(error.data));
  }
  return error;
}

const wrongAccount = (error: unknown) => getConvexErrorCode(clientError(error)) === "PROJECT_OWNER_CHANGED";

test("project creation checks the signed-in owner in the transaction, before looking up conflicts", async () => {
  const { db, a, b, original, replacement } = await accounts();
  const target = { slug: "private-shop", name: "Private Shop", linkedRepo: analysis.linkedRepo,
    expectedOwnerId: a, failIfExists: true, failIfRepoExists: true };
  await assert.rejects(replacement.mutation(api.projects.upsertBySlug, target), wrongAccount);
  const own = await original.mutation(api.projects.upsertBySlug, target);
  assert.equal((await db.run(ctx => ctx.db.get("projects", own)))?.ownerId, a);
  await assert.rejects(original.mutation(api.projects.upsertBySlug, { ...target, expectedOwnerId: b }), wrongAccount);
});

test("a lookup started under the original account cannot return another account’s projects", async () => {
  const { a, original, replacement } = await accounts();
  const own = await original.mutation(api.projects.upsertBySlug, {
    slug: "shop", name: "Shop", linkedRepo: analysis.linkedRepo,
  });
  assert.ok(analysis.linkedRepo.repoKey);
  const lookup = { repoKey: analysis.linkedRepo.repoKey, expectedOwnerId: a };
  await assert.rejects(replacement.query(api.projects.findByLinkedRepo, lookup), wrongAccount);
  assert.equal((await original.query(api.projects.findByLinkedRepo, lookup))[0]?._id, own);
});

test("a changed account cannot import under its own name with the original account’s analysis", async () => {
  const { db, a, original, replacement } = await accounts();
  // The account changes after storeCurrent. A client-side check alone cannot protect this write.
  const switchingClient = {
    async mutation(fn: FunctionReference<"mutation">, args: Record<string, unknown>) {
      if (getFunctionName(fn) === "users:storeCurrent") return original.mutation(fn, args);
      assert.equal(getFunctionName(fn), "projects:upsertBySlug");
      const created = await replacement.mutation(fn, args).catch(error => { throw clientError(error); });
      const owner = await db.run(ctx => ctx.db.get("projects", created));
      throw Error("A project was created for " + owner?.ownerId);
    },
  };
  await assert.rejects(createProjectFromAnalysis(analysis, {
    convex: switchingClient as never, expectedOwnerId: a, failIfRepoExists: true,
  }), /account changed/i);
  assert.deepEqual(await replacement.query(api.projects.listMine, {}), []);
});

async function modal(local = false) {
  const fixtures: Record<string, string> = {
    "node:crypto": "export default {}",
    "next/navigation": "export const useRouter = () => ({ push: path => window.opened.push(path) });",
    "@convex-dev/auth/react": 'export const useAuthToken = () => "token";',
    "@/components/navigation/logo-mark": "export const LogoMark = () => null;",
    "@/lib/repo/analyze-repo": "export const capExtractedCssVars = x => x, analyzeRepoFiles = () => { throw Error('folder') };",
    "@/convex/_generated/api": `export const api = new Proxy({}, {get: (_, table) =>
      new Proxy({}, {get: (_, name) => table + ':' + name})});`,
    "convex/react": `
      export const useConvex = () => window.db;
      export const useQuery = (name, args) => {
        if (args === "skip") return undefined;
        if (name === "projects:listMine") return window.mode === "lookup" ? undefined : window.projects ?? [];
        return window.user;
      };
      export const useMutation = name => args => window.db.mutation(name, args);
    `,
  };
  const { outputFiles } = await build({
    // Styles need a place to go, even when nothing is written.
    outdir: "build/test", stdin: { contents: `
      import {createRoot} from "react-dom/client";
      import {flushSync} from "react-dom";
      import {NewProjectModalProvider, useNewProjectModal} from "./components/new-project-modal";
      import {Opening} from "./app/cloud/editor/Opening";
      import {decodeStoredCanvasState} from "./lib/canvas/canvas-state-codec";
      import {removeProjectBackups} from "./lib/project-deletion";
      import {getProjects} from "./lib/project-store";
      const root = createRoot(document.querySelector("main"));
      window.writes = []; window.opened = []; window.analyzed = [];
      window.blankWrites = []; window.saved = 0;
      window.deleted = []; window.posts = 0;
      window.openChecks = 0; window.cards = getProjects;
      window.removeProjectBackups = removeProjectBackups;
      window.pause = ""; window.asked = [];
      window.calls = name => window.writes.filter(write => write.name === name).length;
      window.addEventListener("projects-updated", () => window.saved++);
      window.db = {
        query(name, args) {
          if (name === "projects:loadCanvas") return Promise.resolve(null);
          if (name === "projects:getBySlug") {
            window.openChecks++;
            if (window.pause === "unconfirmed") return Promise.reject(Error("No confirmation response"));
            const row = { slug:args.slug, _id:"project-a", ownerId:window.user._id, name:"Renamed project", brief:"Updated brief" };
            if (window.check === "deleted") return Promise.resolve(null);
            if (window.check === "replaced") return Promise.resolve({...row, _id:"project-b"});
            if (window.check === "other owner") return Promise.resolve({...row, ownerId:"B"});
            if (window.check === "wait") return new Promise(resolve => { window.completeOpen = () => resolve(row); });
            return Promise.resolve(row);
          }
          if (name !== "projects:findByLinkedRepo") throw Error("Unexpected query");
          window.lookupOwner = args.expectedOwnerId;
          return new Promise(resolve => { window.completeLookup = resolve });
        },
        async mutation(name, args) {
          window.writes.push({ owner:window.user._id, name, expected:args.expectedOwnerId });
          if (window.mode === "saving") {
            const owner = window.user._id;
            if (name === window.pause && !window.release) await new Promise(resolve => window.release = resolve);
            if (name === "users:storeCurrent") return owner;
            if (name === "projects:upsertBySlug") return "project-a";
            if (name === "projects:deleteProject") {
              if (window.pause === "recovered" || window.pause === "unconfirmed") throw Error("Lost cleanup response");
              return window.deleted.push(args.projectId);
            }
            if (name === "assets:generateUploadUrl") {
              const second = window.calls(name) === 2;
              if (window.pause === "missing" || (window.pause === "partial" && second)) throw Error("Storage unavailable");
              if (window.pause === "partial-timeout" && second) await new Promise(resolve => window.release = resolve);
              return "https://upload.invalid/picture";
            }
            if (name === "assets:register") return { ...args, url:"https://image.invalid/picture" };
            if (name === "githubRepos:saveProjectRepoBootstrap") return;
            if (name === "projects:saveCanvas") {
              window.savedPictures = decodeStoredCanvasState(args.state).items
                .filter(item => item.referenceKind === "current-screen").map(item => item.title);
              if (window.pause === "recovered" || window.pause === "unconfirmed") throw Error("Lost save response");
              return;
            }
          }
          if (window.mode === "blank") {
            if (name === "users:storeCurrent") return new Promise(resolve => window.completeStore = resolve);
            if (name === "projects:upsertBySlug") {
              window.blankWrites.push(args);
              return new Promise((resolve, reject) => {
                window.completeBlank = () => resolve("project-a");
                window.failBlank = cause => reject(new Error(cause));
              });
            }
          }
          if (name === "users:storeCurrent") return window.user._id;
          throw Error("End of local fixture");
        },
      };
      // Keep requests resolvable even if the browser has already aborted them.
      window.fetch = async (url, opts) => {
        if (url === "https://upload.invalid/picture") {
          window.posts++;
          if (window.pause === "partial-post" && window.posts === 2) await new Promise(resolve => window.release = resolve);
          return Response.json({ storageId:"image-a" });
        }
        if (url.endsWith("/status")) return Response.json({configured:window.mode !== "local", connected:window.mode !== "local"});
        if (url.endsWith("/repos")) return Response.json({repos:window.user._id === "A"
          ? [{id:7, installationId:21, private:true, fullName: "${fullName}"}] : []});
        if (url.endsWith("/analyze-repo")) {
          const target = JSON.parse(opts.body);
          window.analyzed.push(target.fullName ?? target.folderName);
          if (window.pause === "incomplete" || window.pause === "incomplete-no-details") {
            return Response.json({
              analysis:window.analysis, appRoots:[""], previewUrl:"https://preview.invalid", treeTruncated:true,
              warnings:window.pause === "incomplete" ? ["GitHub truncated the recursive file tree. Pick a rootPath."] : [],
            });
          }
          return Response.json(window.mode === "choose"
            ? {analysis:null, appRoots:["private-dashboard", "private-accounts"]}
            : {analysis:window.analysis, appRoots:[""], previewUrl:"https://preview.invalid"});
        }
        if (url.endsWith("/capture-pages")) {
          window.capture = opts.signal;
          if (window.mode === "saving" || window.mode === "local") {
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 8;
            const jpegBase64 = canvas.toDataURL("image/jpeg").split(",")[1];
            const paths = window.pause.startsWith("partial") ? ["/", "/orders"] : ["/"];
            const missed = window.pause === "sign-in" ? [{ok:false, path:"/orders", reason:"login_wall"}] : [];
            return Response.json({pages:[...paths.map(path => ({ok:true, path, width:8, height:8, jpegBase64})), ...missed]});
          }
          return new Promise(resolve => {window.completeCapture = () => resolve(Response.json({pages:[]}))});
        }
        if (url === "/api/cloud/editor") {
          const request = JSON.parse(opts.body);
          window.asked.push(request);
          if (request.action === "allow") return Response.json({});
          if (window.opens === "silence") await new Promise(resolve => window.release = resolve);
          const [status, answer] = window.opens;
          return Response.json(answer, { status });
        }
        throw Error("Unexpected transport");
      };
      function Open() {
        const {openModal} = useNewProjectModal();
        return <button onClick={openModal}>Start</button>
      }
      window.show = id => {
        window.user = id && {_id:id};
        flushSync(() => root.render(<NewProjectModalProvider editorEnabled={!!window.opens}><Open/></NewProjectModalProvider>));
      };
      // Another project's way in, later in the same tab.
      window.arrive = query => createRoot(document.body.appendChild(document.createElement("section"))).render(<Opening query={query}/>);
      window.unmount = () => root.unmount();
      window.show("A");
    `, resolveDir: process.cwd(), loader: "tsx" }, platform: "browser", jsx: "automatic", bundle: true, minify: true, write: false,
    define: { "process.env.NEXT_PUBLIC_CONVEX_URL": local ? '""' : '"https://db.invalid"', "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "modal-services", setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(fixtures, path) ? { path, namespace: "fixture" } : undefined);
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: fixtures[path] }));
    } }],
  });
  return outputFiles.find(file => file.path.endsWith(".js"))!.text;
}

let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
let code: string | undefined;
let localCode: string | undefined;
after(async () => { await browser?.close(); });

async function open(mode: "choose" | "lookup" | "capture" | "blank" | "folder" | "saving" | "local") {
  const script = mode === "local" ? (localCode ??= await modal(true)) : (code ??= await modal());
  browser ??= await launchBrowser();
  const page = await browser.newPage({ reducedMotion: "reduce" });
  page.setDefaultTimeout(8_000);
  page.on("pageerror", error => console.error(error.message.slice(0, 100)));
  await page.clock.install();
  await page.route("**/*", route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: "text/html", body: "<main></main>" }) : route.abort());
  await page.goto("https://studio.invalid/home");
  const result = mode === "local"
    ? { ...analysis, linkedRepo: { ...analysis.linkedRepo, installationId: undefined, githubRepoId: undefined } }
    : analysis;
  await page.evaluate(data => { Object.assign(window, data); }, { mode, analysis: result });
  await page.addScriptTag({ content: script });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Start").click();
  if (mode === "local") await page.getByRole("textbox").fill("https://github.com/" + fullName);
  await page.getByText(fullName).waitFor();
  return { page, button };
}

test("Canvas picture status follows the retained local or cloud save", async suite => {
  for (const storage of ["local", "local full", "cloud with full cache"]) await suite.test(storage, async t => {
    const cloud = storage.startsWith("cloud");
    const full = storage.includes("full");
    const { page, button } = await open(cloud ? "saving" : "local");
    t.after(() => page.close());
    if (full) await page.evaluate(() => {
      const store = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("studio-os:canvas-v3:") && value.includes('"current-screen"')) {
          throw new DOMException("Quota", "QuotaExceededError");
        }
        store.call(this, key, value);
      };
    });
    await button("Continue").click();
    if (cloud) {
      await page.waitForFunction("window.opened.length === 1");
      assert.deepEqual(await page.evaluate("window.savedPictures"), ["/"]);
      assert.equal(await page.evaluate(() => localStorage.getItem("studio-os:canvas-v3:private-shop")), null);
      return;
    }
    await button("Open the canvas").waitFor();
    const pictures = await page.evaluate(() => {
      const canvas = JSON.parse(localStorage.getItem("studio-os:canvas-v3:private-shop")!);
      return canvas.items.filter((item: { referenceKind?: string }) => item.referenceKind === "current-screen").length;
    });
    assert.equal(pictures, full ? 0 : 1);
    assert.deepEqual(await page.evaluate("window.writes"), []);
    assert.equal(await page.getByRole("dialog").locator("img").count(), pictures);
    if (full) assert.match(await page.locator("body").innerText(), /browser.*space.*picture.*free up space/i);
    await button("Open the canvas").click();
    assert.equal(await page.evaluate("window.opened.length"), 1);
  });
});

test("Saving an import has a deadline without duplicating an uncertain write", async suite => {
  async function save(pause: string) {
    const { page, button } = await open("saving");
    await page.evaluate(stage => { Object.assign(window, { pause: stage }); }, pause);
    await button("Continue").click();
    if (pause) await page.waitForFunction("!!window.release");
    return { page, button };
  }

  await suite.test("a prompt save uploads the image and opens the project once", async t => {
    const { page } = await save("");
    t.after(() => page.close());
    await page.waitForFunction("window.opened.length === 1");
    assert.equal(await page.evaluate('window.calls("assets:register")'), 1);
    assert.equal(await page.evaluate('window.calls("projects:saveCanvas")'), 1);
  });

  await suite.test("a stalled sign-in can be retried before any project write", async t => {
    const { page, button } = await save("users:storeCurrent");
    t.after(() => page.close());
    await page.clock.fastForward(65_000);
    assert.match(await page.locator("body").innerText(), /check your connection and try again/i);
    await button("Try again").click();
    await page.waitForFunction("window.opened.length === 1");
    await page.evaluate("window.release()");
    await page.clock.runFor(250);
    assert.equal(await page.evaluate('window.calls("users:storeCurrent")'), 2);
    assert.equal(await page.evaluate('window.calls("projects:upsertBySlug")'), 1);
    assert.equal(await page.evaluate("window.opened.length"), 1);
  });

  for (const stage of ["projects:upsertBySlug", "projects:saveCanvas"]) await suite.test("recheck the same save at " + stage, async t => {
    const { page, button } = await save(stage);
    t.after(() => page.close());
    await page.clock.fastForward(65_000);
    assert.match(await page.locator("body").innerText(), /check your connection and try again/i);
    await button("Try again").click();
    await page.clock.fastForward(65_000);
    assert(await button("Try again").isVisible());
    await page.evaluate("window.release()");
    await button("Open the canvas").waitFor();
    assert.deepEqual(await page.evaluate("window.opened"), []);
    assert.equal(await page.evaluate('window.calls("projects:upsertBySlug")'), 1);
    assert.equal(await page.evaluate('window.calls("projects:saveCanvas")'), 1);
    assert.deepEqual(await page.evaluate("window.analyzed"), [fullName]);
    await button("Open the canvas").click();
    assert.equal(await page.evaluate("window.opened.length"), 1);
  });

  for (const leave of ["Exit", "switch"]) await suite.test("a late project response after " + leave + " cannot open or save", async t => {
    const { page, button } = await save("projects:upsertBySlug");
    t.after(() => page.close());
    await page.clock.fastForward(65_000);
    assert(await button("Try again").isVisible());
    if (leave === "Exit") await button("Exit").click();
    else await page.evaluate('window.show("B")');
    await page.evaluate("window.release()");
    await page.clock.runFor(250);
    assert.deepEqual(await page.evaluate("window.opened"), []);
    assert.equal(await page.evaluate('window.calls("projects:saveCanvas")'), 0);
    assert.deepEqual(await page.evaluate("window.deleted"), ["project-a"]);
  });

  await suite.test("a stalled picture upload gives a truthful fallback without a late upload", async t => {
    const { page, button } = await save("assets:generateUploadUrl");
    t.after(() => page.close());
    await page.clock.fastForward(65_000);
    await button("Open the canvas").waitFor();
    assert.match(await page.locator("body").innerText(), /couldn’t get page pictures/i);
    await page.evaluate("window.release()");
    await page.clock.runFor(250);
    assert.equal(await page.evaluate("window.posts"), 0);
    assert.equal(await page.evaluate('window.calls("projects:saveCanvas")'), 1);
    assert.deepEqual(await page.evaluate("window.opened"), []);
  });

  await suite.test("Cancel during a stalled picture upload cleans up before the response", async t => {
    const { page, button } = await save("assets:generateUploadUrl");
    t.after(() => page.close());
    await button("Cancel").click();
    await page.clock.runFor(250);
    assert.deepEqual(await page.evaluate("window.deleted"), ["project-a"]);
    await page.evaluate("window.release()");
    await page.clock.runFor(250);
    assert.equal(await page.evaluate("window.posts"), 0);
    assert.equal(await page.evaluate('window.calls("projects:saveCanvas")'), 0);
    assert.deepEqual(await page.evaluate("window.opened"), []);
  });
});

test("A partial GitHub file list is explained before opening even with a good picture", async suite => {
  for (const stage of ["incomplete", "incomplete-no-details"]) await suite.test(stage, async t => {
    const { page, button } = await open("saving");
    t.after(() => page.close());
    await page.evaluate(stage => { Object.assign(window, { pause: stage }); }, stage);
    await button("Continue").click();
    await page.waitForFunction("!!window.savedPictures");
    await page.clock.runFor(250);
    assert.deepEqual(await page.evaluate("window.opened"), []);
    const text = await page.locator("body").innerText();
    assert.match(text, /GitHub.*pages.*folder/i);
    assert.doesNotMatch(text, /recursive|truncated|routes|rootPath/i);
    await button("Open the canvas").click();
    assert.equal(await page.evaluate("window.opened.length"), 1);
    assert.equal(await page.evaluate('window.calls("projects:saveCanvas")'), 1);
  });
});

test("Picture failures preserve completed uploads and explain missing pages before opening", async suite => {
  for (const mode of ["missing", "partial", "partial-timeout", "partial-post"]) await suite.test(mode, async t => {
    const { page, button } = await open("saving");
    t.after(() => page.close());
    await page.evaluate(stage => { Object.assign(window, { pause: stage }); }, mode);
    await button("Continue").click();
    const stalled = mode === "partial-timeout" || mode === "partial-post";
    if (stalled) {
      await page.waitForFunction('!!window.release && window.calls("assets:register") === 1');
      await page.clock.fastForward(65_000);
    }
    await page.waitForFunction("!!window.savedPictures");
    await page.clock.runFor(250);
    const saved = await page.evaluate<string[]>("window.savedPictures");
    assert.equal(saved.length, mode === "missing" ? 0 : 1);
    assert.deepEqual(await page.evaluate("window.opened"), []);
    assert(await button("Open the canvas").isVisible());
    const text = await page.locator("body").innerText();
    if (!saved.length) assert.match(text, /couldn’t get page pictures/i);
    else assert.match(text, /saved 1 of 2 page pictures/i);
    if (stalled) {
      await page.evaluate("window.release()");
      await page.clock.runFor(250);
      assert.equal(await page.evaluate("window.posts"), mode === "partial-timeout" ? 1 : 2);
      assert.equal(await page.evaluate('window.calls("assets:register")'), 1);
      assert.equal(await page.evaluate('window.calls("projects:saveCanvas")'), 1);
    }
    await button("Open the canvas").click();
    assert.equal(await page.evaluate("window.opened.length"), 1);
  });
});

const runs = {
  key: "k".repeat(64), allowed: "no", repo: fullName, root: "", commit: "a".repeat(40), prepare: [],
  install: "npm ci --ignore-scripts", workspaces: [], sharedFiles: [], omitted: [], skipped: [], next: true,
};
const screen = (route: string, more = {}) => ({ id: route, file: `app${route}/page.tsx`, name: "default", route, props: [], ...more });
const part = { id: "card", file: "components/Card.tsx", name: "Card", props: [] };
const fromServer = { problem: "Its content comes from your server." };
const listed = (candidates: object[], requestedPage: string | null = "/") => [200, { ...runs, candidates, requestedPage, more: false }];
const editor = (more: Record<string, string>) =>
  "/canvas?" + new URLSearchParams({ project: "private-shop", edit: new URLSearchParams({ projectId: "project-a", ...more }).toString() });
const at = (route: string) => editor({ route, canvas: "private-shop", screen: route });
const line = /runs a private copy of your code\. Your GitHub stays as it is\./;

test("An import ends on what the editor can open, and runs nothing before a press", async suite => {
  async function imported(opens: unknown, pause = "") {
    const { page, button } = await open("saving");
    const routes = [...analysis.routes, { ...analysis.routes[0], path: "/orders" }];
    await page.evaluate(given => { Object.assign(window, given); }, { opens, pause, ...(pause === "sign-in" && { analysis: { ...analysis, routes } }) });
    await page.evaluate('window.show("A")');
    await button("Continue").click();
    return { page, button, card: page.getByRole("dialog"), opened: () => page.evaluate<string[]>("window.opened"),
      asked: () => page.evaluate<{ action: string }[]>("window.asked") };
  }

  for (const [what, opens, says, press, leads, yes] of [
    ["the home page", listed([screen("/"), part]), line, "Open my app", at("/"), true],
    ["the first page that needs no server", listed([screen("/", fromServer), screen("/menu"), part]),
      /Home gets its content from your server, so it opens at Menu\.$/m, "Open my app", at("/menu"), true],
    ["the page a home page sends people to", listed([screen("/", { problem: "It only sends people on to another page." }), screen("/menu")]),
      /Home sends visitors to another page, so it opens at Menu\./, "Open my app", at("/menu"), true],
    ["an app with no home page", listed([screen("/menu")], null), /^It opens at Menu\.$/m, "Open my app", at("/menu"), true],
    ["the parts, when every page needs the server", listed([screen("/", fromServer), part]),
      /get their content from your server.*You can open the parts they are made of\./, "Choose a part", editor({ canvas: "private-shop" }), false],
    ["an app the editor already may run", [200, { ...listed([screen("/")])[1] as object, allowed: "yes" }], undefined, "Open my app", at("/"), false],
    ["an app nobody could check", [503, { error: "GitHub is unavailable" }], undefined, "Open my app", at("/"), false],
  ] as const) await suite.test(what, async t => {
    const { page, button, card, opened, asked } = await imported(opens);
    t.after(() => page.close());
    await button(press).waitFor();
    await card.getByRole("heading", { name: "Private Shop", exact: true }).waitFor();
    const text = await card.innerText();
    if (says) assert.match(text, says);
    assert.equal(line.test(text), yes, "the line stands beside a button that says yes, and nowhere else");
    assert.equal(await card.getByText("What runs", { exact: true }).count(), yes ? 1 : 0);
    assert.deepEqual(await asked(), [{ action: "catalog", route: "/", projectId: "project-a" }]);
    assert.deepEqual(await opened(), []);
    await button(press).click();
    await page.waitForFunction("window.opened.length === 1");
    assert.deepEqual(await opened(), [leads]);
    assert.deepEqual((await asked()).slice(1), yes ? [{ action: "allow", projectId: "project-a", runs: runs.key }] : []);
  });

  for (const [status, error, why] of [
    [422, "Studio can’t read this app’s pnpm-lock.yaml.", /This app’s pnpm-lock\.yaml is out of date/],
    [413, "Too many app files", /./],
  ] as const) await suite.test("the exact reason, when the app itself can’t open · " + status, async t => {
    const { page, button, card, opened, asked } = await imported([status, { error }]);
    t.after(() => page.close());
    await card.getByRole("heading", { name: "Studio can’t open Private Shop yet" }).waitFor();
    assert.match(await card.getByRole("status").innerText(), why);
    assert.equal(await button("Open my app").count(), 0);
    await button("Open the canvas").click();
    await page.waitForFunction("window.opened.length === 1");
    assert.match((await opened())[0], /^\/canvas\?project=private-shop(?!.*edit)/);
    assert.equal((await asked()).length, 1);
  });

  await suite.test("the canvas stays one press away, and that press is no yes", async t => {
    const { page, button, opened, asked } = await imported(listed([screen("/")]));
    t.after(() => page.close());
    await button("Open the canvas instead").click();
    await page.waitForFunction("window.opened.length === 1");
    assert.doesNotMatch((await opened())[0], /edit=/);
    assert.deepEqual((await asked()).map(it => it.action), ["catalog"]);
  });

  await suite.test("a check that never answers stops holding the button back", async t => {
    const { page, button, card, opened } = await imported("silence");
    t.after(() => page.close());
    await page.waitForFunction("!!window.release");
    await page.clock.fastForward(65_000);
    await button("Open my app").waitFor();
    assert.doesNotMatch(await card.innerText(), line);
    await page.evaluate("window.release()");
    await page.clock.runFor(250);
    assert.deepEqual(await opened(), []);
  });

  for (const leave of ["Exit", "Cancel"]) await suite.test(leave + " during the check opens nothing", async t => {
    const { page, button, opened } = await imported("silence");
    t.after(() => page.close());
    await page.waitForFunction("!!window.release && !!window.savedPictures");
    await button(leave).click();
    await page.evaluate("window.release()");
    await page.clock.runFor(250);
    assert.deepEqual(await opened(), []);
    assert.equal(await button("Open my app").count(), 0);
  });

  for (const [pause, says] of [
    ["incomplete", /GitHub only sent part of the file list\. Some pages may be missing\./],
    ["partial", /Studio saved 1 of 2 page pictures\./],
    ["sign-in", /Studio opens pages signed out\. \/orders needs sign-in\.$/m],
  ] as const) await suite.test("what went wrong on the way stands above the button · " + pause, async t => {
    const { page, button, card } = await imported(listed([screen("/")]), pause);
    t.after(() => page.close());
    await button("Open my app").waitFor();
    const text = await card.innerText();
    assert.match(text, says);
    assert.match(text, line);
    assert(text.search(says) < text.search(line), "what the press allows stays next to the button");
    assert.doesNotMatch(text, /Edit in Studio/, "the card leads there by itself");
  });

  await suite.test("a second try starts its own wait, with the same picture", async t => {
    const { page, button, card } = await imported(listed([screen("/")]));
    t.after(() => page.close());
    const picture = await card.locator("img").getAttribute("src");
    await page.evaluate('window.check = "wait"');
    await button("Open my app").click();
    await page.getByText("Opening Home…").waitFor();
    await page.clock.fastForward(16_000);
    await button("Try again").click();
    await page.getByText("Opening Home…", { exact: true }).waitFor();
    await page.clock.runFor(250);
    assert.equal(await card.getByRole("status").innerText(), "Opening Home…");
    assert.equal(await card.locator("img").getAttribute("src"), picture);
  });

  for (const how of ["failed", "was left"]) await suite.test("a way in that " + how + " lends nothing to another project’s", async t => {
    const { page, button } = await imported(listed([screen("/")]));
    t.after(() => page.close());
    await page.evaluate('window.check = "wait"');
    await button("Open my app").click();
    await page.getByText("Opening Home…").waitFor();
    await page.clock.fastForward(how === "failed" ? 16_000 : 14_000);
    if (how === "failed") await button("Try again").waitFor();
    else {
      await page.keyboard.press("Escape");
      await button("Start").waitFor();
      await page.clock.fastForward(5_000);
    }
    await page.evaluate('window.arrive("projectId=project-b&route=/")');
    const next = page.locator("section");
    await next.getByText("Opening Home…", { exact: true }).waitFor();
    await page.clock.runFor(250);
    assert.equal(await next.getByRole("status").innerText(), "Opening Home…");
    assert.equal(await next.locator("img").count(), 0, "never a picture of somebody else’s page");
  });

  await suite.test("the cover keeps the picture, and goes away when the project is gone", async t => {
    const { page, button, card, opened } = await imported(listed([screen("/")]));
    t.after(() => page.close());
    const picture = await card.locator("img").getAttribute("src");
    await page.evaluate('window.check = "wait"');
    await button("Open my app").click();
    await page.getByText("Opening Home…").waitFor();
    assert.equal(await card.locator("img").getAttribute("src"), picture);
    assert.equal(await button("Exit").count(), 0, "nothing under the cover takes focus");
    await page.evaluate('window.removeProjectBackups("A", "project-a"); window.completeOpen()');
    assert.match(await page.getByRole("alert").innerText(), /project is no longer available.*exit/i);
    assert.equal(await page.getByText("Opening Home…").count(), 0);
    assert.deepEqual(await opened(), []);
  });
});

test("Back while filtering a folder never sends its files for analysis", async t => {
  const { page, button } = await open("folder");
  t.after(() => page.close());
  await button("Upload a folder").click();
  await page.evaluate(`{
    const input = document.querySelector("input[type=file]");
    const file = new File(["{}"], "package.json");
    Object.defineProperty(file, "webkitRelativePath", { value: "private-folder/package.json" });
    file.text = () => new Promise(resolve => window.finishRead = () => resolve("{}"));
    Object.defineProperty(input, "files", { value: [file] });
    input.dispatchEvent(new Event("change", { bubbles:true }));
  }`);
  await page.waitForFunction("!!window.finishRead");
  await page.getByRole("button", { name: /Back to repos/ }).click();
  await page.evaluate("window.finishRead()");
  await page.clock.runFor(250);
  assert.deepEqual(await page.evaluate("window.analyzed"), []);
  assert.deepEqual(await page.evaluate("window.writes"), []);
  assert(await button("Upload a folder").isVisible());
});

async function blank() {
  const { page, button } = await open("blank");
  await button("Start blank").click();
  await page.getByLabel("Project name").fill("Private plans");
  await page.getByLabel("Brief").fill("Private brief");
  await button("Create").click();
  await page.waitForFunction("!!window.completeStore");
  return { page, button };
}

test("A dropped import reply never starts a second project or a surprise navigation", async suite => {
  for (const result of ["recovered", "unconfirmed"]) await suite.test(result, async t => {
    const { page, button } = await open("saving");
    t.after(() => page.close());
    await page.evaluate(pause => { Object.assign(window, { pause }); }, result);
    await button("Continue").click();
    await page.waitForFunction("window.openChecks === 1");
    await page.clock.runFor(250);
    assert.deepEqual(await page.evaluate("window.opened"), []);
    assert.equal(await button("Try again").count(), 0);
    if (result === "recovered") {
      await button("Open the canvas").click();
      await page.waitForFunction("window.opened.length === 1");
      assert.equal(await page.evaluate("window.openChecks"), 2);
    } else {
      assert.match(await page.getByRole("alert").innerText(), /couldn’t confirm the save.*check projects before importing another copy/i);
      assert.equal(await button("Open the canvas").count(), 0);
      await button("Exit").click();
    }
    assert.equal(await page.evaluate('window.calls("projects:upsertBySlug")'), 1);
  });
});

test("Open from an already connected repo stays with the project the person picked", async suite => {
  async function connected(local = false) {
    const { page, button } = await open(local ? "local" : "saving");
    await page.evaluate(({ local, fullName }) => {
      const card = { name: "Original shop", linkedRepoKey: fullName, createdAt: new Date().toISOString() };
      if (local) {
        localStorage.setItem("studio-os:projects", JSON.stringify([{ ...card, id: "shop", localId: "card-a" }]));
        window.dispatchEvent(new StorageEvent("storage", { key: "studio-os:projects" }));
      } else {
        Object.assign(window, { projects: [{ ...card, slug: "shop", _id: "project-a", ownerId: "A" }] });
      }
    }, { local, fullName });
    if (!local) await page.evaluate('window.show("A")');
    await page.getByText("Connected", { exact: true }).waitFor();
    await button("Continue").click();
    await page.getByRole("heading", { name: "This repo is already connected" }).waitFor();
    return { page, button, row: page.getByRole("button", { name: /Original shop/ }) };
  }

  for (const local of [false, true]) {
    for (const change of ["replaced", "deleted", "renamed", ...(local ? [] : ["other owner"])]) {
      await suite.test((local ? "browser" : "cloud") + " project " + change, async t => {
        const { page, row } = await connected(local);
        t.after(() => page.close());
        if (local) {
          await page.evaluate(change => {
            const key = "studio-os:projects";
            const [card] = JSON.parse(localStorage.getItem(key)!);
            // Same slug and clock reading, different browser card.
            if (change === "replaced") card.localId = "card-b";
            if (change === "renamed") card.name = "Renamed shop";
            localStorage.setItem(key, JSON.stringify(change === "deleted" ? [] : [card]));
            window.dispatchEvent(new StorageEvent("storage", { key }));
          }, change);
        } else {
          await page.evaluate(change => { Object.assign(window, { check: change }); }, change);
        }
        const before = await page.evaluate(() => JSON.stringify(localStorage));
        await row.click();
        await page.clock.runFor(250);
        assert.deepEqual(await page.evaluate("window.opened"), change === "renamed" ? ["/canvas?project=shop"] : []);
        assert.equal(await page.evaluate("window.openChecks"), local ? 0 : 1);
        assert.deepEqual(await page.evaluate("window.writes"), []);
        assert.deepEqual(await page.evaluate("window.analyzed"), []);
        assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), before);
        if (change !== "renamed") assert.match(await page.getByRole("alert").innerText(), /no longer available.*exit/i);
      });
    }
  }

  for (const leave of ["Back to repos", "Exit", "switch", "timeout", "deletion", "replacement"]) await suite.test("late check after " + leave, async t => {
    const { page, button, row } = await connected();
    t.after(() => page.close());
    await page.evaluate('window.check = "wait"');
    await row.click();
    assert.deepEqual(await page.evaluate("window.opened"), []);
    assert(await row.isDisabled());
    if (leave === "switch") await page.evaluate('window.show("B")');
    else if (leave === "deletion") await page.evaluate('window.removeProjectBackups("A", "project-a")');
    else if (leave === "replacement") await page.evaluate(`
      window.projects = [{ ...window.projects[0], _id: "project-b" }];
      window.show("A");
    `);
    else if (leave === "timeout") {
      await page.clock.fastForward(16_000);
      assert.match(await page.getByRole("alert").innerText(), /check your connection and try again/i);
      assert(await row.isEnabled());
    } else if (leave === "Exit") await button("Exit").click();
    else await page.getByRole("button", { name: /Back to repos/ }).click();
    await page.evaluate("window.completeOpen()");
    await page.clock.runFor(250);
    assert.deepEqual(await page.evaluate("window.opened"), []);
    if (leave === "deletion" || leave === "replacement") {
      assert.match(await page.getByRole("alert").innerText(), /no longer available.*exit/i);
    }
    if (leave === "timeout") {
      await page.evaluate('window.check = "current"');
      await row.click();
      await page.waitForFunction("window.opened.length === 1");
      assert.equal(await page.evaluate("window.openChecks"), 2);
    }
    assert.deepEqual(await page.evaluate("window.writes"), []);
  });
});

test("A delayed Open checks the original project ID before changing cards or navigating", async suite => {
  for (const kind of ["blank", "import"]) {
    async function ready() {
      const { page, button } = kind === "blank" ? await blank() : await open("saving");
      if (kind === "blank") {
        await page.evaluate('window.completeStore("A")');
        await page.waitForFunction("!!window.completeBlank");
      } else {
        await page.evaluate('window.pause = "projects:upsertBySlug"');
        await button("Continue").click();
        await page.waitForFunction("!!window.release");
      }
      await page.clock.fastForward(65_000);
      await page.evaluate(kind === "blank" ? "window.completeBlank()" : "window.release()");
      const show = button(kind === "blank" ? "Open project" : "Open the canvas");
      await show.waitFor();
      return { page, button, show };
    }

    for (const change of ["deleted", "replaced", "other owner"]) await suite.test(kind + " project " + change, async t => {
      const { page, show } = await ready();
      t.after(() => page.close());
      const before = await page.evaluate(() => JSON.stringify(localStorage));
      await page.evaluate(mode => { Object.assign(window, { check: mode }); }, change);
      await show.click();
      await page.clock.runFor(250);
      await page.getByRole("alert").waitFor();
      assert.deepEqual(await page.evaluate("window.opened"), []);
      assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), before);
      assert.match(await page.locator("body").innerText(), /project is no longer available.*exit/i);
      assert.equal(await page.evaluate('window.calls("projects:upsertBySlug")'), 1);
    });

    for (const change of ["deletion marker", "card removed", "replacement", "renamed"]) {
      await suite.test(kind + " card during delayed Open · " + change, async t => {
        const { page, show } = await ready();
        t.after(() => page.close());
        const slug = kind === "blank" ? "private-plans" : "private-shop";
        await page.evaluate(id => {
          Object.assign(window, { check: "wait", projects: [{ slug: id, _id: "project-a", ownerId: "A", name: "Original" }] });
        }, slug);
        await page.evaluate('window.show("A")');
        await show.click();
        await page.waitForFunction("!!window.completeOpen");
        if (change === "deletion marker") await page.evaluate('window.removeProjectBackups("A", "project-a")');
        else {
          if (change === "card removed") await page.evaluate("window.projects = []");
          else await page.evaluate(change === "replacement"
            ? 'window.projects = [{ ...window.projects[0], _id: "project-b" }]'
            : 'window.projects = [{ ...window.projects[0], name: "Renamed project" }]');
          await page.evaluate('window.show("A")');
        }
        const before = await page.evaluate(() => JSON.stringify(localStorage));
        await page.evaluate("window.completeOpen()");
        await page.clock.runFor(250);
        // Advancing the page clock doesn't flush React's scheduled render.
        // Check the outcome before asserting that nothing else changed.
        if (change === "renamed") {
          await page.waitForFunction("window.opened.length > 0");
          assert.equal(await page.evaluate("window.opened.length"), 1);
        } else {
          await page.getByRole("alert").waitFor();
          assert.deepEqual(await page.evaluate("window.opened"), []);
          assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), before);
          assert.match(await page.locator("body").innerText(), /project is no longer available.*exit/i);
        }
        assert.equal(await page.evaluate('window.calls("projects:upsertBySlug")'), 1);
      });
    }

    for (const leave of ["Exit", "switch", "timeout"]) await suite.test(kind + " open check after " + leave, async t => {
      const { page, button, show } = await ready();
      t.after(() => page.close());
      await page.evaluate('window.check = "wait"');
      await show.click();
      assert.deepEqual(await page.evaluate("window.opened"), []);
      assert(await button("Checking…").isDisabled());
      if (leave === "Exit") await button("Exit").click();
      else if (leave === "switch") await page.evaluate('window.show("B")');
      else {
        await page.clock.fastForward(21_000);
        await page.getByRole(kind === "blank" ? "status" : "alert").filter({ hasText: /check your connection/i }).waitFor();
        assert.match(await page.locator("body").innerText(), /check your connection/i);
      }
      await page.evaluate("window.completeOpen()");
      await page.clock.runFor(250);
      assert.deepEqual(await page.evaluate("window.opened"), []);
      if (leave === "timeout") {
        await page.evaluate('window.check = "current"');
        await button(kind === "blank" ? "Open project" : "Try again").click();
        await page.waitForFunction("window.opened.length === 1");
        assert.equal(await page.evaluate("window.openChecks"), 2);
        assert.equal(await page.evaluate('window.calls("projects:upsertBySlug")'), 1);
        if (kind === "blank") {
          assert.equal(await page.evaluate('window.cards().find(p => p.convexProjectId === "project-a").name'), "Renamed project");
        }
      }
    });
  }
});

test("A project removed before the save reply must not reopen or reappear in the browser", async suite => {
  for (const kind of ["import", "blank"]) await suite.test(kind, async t => {
    const { page, button } = kind === "blank" ? await blank() : await open("saving");
    t.after(() => page.close());
    if (kind === "blank") {
      await page.evaluate('window.completeStore("A")');
      await page.waitForFunction("!!window.completeBlank");
    } else {
      await page.evaluate('window.pause = "projects:saveCanvas"');
      await button("Continue").click();
      await page.waitForFunction("!!window.release");
    }
    await page.evaluate('window.removeProjectBackups("A", "project-a")');
    const before = await page.evaluate(() => JSON.stringify(localStorage));
    await page.evaluate(kind === "blank" ? "window.completeBlank()" : "window.release()");
    await page.clock.runFor(250);
    await page.getByRole("alert").waitFor();
    assert.deepEqual(await page.evaluate("window.opened"), []);
    assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), before);
    assert.match(await page.locator("body").innerText(), /project is no longer available.*exit/i);
    assert.equal(await page.evaluate('window.calls("projects:upsertBySlug")'), 1);
    assert.deepEqual(await page.evaluate("window.deleted"), []);
  });
});

test("A saved browser import cannot open a replacement with the same name and timestamp", async t => {
  const { page, button } = await open("local");
  t.after(() => page.close());
  await button("Continue").click();
  const show = button("Open the canvas");
  await show.waitFor();
  const before = await page.evaluate(() => {
    const key = "studio-os:projects";
    const [card] = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify([{ ...card, localId: "replacement" }]));
    return JSON.stringify(localStorage);
  });
  await show.click();
  await page.clock.runFor(250);
  await page.getByRole("alert").waitFor();
  assert.deepEqual(await page.evaluate("window.opened"), []);
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), before);
  assert.match(await page.locator("body").innerText(), /project is no longer available.*exit/i);
});

test("Blank project saves have a deadline and late replies need an explicit open", async suite => {
  await suite.test("retry a delayed sign-in and ignore the cancelled check", async t => {
    const { page, button } = await blank();
    t.after(() => page.close());
    await page.evaluate("window.oldCheck = window.completeStore");
    await page.clock.fastForward(65_000);
    assert.match(await page.locator("body").innerText(), /check your connection and try again/i);
    assert(await page.getByLabel("Brief").isEditable());
    await button("Create").click();
    await page.waitForFunction("window.oldCheck !== window.completeStore");
    await page.evaluate('window.oldCheck("A"); window.completeStore("A")');
    await page.waitForFunction("!!window.completeBlank");
    await page.evaluate("window.completeBlank()");
    await page.waitForFunction("window.opened.length === 1");
    assert.equal(await page.evaluate("window.blankWrites.length"), 1);
  });

  for (const result of ["success", "failure", "switch", "Exit"]) await suite.test("slow project write before " + result, async t => {
    const { page, button } = await blank();
    t.after(() => page.close());
    await page.evaluate('window.completeStore("A")');
    await page.waitForFunction("!!window.completeBlank");
    await page.clock.fastForward(65_000);
    assert.match(await page.locator("body").innerText(), /check your connection/i);
    assert(await button("Check save").isEnabled());
    assert(await page.getByLabel("Project name").isDisabled());
    assert(await page.getByLabel("Brief").isDisabled());
    if (result === "success") {
      await button("Check save").click();
      await page.clock.fastForward(65_000);
      assert(await button("Check save").isEnabled());
    } else if (result === "switch") await page.evaluate('window.show("B")');
    else if (result === "Exit") await button("Exit").click();
    if (result === "failure") await page.evaluate('window.failBlank("PRIVATE_FAILURE")');
    else await page.evaluate("window.completeBlank()");
    await page.clock.runFor(250);
    assert.deepEqual(await page.evaluate("window.opened"), []);
    assert.equal(await page.evaluate("window.saved"), 0);
    assert.equal(await page.evaluate("window.blankWrites.length"), 1);
    if (result === "success") {
      await button("Open project").click();
      assert.deepEqual(await page.evaluate("window.opened"), ["/canvas?project=private-plans"]);
      assert.equal(await page.evaluate("window.blankWrites.length"), 1);
    } else if (result === "failure") {
      assert(await button("Create").isEnabled());
      assert(await page.getByLabel("Brief").isEditable());
      assert.doesNotMatch(await page.getByRole("alert").innerText(), /PRIVATE_FAILURE/);
    } else assert.equal(await button("Open project").count(), 0);
  });
});

test("the project dialog belongs to the account that opened it", async suite => {
  async function pick(mode: "choose" | "lookup" | "capture") {
    const { page, button } = await open(mode);
    await button("Continue").click();
    if (mode === "lookup") {
      await page.waitForFunction("!!window.completeLookup");
      assert.equal(await page.evaluate("window.lookupOwner"), "A");
    }
    if (mode === "capture") await page.waitForFunction("!!window.completeCapture");
    return { page, button };
  }

  for (const mode of ["choose", "lookup", "capture"] as const) await suite.test(mode + " clears when the owner changes", async t => {
    const { page } = await pick(mode);
    t.after(() => page.close());
    if (mode === "choose") await page.getByRole("heading", { name: "Which app?" }).waitFor();
    if (mode === "lookup") {
      await page.evaluate('window.completeLookup([{slug:"previous",name:"Private listing",_id:"old"}])');
      await page.getByText("Private listing").waitFor();
    }
    await page.evaluate('window.show("B")');
    if (mode === "capture") {
      await page.evaluate("window.completeCapture()");
      await page.clock.runFor(250);
      assert.deepEqual(await page.evaluate("window.writes"), []);
      assert(await page.evaluate("window.capture.aborted"));
    }
    assert.doesNotMatch(await page.locator("body").innerText(), /private|Which app|already connected/i);
    assert.deepEqual(await page.evaluate("window.opened"), []);
  });

  for (const leave of ["Exit", "Back to repos", "unmount", "switch", "timeout"]) await suite.test("late lookup after " + leave, async t => {
    const { page, button } = await pick("lookup");
    t.after(() => page.close());
    if (leave === "unmount") await page.evaluate("window.unmount()");
    else if (leave === "switch") await page.evaluate('window.show("B")');
    else if (leave === "timeout") {
      await page.clock.fastForward(21_000);
      assert.match(await page.locator("body").innerText(), /try again/i);
    } else if (leave === "Back to repos") await page.getByRole("button", { name: /Back to repos/ }).click();
    else await button(leave).click();
    await page.evaluate("window.completeLookup([])");
    await page.clock.runFor(250);
    assert.deepEqual(await page.evaluate("window.analyzed"), []);
    assert.deepEqual(await page.evaluate("window.writes"), []);
  });

  await suite.test("a disconnected client fails before sending its query and offers a safe retry", async t => {
    const { page, button } = await pick("lookup");
    t.after(() => page.close());
    await page.clock.fastForward(21_000);
    await page.evaluate('window.db.query = () => { throw Error("Transport unavailable") }');
    await button("Try again").click();
    await page.getByRole("alert").waitFor();
    assert.match(await page.getByRole("alert").innerText(), /check your connection and try again/i);
    assert.deepEqual(await page.evaluate("window.analyzed"), []);
    assert.deepEqual(await page.evaluate("window.writes"), []);
  });

  await suite.test("retry ignores the first lookup and imports the latest result once", async t => {
    const { page, button } = await pick("lookup");
    t.after(() => page.close());
    await page.evaluate("window.oldLookup = window.completeLookup");
    await page.clock.fastForward(21_000);
    await button("Try again").click();
    await page.waitForFunction("window.oldLookup !== window.completeLookup");
    await page.evaluate("window.oldLookup([])");
    assert.deepEqual(await page.evaluate("window.analyzed"), []);
    await page.evaluate("window.completeLookup([])");
    await page.waitForFunction("!!window.completeCapture");
    assert.deepEqual(await page.evaluate("window.analyzed"), [fullName]);
  });

  await suite.test("an unchanged account passes its original owner through to project creation", async t => {
    const { page } = await pick("capture");
    t.after(() => page.close());
    await page.evaluate("window.completeCapture()");
    await page.waitForFunction("window.writes.length === 2");
    assert.deepEqual(await page.evaluate("window.writes[1]"), { name: "projects:upsertBySlug", owner: "A", expected: "A" });
  });

  for (const leave of ["switch", "Exit", "Back", "unmount"]) await suite.test("late blank sign-in after " + leave, async t => {
    const { page, button } = await blank();
    t.after(() => page.close());
    if (leave === "unmount") await page.evaluate("window.unmount()");
    else if (leave === "switch") await page.evaluate('window.show("B")');
    else if (leave === "Back") await page.getByRole("button", { name: /Back to repos/ }).click();
    else await button("Exit").click();
    await page.evaluate('window.completeStore("A")');
    await page.clock.runFor(250);
    assert.deepEqual(await page.evaluate("window.blankWrites"), []);
    assert.deepEqual(await page.evaluate("window.opened"), []);
  });

  for (const leave of ["switch", "Exit"]) await suite.test("late blank creation after " + leave, async t => {
    const { page, button } = await blank();
    t.after(() => page.close());
    await page.evaluate('window.completeStore("A")');
    await page.waitForFunction("!!window.completeBlank");
    if (leave === "switch") await page.evaluate('window.show("B")');
    else await button("Exit").click();
    await page.evaluate("window.completeBlank()");
    await page.clock.runFor(250);
    assert.deepEqual(await page.evaluate("window.opened"), []);
    assert.equal(await page.evaluate("window.saved"), 0);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /private/i);
  });

  await suite.test("blank creation stops if the server already sees a replacement account", async t => {
    const { page } = await blank();
    t.after(() => page.close());
    await page.evaluate('window.completeStore("B")');
    await page.clock.runFor(250);
    assert.deepEqual(await page.evaluate("window.blankWrites"), []);
    assert.match(await page.getByRole("alert").innerText(), /account changed/i);
  });

  await suite.test("blank project collisions retry under the original account and open exactly once", async t => {
    const { page } = await blank();
    t.after(() => page.close());
    await page.evaluate('window.completeStore("A")');
    await page.waitForFunction("!!window.failBlank");
    await page.evaluate('window.failBlank("PROJECT_SLUG_EXISTS")');
    await page.waitForFunction("window.blankWrites.length === 2");
    await page.evaluate("window.completeBlank()");
    await page.waitForFunction("window.opened.length > 0");
    assert.deepEqual(await page.evaluate("window.blankWrites.map(p => p.expectedOwnerId)"), ["A", "A"]);
    assert.deepEqual(await page.evaluate("window.opened"), ["/canvas?project=private-plans-2"]);
  });

  await suite.test("a failed blank project preserves inputs and hides service errors", async t => {
    const { page, button } = await blank();
    t.after(() => page.close());
    await page.evaluate('window.completeStore("A")');
    await page.waitForFunction("!!window.failBlank");
    await page.evaluate('window.failBlank("Server error with PRIVATE_PAYLOAD and stack")');
    const message = await page.getByRole("alert").innerText();
    assert.doesNotMatch(message, /PRIVATE_PAYLOAD|stack|server error/i);
    assert.match(message, /try again/i);
    assert.equal(await page.getByLabel("Brief").inputValue(), "Private brief");
    assert(await button("Create").isEnabled());
  });
});
