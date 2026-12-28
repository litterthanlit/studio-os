/** Browser → Studio owner controller → Convex functions → rebuilt Vite component.
 * Only the trusted test fixture is run locally. Identity, GitHub and sandbox are simulated. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildSync } from "esbuild";
import { hostedRequest, hostedSession, type Catalog, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { openComponent } from "../../lib/editor/source/open";
import { testStore } from "../cloud/test-store";
import { evidence, launchBrowser } from "./browser";

function ownerPage() {
  const bundle = buildSync({
    stdin: { contents: `
      import {createRoot} from "react-dom/client";
      import {Workshop} from "./app/cloud/editor/Workshop";
      createRoot(document.getElementById("root")).render(<Workshop query={location.search.slice(1)} post={window.post}/>);
    `, resolveDir: process.cwd(), loader: "tsx" },
    platform: "browser", jsx: "automatic", format: "iife", write: false, bundle: true,
    minify: true, define: { "process.env.NODE_ENV": '"production"' },
    alias: { "@": process.cwd(), "node:crypto": resolve("prototypes/matter-editor/sha256.mjs") },
    outdir: "build/test",
  });
  const asset = (extension: string) => bundle.outputFiles.find(f => f.path.endsWith(extension))!.text;
  const css = ["studio", "rail", "code"].map(file =>
    readFileSync("prototypes/matter-editor/" + file + ".css", "utf8").replace(/@font-face\s*{[^}]*}/, "")).join("\n");
  return { js: asset(".js"), html: `<!doctype html><meta charset="utf-8"><style>${asset(".css")}
    @scope ([data-component-editor]) { ${css} }</style><div id="root"></div>` };
}

async function main() {
  const commit = "a".repeat(40), origin = "https://studio.invalid", root = "web", file = "src/Checkout.jsx";
  const { db, auth, project, projectId } = await testStore(commit, "test/checkout", root);
  const ownerId = await db.run(async ctx => (await ctx.db.get(projectId))!.ownerId);
  const owner = cloudStore(auth as never, project);
  const agent = cloudStore(db as never, { ...project, actingUserId: ownerId });
  const source = Object.fromEntries(["package.json", "package-lock.json", "index.html", file].map(path =>
    [root + "/" + path, readFileSync(join("scripts/cloud/runner/vite", path))]));
  const before = source[root + "/" + file].toString();
  const folder = mkdtempSync(join(tmpdir(), "studio-editor-"));
  const browser = await launchBrowser();
  try {
    mkdirSync(join(folder, "src"));
    symlinkSync(resolve("node_modules"), join(folder, "node_modules"), "dir");
    let tip = commit, builds = 0;
    let during: (() => Promise<void>) | undefined;
    const services: WorkshopServices = {
      store: owner, origin, role: "owner", source: async () => source, head: async () => tip,
      build: async ({ files, repo, commit, rootPath, wanted }) => {
        builds++;
        for (const [path, bytes] of Object.entries(files))
          writeFileSync(join(folder, path.slice(rootPath.length + 1)), bytes);
        await during?.();
        return openComponent({ folder, repo, commit, root: rootPath, ...wanted });
      },
    };
    const send = (body: object, role: "owner" | "agent" = "owner") => hostedSession({
      ...services, role, store: role === "owner" ? owner : agent,
    }, hostedRequest.parse({ projectId, ...body }));
    const entry = { file, name: "default" };
    const catalog = await send({ action: "catalog", words: "checkout" }) as Catalog;
    assert.equal(catalog.candidates.length, 1);
    const build = { action: "build", entry, pin: catalog.candidates[0].pin };
    await assert.rejects(send({ action: "catalog" }, "agent"), /signed-in owner/);
    await assert.rejects(send(build, "agent"), /signed-in owner/);
    await assert.rejects(send({ ...build, pin: "0".repeat(64) }), /component changed/);
    tip = "b".repeat(40);
    await assert.rejects(send(build), /branch moved/);
    tip = commit;
    assert.equal(builds, 0);
    const { html, js } = ownerPage();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(12_000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => {
      if (route.request().url() === origin + "/studio-os-mark.svg")
        return route.fulfill({ path: "public/studio-os-mark.svg" });
      return route.request().url().startsWith(origin + "/cloud/editor?")
        ? route.fulfill({ contentType: "text/html", body: html }) : route.abort();
    });
    await page.exposeFunction("post", (body: object) => send(body));
    await page.goto(origin + "/cloud/editor?" + new URLSearchParams({ projectId, words: "checkout" }));
    await page.addScriptTag({ content: js });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Run & share in Studio").waitFor();
    assert.equal(builds, 0, "Opening the owner link cannot start the sandbox");
    await button("Run & share in Studio").click();
    const title = page.frameLocator(".object iframe").locator("h1");
    await title.waitFor();
    assert.equal(await button("Interact (I)").evaluate(el => getComputedStyle(el).borderTopWidth), "0px");
    const designId = new URL(page.url()).searchParams.get("designId")!;
    assert.equal(designId, await agent.latest(entry));
    assert.equal(builds, 1);
    const box = (await title.boundingBox())!;
    await page.mouse.click(box.x + 12, box.y + box.height / 2);
    await page.getByLabel("Type size value", { exact: true }).fill("30");
    await page.keyboard.press("Enter");
    if (evidence) await page.screenshot({ path: join(evidence, "workshop-editor.png") });
    await button("Keep").click();
    await button("Copy the patch").waitFor();
    assert.equal(await button("Approve").count(), 0);
    const draft = (await owner.draft(designId))!;
    assert.match(draft.change.diff, /fontSize.*30/);
    assert.equal(builds, 2);
    assert.equal(source[root + "/" + file].toString(), before);
    if (evidence) await page.screenshot({ path: join(evidence, "workshop-review.png") });
    const keep = { action: "keep", designId, revision: draft.revision };
    await assert.rejects(send(keep, "agent"), /signed-in owner/);
    for (const action of ["approve", "write"])
      await assert.rejects(send({ action, designId, change: draft.change.id }), /drafts only/);
    await send(keep);
    assert.equal(builds, 2, "Retry reuses the saved draft");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.addScriptTag({ content: js });
    await title.evaluate(async el => {
      for (let i = 0; i < 100; i++) {
        if (getComputedStyle(el).fontSize === "30px") return;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      throw new Error("Missing hand edit after reload");
    });
    assert.equal(builds, 2);
    if (evidence) await page.screenshot({ path: join(evidence, "workshop-phone.png") });
    assert.deepEqual(errors, []);
    await page.close();
    tip = "c".repeat(40);
    await assert.rejects(send(keep), /branch moved/);
    tip = commit;
    const bump = async () => {
      const row = (await agent.read(designId))!;
      assert.ok(await agent.write({ ...row, revision: row.revision + 1 }, row.revision));
    };
    await bump();
    await assert.rejects(send(keep), /design changed/);
    during = bump;
    await assert.rejects(send({ ...keep, revision: keep.revision + 1 }), /REVISION_CONFLICT/);
    during = async () => { tip = "d".repeat(40); };
    await assert.rejects(send(build), /branch moved/);
    assert.equal(await owner.latest(), designId);
    console.log("Hosted owner workshop passed · consent, live edit, rebuilt diff, retry, phone reload, branch and revision conflicts");
  } finally {
    await browser.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
