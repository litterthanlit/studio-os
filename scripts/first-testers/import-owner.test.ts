/** Account switches during an import must never transfer the target, UI or project. */
import assert from "node:assert/strict";
import { test } from "node:test";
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

async function modal() {
  const fixtures: Record<string, string> = {
    "node:crypto": "export default {}",
    "next/navigation": "export const useRouter = () => ({ push: path => window.opened.push(path) });",
    "next/dynamic": "export default () => () => null;",
    "@/app/canvas-v1/components/AgentConnectPanel": "export const AgentConnectPanel = () => null;",
    "@/components/navigation/logo-mark": "export const LogoMark = () => null;",
    "@/hooks/use-studio-projects": "export const useStudioProjects = () => ({projects:[], loading:window.mode === 'lookup'});",
    "@/lib/repo/analyze-repo": "export const capExtractedCssVars = x => x, analyzeRepoFiles = () => { throw Error('folder') };",
    "@/convex/_generated/api": `export const api = new Proxy({}, {get: (_, table) =>
      new Proxy({}, {get: (_, name) => table + ':' + name})});`,
    "convex/react": `
      export const useConvex = () => window.db;
      export const useQuery = () => window.user;
      export const useMutation = name => args => window.db.mutation(name, args);
    `,
  };
  return (await build({
    stdin: { contents: `
      import {createRoot} from "react-dom/client";
      import {flushSync} from "react-dom";
      import {NewProjectModalProvider, useNewProjectModal} from "./components/new-project-modal";
      const root = createRoot(document.querySelector("main"));
      window.writes = []; window.opened = []; window.analyzed = [];
      window.db = {
        query(name, args) {
          if (name !== "projects:findByLinkedRepo") throw Error("Unexpected query");
          window.lookupOwner = args.expectedOwnerId;
          return new Promise(resolve => { window.completeLookup = resolve });
        },
        async mutation(name, args) {
          window.writes.push({ owner:window.user._id, name, expected:args.expectedOwnerId });
          if (name === "users:storeCurrent") return window.user._id;
          throw Error("End of local fixture");
        },
      };
      // Keep requests resolvable even if the browser has already aborted them.
      window.fetch = async (url, opts) => {
        if (url.endsWith("/status")) return Response.json({configured:true, connected:true});
        if (url.endsWith("/repos")) return Response.json({repos:window.user._id === "A"
          ? [{id:7, installationId:21, private:true, fullName: "${fullName}"}] : []});
        if (url.endsWith("/analyze-repo")) {
          window.analyzed.push(JSON.parse(opts.body).fullName);
          return Response.json(window.mode === "choose"
            ? {analysis:null, appRoots:["private-dashboard", "private-accounts"]}
            : {analysis:window.analysis, appRoots:[""], previewUrl:"https://preview.invalid"});
        }
        if (url.endsWith("/capture-pages")) {
          window.capture = opts.signal;
          return new Promise(resolve => {window.completeCapture = () => resolve(Response.json({pages:[]}))});
        }
        throw Error("Unexpected transport");
      };
      function Open() {
        const {openModal} = useNewProjectModal();
        return <button onClick={openModal}>Start</button>
      }
      window.show = id => {
        window.user = id && {_id:id};
        flushSync(() => root.render(<NewProjectModalProvider><Open/></NewProjectModalProvider>));
      };
      window.unmount = () => root.unmount();
      window.show("A");
    `, resolveDir: process.cwd(), loader: "tsx" }, platform: "browser", jsx: "automatic", bundle: true, minify: true, write: false,
    define: { "process.env.NEXT_PUBLIC_CONVEX_URL": '"https://db.invalid"', "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "modal-services", setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(fixtures, path) ? { path, namespace: "fixture" } : undefined);
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: fixtures[path] }));
    } }],
  })).outputFiles[0].text;
}

test("import belongs to the account that chose the repository", async suite => {
  const code = await modal();
  const browser = await launchBrowser();
  suite.after(() => browser.close());
  async function pick(mode: "choose" | "lookup" | "capture") {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    page.setDefaultTimeout(8_000);
    page.on("pageerror", error => console.error(error.message.slice(0, 100)));
    await page.clock.install();
    await page.route("**/*", route => route.request().isNavigationRequest()
      ? route.fulfill({ contentType: "text/html", body: "<main></main>" }) : route.abort());
    await page.goto("https://studio.invalid/home");
    await page.evaluate(data => { Object.assign(window, data); }, { mode, analysis });
    await page.addScriptTag({ content: code });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Start").click();
    await page.getByText(fullName).waitFor();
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
});
