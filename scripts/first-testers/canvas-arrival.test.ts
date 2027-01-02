/** An address that leads into the editor shows that page coming from the first paint. The canvas never flashes by. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { build } from "esbuild";
import { launchBrowser } from "../editor/browser";

const origin = "https://studio.invalid";
const edit = (projectId: string, more = {}) => new URLSearchParams({ projectId, route: "/", canvas: "shop", screen: "/", ...more }).toString();
let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
let bundle: Promise<Map<string, string>> | undefined;
after(async () => { await browser?.close(); });

async function code() {
  const { outputFiles } = await build({
    outdir: "build/test", bundle: true, write: false, platform: "browser", jsx: "automatic", minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    stdin: { contents: `
      import { createRoot } from "react-dom/client";
      import { flushSync } from "react-dom";
      import { ScreenEditor, ScreenEditorHost } from "./app/canvas-v1/components/ScreenEditor";
      import { CanvasNotice } from "./lib/canvas/canvas-notice";
      const edit = new URLSearchParams(location.search).get("edit") ?? undefined;
      const root = createRoot(document.querySelector("main"));
      // Nothing is known of the project until the canvas says so.
      window.connect = known => flushSync(() => root.render(<ScreenEditorHost canvas="shop" edit={edit}>
        {known?.notice ? <CanvasNotice title={known.notice}><a href="/home">View my projects</a></CanvasNotice>
          : <>{known && <ScreenEditor {...known} />}<button>On the canvas</button>
            <a data-screen-editor data-picture="data:image/gif;base64," data-alone href="/cloud/editor?projectId=a&route=%2F&canvas=shop&screen=%2F">Edit</a></>}
      </ScreenEditorHost>));
      window.connect();
    `, resolveDir: process.cwd(), loader: "tsx" },
    plugins: [{ name: "canvas", setup(builder) {
      builder.onResolve({ filter: /canvas\/canvas-context$/ }, ({ path }) => ({ path, namespace: "canvas" }));
      builder.onLoad({ filter: /.*/, namespace: "canvas" }, () => ({ contents:
        "export const useCanvas = () => ({ savedCanvasLoaded: true, state: { items: [], selection: { selectedItemIds: [] } } })" }));
    } }],
  });
  return new Map(outputFiles.map(file => [file.path.split(".").pop()!, file.text]));
}

/** `loads` is what arrives in the editor's frame. Without it, the editor stays on its way. */
async function arrive(query: string, remembered?: string, loads?: string) {
  browser ??= await launchBrowser();
  const files = await (bundle ??= code());
  const page = await browser.newPage();
  page.setDefaultTimeout(5_000);
  await page.route("**/*", route => {
    const { pathname } = new URL(route.request().url());
    // While the editor's own page is on its way, what covers the wait is the canvas's.
    if (pathname === "/cloud/editor") return loads && route.fulfill({ contentType: "text/html", body: loads });
    return route.fulfill({ contentType: "text/html", body: pathname === "/canvas" ? `<style>${files.get("css")}</style><main></main>` : "" });
  });
  await page.addInitScript(id => {
    let met = false;
    // A single picture of the canvas in between is a flash, so this looks after every change, before the browser can paint.
    new MutationObserver(() => {
      if (document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest("main main, dialog")) met = true;
      else if (met) (window as never as { flashes?: number }).flashes = 1;
    }).observe(document, { childList: true, subtree: true, attributes: true });
    if (id) localStorage.setItem("studio-os:projects", JSON.stringify([{ id: "shop", name: "Flora", createdAt: "2027-01-01", convexProjectId: id }]));
  }, remembered);
  await page.goto(origin + "/canvas?" + new URLSearchParams({ project: "shop", ...(query && { edit: query }) }));
  await page.addScriptTag({ content: files.get("js")! });
  return { page, cover: page.getByText("Opening Home…"), canvas: page.getByRole("button", { name: "On the canvas" }),
    frame: page.locator('iframe[title="Screen editor"]'), flashes: () => page.evaluate(() => (window as never as { flashes?: number }).flashes ?? 0), connect: (known: object) => page.evaluate(it => (window as never as { connect(it: object): void }).connect(it), known) };
}

test("a project this browser remembers opens in the editor without waiting for the canvas", async t => {
  const { page, cover, canvas, frame, flashes, connect } = await arrive(edit("a"), "a");
  t.after(() => page.close());
  await cover.waitFor();
  assert.equal(await cover.count(), 1);
  assert.equal(await frame.getAttribute("src"), "/cloud/editor?" + edit("a"));
  await connect({ settled: false });
  await connect({ projectId: "a", settled: true });
  assert(await cover.isVisible());
  assert.equal(await frame.count(), 1, "the editor that is on its way stays");
  assert.equal(await flashes(), 0, "the canvas never shows in between");
  await page.getByRole("link", { name: "Back to canvas" }).click();
  await canvas.click();
  assert.equal(new URL(page.url()).searchParams.get("edit"), null);
});

