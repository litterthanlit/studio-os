/** Offline browser proof. Real project gate, navigation, drawer and panel with mocked Convex and Next router. */
import assert from "node:assert/strict";
import path from "node:path";
import tailwindcss from "@tailwindcss/postcss";
import { build } from "esbuild";
import { NextRequest } from "next/server";
import { chromium } from "playwright";
import postcss from "postcss";
import { resolveChromiumExecutable } from "./lib/component-proof-browser";
import projectRoom from "../app/(dashboard)/projects/[id]/page";
import { proxy } from "../proxy";

const origin = "https://studio.test";
const link = "/canvas?project=my-app&decision=d1";

async function checkRoutes() {
  await assert.rejects(
    projectRoom({
      params: Promise.resolve({ id: "my-app" }),
      searchParams: Promise.resolve({ decision: "d1", ticket: "private" }),
    }),
    (error: { digest: string }) => error.digest.split(";")[2] === link,
  );

  const before = process.env;
  const check = (path: string) => proxy(new NextRequest(origin + path));
  try {
    process.env = { ...before, NODE_ENV: "production", STUDIO_OS_REQUIRE_AUTH: "true", NEXT_PUBLIC_CONVEX_URL: "" };
    for (const path of [link, "/embed/canvas?project=my-app"]) {
      assert.equal((await check(path)).status, 307);
    }
    process.env.NEXT_PUBLIC_CONVEX_URL = "https://active.convex.cloud";
    const room = await check("/projects/my-app?decision=d1");
    assert.equal(new URL(room.headers.get("location")!).searchParams.get("project"), "my-app");
    assert.equal(new URL(room.headers.get("location")!).searchParams.get("decision"), "d1");
    assert.equal((await check(link + "&code=oauth")).status, 200);
    assert.equal((await check("/embed/canvas?project=my-app&decision=d1")).status, 200);
    for (const path of ["/canvas?project=my-app", link + "&decision=d2", "/embed/canvas/extra", "/home?decision=d1"]) {
      assert.equal(new URL((await check(path)).headers.get("location")!).pathname, "/auth/login");
    }
  } finally {
    process.env = before;
  }
}