test("a project this browser doesn’t know is covered until the canvas finds it", async t => {
  const { page, cover, canvas, frame, flashes, connect } = await arrive(edit("a"));
  t.after(() => page.close());
  await cover.waitFor();
  assert.equal(await frame.count(), 0);
  assert.equal(await page.locator("[inert]").getByText("On the canvas").count(), 1, "nothing under the cover takes focus");
  await connect({ settled: false });
  assert(await cover.isVisible());
  await connect({ projectId: "a", settled: true });
  assert.equal(await frame.getAttribute("src"), "/cloud/editor?" + edit("a"));
  assert.equal(await cover.count(), 1);
  assert.equal(await flashes(), 0, "the canvas never shows in between");
  await page.getByRole("link", { name: "Back to canvas" }).click();
  await canvas.click();
});

for (const [what, known, remembered] of [
  ["whose project isn’t theirs", { settled: true }, undefined],
  ["whose project isn’t theirs any more", { settled: true }, "a"],
  ["whose project has another owner now", { projectId: "b", settled: true }, "a"],
] as const) test("an address " + what + " ends on the canvas", async t => {
  const { page, cover, canvas, frame, connect } = await arrive(edit("a"), remembered);
  t.after(() => page.close());
  await cover.waitFor();
  await connect(known);
  await cover.waitFor({ state: "detached" });
  assert.equal(await frame.count(), 0);
  await canvas.click();
});

for (const remembered of [undefined, "a"]) test("nothing covers the canvas’s reason for not opening a project this browser " + (remembered ? "remembers" : "doesn’t know"), async t => {
  const { page, cover, frame, connect } = await arrive(edit("a"), remembered);
  t.after(() => page.close());
  await cover.waitFor();
  await connect({ notice: "This canvas is private" });
  await cover.waitFor({ state: "detached" });
  assert.equal(await frame.count(), 0);
  assert(await page.getByRole("alert").getByText("This canvas is private").isVisible());
  await page.getByRole("link", { name: "View my projects" }).click();
  await page.waitForURL(origin + "/home");
});

test("an editor the canvas has confirmed stays when the canvas loses sight of the project for a moment", async t => {
  const { page, frame, connect } = await arrive(edit("a"));
  t.after(() => page.close());
  await connect({ projectId: "a", settled: true });
  await frame.waitFor();
  const same = await frame.elementHandle();
  await connect({ settled: true });
  await connect({ projectId: "a", settled: true });
  assert(await same!.evaluate(el => el.isConnected));
});

test("edits made before the canvas said no are kept behind the editor’s lock", async t => {
  const { page, frame, connect } = await arrive(edit("a"), "a");
  t.after(() => page.close());
  await frame.waitFor({ state: "attached" });
  await frame.evaluate(el => {
    const { contentDocument } = el as HTMLIFrameElement;
    for (const name of ["studio:check-close", "studio:lock-draft"]) contentDocument!.addEventListener(name, event => event.preventDefault());
  });
  await connect({ settled: true });
  assert.equal(await frame.count(), 1, "the only copy of an edit stays open");
  assert(await page.locator("dialog").evaluate(el => el.matches(":modal")), "and the canvas stays out of reach");
});

test("the canvas by itself, or the list of pages, has no cover", async t => {
  for (const query of ["", new URLSearchParams({ projectId: "a", canvas: "shop" }).toString()]) {
    const { page, cover, canvas } = await arrive(query);
    t.after(() => page.close());
    await canvas.click();
    assert.equal(await cover.count(), 0);
  }
});

test("the editor shows once it can draw, and anything else that loads in its place shows at once", async t => {
  const { page, cover, frame } = await arrive(edit("a"), "a", '<div data-canvas-theme="light">Its picture isn’t here yet</div>');
  t.after(() => page.close());
  await frame.waitFor({ state: "attached" });
  const inside = (await (await frame.elementHandle())!.contentFrame())!;
  await inside.waitForURL("**/cloud/editor?*");
  await inside.waitForLoadState("load");
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert(await cover.isVisible(), "the picture stays until the editor has one of its own");
  assert(await frame.evaluate(el => el.classList.contains("invisible")));
  await inside.evaluate(() => parent.postMessage("studio:editor", location.origin));
  await cover.waitFor({ state: "detached" });

  const other = await arrive(edit("a"), "a", "<h1>This page could not be found.</h1>");
  t.after(() => other.page.close());
  await other.cover.waitFor({ state: "detached" });
});

test("an app without a picture of another page has the whole window from the press on", async t => {
  const { page, connect } = await arrive("");
  t.after(() => page.close());
  await connect({ projectId: "a", settled: true });
  await page.getByRole("link", { name: "Edit" }).click();
  await page.locator("main[data-whole][data-alone]").waitFor();
  const passed = () => page.locator('iframe[title="Screen editor"]').evaluate(el => ({ ...(el as HTMLElement).dataset }));
  assert.equal((await passed()).alone, "true", "the editor goes on with it");
});