async function checkBrowser() {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(), loader: "tsx", contents: `
        import {createRoot} from "react-dom/client";
        import {UnifiedCanvasPage} from "./app/canvas-v1/canvas-client";
        import {readCanvasPreference, writeCanvasPreference} from "./app/canvas-v1/lib/optional-storage";
        import {ComponentProjectGate, ComponentSessionBoundary} from "./app/canvas-v1/components/ComponentProjectGate";
        import {useLiveComponentSession} from "./app/canvas-v1/hooks/useLiveComponentSession";
        import {LiveComponentDrawer} from "./app/canvas-v1/components/LiveComponentDrawer";
        Object.defineProperty(window, "localStorage", { get() { throw new Error("storage denied"); } });
        writeCanvasPreference("comfort", "done");
        if (readCanvasPreference("comfort", "blocked") !== "blocked") throw new Error("Unexpected storage state");
        const root = createRoot(document.querySelector("main"));
        window.Shell = function Shell({initialDecisionId: id, embedConfig: config, projectId: project}) {
          const session = useLiveComponentSession(project, id, config);
          window.session = session;
          return <ComponentProjectGate projectId={project} onClose={session.close}>
            {canonical => session.decisionId ? (
              <ComponentSessionBoundary target={session.decisionId} onClose={session.close}>
                <LiveComponentDrawer {...session} projectId={canonical} embedConfig={config} onClose={session.close} />
              </ComponentSessionBoundary>
            ) : <p>Closed</p>}
          </ComponentProjectGate>;
        }
        window.show = (state, id, seq, project = "my-app", host = "mcp-app") => {
          window.auth = state;
          const config = seq === undefined ? undefined : {host, parentOrigin: location.origin, decisionSeq: seq};
          root.render(<UnifiedCanvasPage initialDecisionId={id} embedConfig={config} projectId={project}/>);
        };
        window.reads = [];
        window.fileReads = [];
        window.fetch = async (path, {body}) => {
          const request = JSON.parse(body);
          if (path === "/api/agent/repo-file") {
            window.fileReads.push(request);
            return Response.json({
              projectId: request.projectId,
              fullName: "owner/repo",
              ref: window.badPin ? "main" : request.ref,
              files: request.paths.slice(0, 8).map(path => ({ path, content: "export const A = 1;" })),
            });
          }
          window.previewFiles = request.files.length;
          return Response.json({ok:true, html:"<p>Preview</p>"});
        };
        window.show("loading", "d1");
      `,
    },
    bundle: true, write: false, jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_CONVEX_URL": '"https://active.convex.cloud"' },
    plugins: [{
      name: "local-session",
      setup(b) {
        b.onResolve({ filter: /^(convex\/react|next\/navigation|@\/lib\/project-store)$/ }, ({ path }) => ({ path, namespace: "mock" }));
        b.onResolve({ filter: /^(\.\/components\/UnifiedCanvasView|@\/lib\/canvas\/canvas-context|@\/lib\/taste\/use-preference-learning)$/ },
          ({ path }) => ({ path, namespace: "mock" }));
        b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
          contents: `
            export const CanvasProvider = ({children}) => children;
            export const PreferenceLearning = () => null;
            export const UnifiedCanvasView = props => window.Shell(props);
            const router = {replace(url) { window.redirected = url; }};
            export const useRouter = () => router;
            export const useConvexAuth = () => ({isLoading: window.auth === "loading", isAuthenticated: window.auth === "signed-in"});
            export const PROJECTS_UPDATED_EVENT = "update";
            export const getProjectById = () => ({convexProjectId: "stale"});
            export function setProjectConvexId() {}
            export function clearProjectConvexId() {}
            const row = { _id: "canonical" };
            const decisions = new Map();
            export function useQuery(ref, args) {
              if (args === "skip") return;
              window.reads.push(args);
              if ("slug" in args) return args.slug === "my-app" ? row : null;
              if (!args.decisionId) return [row];
              if (args.projectId !== "canonical" || args.decisionId === "missing") throw new Error("private");
              if (!decisions.has(args.decisionId)) {
                const sources = Array.from({length: 11}, (_, index) => ({filePath: "src/target" + index + ".tsx"}));
                decisions.set(args.decisionId, {
                  ...args, revision: 5, repoKey: "owner/repo", modulePath: "src/Button.tsx", exportName: "Button",
                  baseSha: "a".repeat(40),
                  inventory: {bindings: [], sourceTargets: sources, componentId: "ui:Button", commitSha: "abc1234", inventoryHash: "hash"},
                });
              }
              return decisions.get(args.decisionId);
            }
            export const useMutation = () => async args => {
              window.saved = args;
              const response = { projectId: args.projectId, decisionId: args.decisionId, revision: 6, private: "secret", ...window.invalid };
              if (window.delay) await new Promise(resolve => window.finish = resolve);
              return response;
            };
          `,
        }));
      },
    }],
  });

  const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
  try {
    // Compile the actual drawer utilities without requiring a Next build.
    const styles = await postcss([tailwindcss()]).process(
      '@import "tailwindcss" source(none); @source "../app/canvas-v1/components/LiveComponentPanel.tsx"; @source "../app/canvas-v1/components/LiveComponentDrawer.tsx";',
      { from: path.resolve("scripts/component-web-resume-proof.css") },
    );
    const page = await browser.newPage();
    page.setDefaultTimeout(4500);
    await page.route("**/*", (route) => route.fulfill({
      contentType: "text/html",
      body: route.request().url() === origin + "/"
        ? `<script>window.saved=[]; addEventListener("message",e=>saved.push(e.data));</script><iframe width="320" height="640" src="${link}&item=keep"></iframe>`
        : "<main></main>",
    }));
    await page.goto(origin);
    const frame = page.frames()[1]!;
    await frame.addStyleTag({ content: styles.css });
    await frame.addScriptTag({ content: bundle.outputFiles[0]!.text });
    await frame.getByText("Checking project access…").waitFor();
    await frame.evaluate('show("signed-out", "d1")');
    await frame.waitForFunction("!!window.redirected");
    const login = new URL(await frame.evaluate("window.redirected") as string, origin);
    assert.equal(login.pathname, "/auth/login");
    assert.equal(login.searchParams.get("next"), link);
    assert.deepEqual(await frame.evaluate("window.reads"), []);

    await frame.evaluate('show("signed-in","d1",undefined,"wrong-account")');
    await frame.getByText("Project unavailable for this account.").waitFor();
    assert.equal(await frame.getByRole("link", { name: "Back to projects" }).getAttribute("href"), "/home");
    await frame.evaluate('show("signed-in","d1",1,"wrong-account")');
    await frame.getByRole("button", { name: "Close" }).waitFor();
    assert.equal(await frame.getByRole("link").count(), 0, "an embedded error never navigates the host");
    await frame.evaluate('show("signed-in","d1")');
    await frame.getByText("rev 5 · d1", {exact: false}).waitFor();
    await frame.getByText("Approve frozen target").waitFor();
    await frame.waitForFunction("previewFiles === 12");
    const drawer = frame.getByRole("complementary", { name: "Live component inspector drawer" });
    for (const tab of [/^All properties/, /^Source & Approval$/, /^Suggested$/]) {
      await drawer.getByRole("button", { name: tab }).click();
      const bounds = await drawer.evaluate((el) => ({
        width: el.clientWidth,
        overflow: el.scrollWidth - el.clientWidth,
      }));
      assert.deepEqual(bounds, { width: 296, overflow: 0 }, `drawer controls fit a 320px host on ${tab}`);
    }
    assert.deepEqual(await frame.evaluate("fileReads.map(r => [r.projectId, r.ref, r.paths.length])"), [
      ["canonical", "a".repeat(40), 8], ["canonical", "a".repeat(40), 4],
    ]);
    await frame.getByText("Close", {exact: true}).click();
    assert.equal(new URL(frame.url()).search, "?project=my-app&item=keep");
    await frame.evaluate('window.badPin = true; session.onDecisionChange("d2")');
    await frame.getByText("rev 5 · d2", {exact: false}).waitFor();
    assert.equal(new URL(frame.url()).searchParams.get("decision"), "d2");

    await frame.getByText("no longer matches the saved repository revision", {exact: false}).waitFor();
    await frame.evaluate('window.badPin = false; show("signed-in","missing",1)');
    await frame.getByText("This component is unavailable", {exact: false}).waitFor();
    await frame.evaluate('show("signed-in","d1",2,"canonical")');
    await frame.getByText("Open in Studio OS to approve", {exact: false}).waitFor();
    assert.equal(await frame.getByText("Approve frozen target").count(), 0);
    await frame.getByText("Close", {exact: true}).click();
    await frame.getByText("Closed", {exact: true}).waitFor();
    await frame.evaluate('show("signed-in","d1",3,"canonical")');
    const save = frame.getByText("Save experiment B", {exact: true});
    await save.click();
    await page.waitForFunction("saved.length === 1");
    assert.equal(await frame.evaluate("saved.host"), "mcp-app");
    for (const invalid of [{ projectId: "other" }, { decisionId: "other" }, { revision: 7 }]) {
      await frame.evaluate(`window.invalid = ${JSON.stringify(invalid)}`);
      await save.click();
      await frame.getByText("Save unconfirmed", {exact: false}).waitFor();
    }

    await frame.evaluate("window.invalid = {}; window.delay = true");
    await save.click();
    await frame.waitForFunction("!!window.finish");
    await frame.evaluate('show("signed-in",null,4,"canonical")');
    await frame.getByText("Closed", {exact: true}).waitFor();
    await frame.evaluate("window.finish()");
    await frame.evaluate('window.delay = false; show("signed-in","d2",5,"canonical","vscode")');
    await save.click();
    await frame.waitForFunction('saved.host === "vscode"');
    assert.deepEqual(await page.evaluate("saved"), [
      { type: "studio-os:component-saved", projectId: "canonical", decisionId: "d1", revision: 6 },
    ]);
  } finally {
    await browser.close();
  }
}

async function main() {
  await checkRoutes();
  await checkBrowser();
  console.log("Web decision routing, login, owner isolation, drawer switches and scoped save notifications passed.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
