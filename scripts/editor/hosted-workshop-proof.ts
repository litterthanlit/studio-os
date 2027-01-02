/** Browser → Studio owner controller → Convex functions → rebuilt Vite component.
 * Only the trusted test fixture is run locally. Identity, GitHub and sandbox are simulated. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ownerPage } from "./owner-page";
import { expectSize } from "./owner-browser";
import { hostedRequest, hostedSession, type Catalog, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { openComponent } from "../../lib/editor/source/open";
import { testStore } from "../cloud/test-store";
import { evidence, launchBrowser, selectInArtboard } from "./browser";
import { callsOut, listen } from "./outside";

async function main() {
  const commit = "a".repeat(40), origin = "https://studio.invalid", root = "web", file = "src/Checkout.jsx";
  const { db, auth, project, projectId } = await testStore(commit, "test/checkout", root);
  const ownerId = await db.run(async ctx => (await ctx.db.get(projectId))!.ownerId);
  const owner = cloudStore(auth as never, project);
  const agent = cloudStore(db as never, { ...project, actingUserId: ownerId });
  const source = Object.fromEntries(["package.json", "package-lock.json", "index.html", file].map(path =>
    [root + "/" + path, readFileSync(join("scripts/cloud/runner/vite", path))]));
  const before = source[root + "/" + file].toString();
  const checkout = mkdtempSync(join(tmpdir(), "studio-editor-")), folder = join(checkout, root);
  const browser = await launchBrowser();
  try {
    mkdirSync(join(folder, "src"), { recursive: true });
    symlinkSync(resolve("node_modules"), join(folder, "node_modules"), "dir");
    let tip = commit, builds = 0;
    let during: (() => Promise<void>) | undefined;
    /** What each commit held before the next one was pushed. */
    const past: Record<string, typeof source> = {};
    const push = (next: string) => { past[tip] = { ...source }; tip = next; };
    const services: WorkshopServices = {
      store: owner, origin, role: "owner", source: async link => past[link.baseSha] ?? source, head: async () => tip,
      build: async ({ files, repo, commit, rootPath, wanted }) => {
        builds++;
        for (const [path, bytes] of Object.entries(files)) {
          mkdirSync(dirname(join(checkout, path)), { recursive: true });
          writeFileSync(join(checkout, path), bytes);
        }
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
    // An app with one entry file has one page, so Edit on its screen opens the component that file draws.
    const main = Buffer.from('import { StrictMode } from "react";\nimport { createRoot } from "react-dom/client";\nimport { Theme } from "./Theme";\nimport Checkout from "./Checkout";\ncreateRoot(document.getElementById("root")).render(<StrictMode><Theme><Checkout /></Theme></StrictMode>);');
    const single = await hostedSession({ ...services, store: owner, source: async () => ({ ...source, [root + "/src/main.jsx"]: main, [root + "/src/Theme.jsx"]: Buffer.from("export function Theme({ children }) { return <div>{children}</div>; }") }) },
      hostedRequest.parse({ projectId, action: "catalog", route: "/" })) as Catalog;
    assert.deepEqual(single.candidates.map(c => [c.file, c.route]), [["src/Checkout.jsx", "/"], ["src/Theme.jsx", undefined]]);
    const build = { action: "build", entry, runs: catalog.key };
    await assert.rejects(send({ action: "catalog" }, "agent"), /signed-in owner/);
    await assert.rejects(send(build, "agent"), /signed-in owner/);
    assert.notEqual((await send({ ...build, runs: "0".repeat(64) }) as { catalog: Catalog }).catalog.allowed, "yes", "Only what was shown can run");
    assert.equal(builds, 0);
    const { html, js } = await ownerPage();
    // Keep the artboard from gliding between measuring a part and clicking it.
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(12_000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => {
      if (route.request().url() === origin + "/home") return route.fulfill({ contentType: "text/html", body: "<h1>My projects</h1>" });
      if (route.request().url() === origin + "/studio-os-mark.svg")
        return route.fulfill({ path: "public/studio-os-mark.svg" });
      return route.request().url().startsWith(origin + "/cloud/editor?")
        ? route.fulfill({ contentType: "text/html", body: html }) : route.abort();
    });
    type Input = { action: string; steps?: { path: string[]; value?: unknown }[] };
    let inject: ((action: string, input: Input) => unknown) | undefined;
    await page.exposeFunction("post", (body: Input) => inject?.(body.action, body) ?? send(body));
    const visitPicker = async (params: Record<string, string>) => {
      await page.goto(origin + "/cloud/editor?" + new URLSearchParams({ projectId, ...params }));
      await page.addScriptTag({ content: js });
    };
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const alert = page.getByRole("alert");
    const failures: string[] = [];
    // Neither a token refresh failure nor an unreadable saved page may print raw exceptions.
    inject = () => { throw new Error("const password = fixtureSecret; at /tmp/checkout.tsx:9"); };
    await visitPicker({});
    await button("Retry recent components").waitFor();
    if (!/connection.*try again/i.test(await alert.innerText()) || (await alert.innerText()).includes("fixtureSecret"))
      failures.push("Catalog error showed raw data or missed a recovery step");
    if (!await page.getByText("Couldn’t load your recent components.", { exact: false }).isVisible())
      failures.push("An unavailable catalog hid the reason for retrying saved work");
    await visitPicker({ designId: "unavailable" });
    await button("Retry opening").waitFor();
    if (!/connection.*try again/i.test(await alert.innerText()) || (await alert.innerText()).includes("fixtureSecret"))
      failures.push("Page error showed raw data or missed a recovery step");

    // Explicitly beginning a new design must still work when Recent is down.
    let recent = 0;
    inject = action => {
      if (action === "build") return { catalog: single };
      if (action === "recent") { recent++; throw new Error("Service unavailable"); }
    };
    await visitPicker({ fresh: "1", route: "/" });
    await button("Open my app").or(page.getByRole("heading", { name: "What do you want to edit?" })).waitFor();
    if (recent || !await button("Open my app").isVisible()) failures.push("New design blocked by unavailable saved work");

    // The part a closed page pointed to may no longer be in today's catalog.
    inject = action => action === "build" ? { catalog: { ...single, more: true, candidates: [
      { ...single.candidates[0], problem: "Its content comes from your server.", parts: ["removed"] },
    ] } } : undefined;
    await visitPicker({ route: "/" });
    await alert.waitFor();
    if (!/choose another/i.test(await alert.innerText()) || await page.getByRole("button", { name: /Home/, disabled: false }).count())
      failures.push("Server page offered missing parts");
    inject = undefined;
    await page.getByLabel("Find a page or component").fill("checkout");
    await button("Find").click();
    await page.getByRole("button", { name: /Checkout/ }).waitFor();
    if (await alert.isVisible()) failures.push("The previous page’s error survived a new search");

    // A part that is gone by the time they press Open is chosen again, never tried again.
    await visitPicker({ words: "checkout" });
    await button("Open").waitFor();
    const original = source[root + "/" + file];
    delete source[root + "/" + file];
    await button("Open").click();
    await alert.waitFor();
    source[root + "/" + file] = original;
    if (await button("Try again").count() || !await button("Choose it again").isVisible()) failures.push("Changed component offered a stale build retry");
    else {
      await button("Choose it again").click();
      await page.getByRole("button", { name: /Checkout/ }).waitFor();
    }
    // Someone pushes another script while the question is on screen. It is asked again, and names the newer code.
    await db.run(ctx => ctx.db.patch(projectId, { editorRuns: undefined }));
    await visitPicker({ words: "checkout" });
    await button("Open").waitFor();
    tip = "b".repeat(40);
    source[root + "/vite.config.mjs"] = Buffer.from("export default {};");
    await button("Open").click();
    await page.getByRole("heading", { name: "What runs has changed" }).waitFor();
    if (!await page.getByText("bbbbbbbb", { exact: false }).isVisible()) failures.push("The question named the older commit");
    if (evidence) await page.screenshot({ path: join(evidence, "workshop-newer-permission.png") });
    delete source[root + "/vite.config.mjs"];
    tip = commit;
    assert.equal(builds, 0);
    assert.deepEqual(failures, []);
    console.log("PASS private errors, new designs with no Recent list, missing parts, fresh selection and a second question for another script");
    // The error boundary replaces the whole page, including its canvas bridge.
    await page.setContent('<iframe src="/cloud/editor?projectId=' + projectId + '#editor-error"></iframe>');
    const failed = page.frames().find(frame => frame.parentFrame() === page.mainFrame())!;
    await failed.addScriptTag({ content: js });
    await failed.getByRole("button", { name: "Try again" }).click();
    assert.equal(await failed.locator("body").getAttribute("data-retry"), "refetch", "Retry must request a new page");
    await failed.getByRole("link", { name: "View my projects" }).click();
    await page.waitForURL(origin + "/home");
    await page.goto(origin + "/cloud/editor?" + new URLSearchParams({ projectId, words: "checkout" }));
    await page.addScriptTag({ content: js });
    await button("Open").waitFor();
    await page.getByText("What runs", { exact: true }).click();
    assert.ok(await page.getByText("Pages behind sign-in open signed out.", { exact: false }).isVisible(), "The limits are there to read before anyone runs the app");
    assert.equal(builds, 0, "Opening the owner link cannot start the sandbox");
    await button("Open").click();
    const title = page.frameLocator(".object iframe").locator("h1");
    await title.waitFor();
    const restored = page.getByText("Your saved edits are here. Use Keep to review the code.", { exact: true });
    assert.equal(await restored.count(), 0, "A new page has no restored edits");
    assert.equal(await button("Use the app (I)").evaluate(el => getComputedStyle(el).borderTopWidth), "0px");
    const designId = new URL(page.url()).searchParams.get("designId")!;
    assert.equal(designId, await agent.latest(entry));
    assert.equal(builds, 1);
    await page.locator('.object iframe:not([style*="height: 700px"])').waitFor();
    // Fitting without motion has to finish by itself. Left until the next render, the page jumps from under the pointer.
    const artboard = page.locator(".object iframe");
    const settled = await artboard.boundingBox();
    await page.mouse.move(settled!.x + settled!.width / 2, settled!.y + settled!.height / 2);
    await page.waitForTimeout(400);
    assert.deepEqual(await artboard.boundingBox(), settled, "The artboard moved when the pointer reached it");
    await selectInArtboard(page, title);
    await page.getByLabel("Type size value", { exact: true }).fill("30");
    await page.keyboard.press("Enter");
    await expectSize(title, 30);
    if (evidence) await page.screenshot({ path: join(evidence, "workshop-editor.png") });
    // Drop one greeting in the review dialog only. Its retry must redraw
    // the same sealed result without consuming another sandbox or draft.
    await page.evaluate(() => {
      const drop = new AbortController();
      window.addEventListener("message", event => {
        const preview = document.querySelector<HTMLIFrameElement>('iframe[title="Built with the change"]');
        if (event.data?.studio !== "editable" || event.source !== preview?.contentWindow) return;
        event.stopImmediatePropagation();
        drop.abort();
      }, { capture: true, signal: drop.signal });
    });
    await button("Keep").click();
    await button("Copy for your coding agent").waitFor();
    await button("Retry preview").click({ timeout: 20_000 });
    const rebuilt = page.frameLocator('iframe[title="Built with the change"]').locator("h1");
    await rebuilt.waitFor();
    assert.equal(await rebuilt.evaluate(el => getComputedStyle(el).fontSize), "30px");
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
    await button("Keep").waitFor();
    assert(await restored.isVisible(), "Explain why Keep is back after reloading the saved draft on a phone");
    await title.evaluate(async el => {
      for (let i = 0; i < 100; i++) {
        if (getComputedStyle(el).fontSize === "30px") return;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      throw new Error("Missing hand edit after reload");
    });
    assert.equal(builds, 2);
    if (evidence) await page.screenshot({ path: join(evidence, "workshop-phone.png") });
    tip = "c".repeat(40);
    await send(keep);
    assert.equal(builds, 2, "A push elsewhere in the project leaves the kept draft as good as it was");
    tip = commit;
    const bump = async () => {
      const row = (await agent.read(designId))!;
      assert.ok(await agent.write({ ...row, revision: row.revision + 1 }, row.revision));
    };
    await bump();
    await assert.rejects(send(keep), /design changed/);
    during = bump;
    await assert.rejects(send({ ...keep, revision: keep.revision + 1 }), /REVISION_CONFLICT/);
    during = undefined;
    // Someone pushes to this page. The owner and the agent still have the design, and Studio says what to do.
    const newer = "e".repeat(40);
    push(newer);
    source[root + "/" + file] = Buffer.from(before.replace("Bright, delicate", "Mellow, delicate").replace("export default", "// Moved\nexport default"));
    // The newer code also runs a Vite config, which nobody has agreed to yet.
    const theme = "design/tokens.css";
    source[theme] = Buffer.from(":root { --ink: black }");
    source[root + "/vite.config.mjs"] = Buffer.from('import { readFileSync } from "node:fs";\nconst tokens = readFileSync("../design/tokens.css", "utf8");\nexport default {};');
    assert.equal((await send({ action: "read", designId }, "agent") as { designId: string }).designId, designId);
    await assert.rejects(send({ action: "page", designId, again: true }, "agent"), /signed-in owner/);
    const reload = async () => {
      await page.reload();
      await page.addScriptTag({ content: js });
      await title.waitFor();
    };
    const offer = page.getByText("This page has newer code.", { exact: false });
    await reload();
    await offer.waitFor();
    if (evidence) await page.screenshot({ path: join(evidence, "workshop-newer-phone.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    if (evidence) await page.screenshot({ path: join(evidence, "workshop-newer.png") });
    await button("Dismiss").click();
    assert.equal(await offer.count(), 0);
    await reload();
    await button("Keep").click();
    await page.getByText("Your edits are saved.", { exact: false }).waitFor();
    assert.equal(await restored.count(), 0, "A fast Keep must dismiss the opening hint, even when the code has moved");
    if (evidence) await page.screenshot({ path: join(evidence, "workshop-moved.png") });
    const sent = builds;
    const consent = page.getByRole("dialog", { name: "What runs has changed" });
    await button("Open it again").click();
    await consent.getByText(theme, { exact: true }).waitFor();
    if (evidence) {
      await page.screenshot({ path: join(evidence, "shared-styles.png") });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: join(evidence, "shared-styles-phone.png") });
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await page.keyboard.press("Escape");
    await consent.waitFor({ state: "detached" });
    await page.getByText("Your design and edits are unchanged.", { exact: false }).waitFor();
    assert.equal(builds, sent, "Nothing is sent before the owner agrees");
    await button("Retry opening").click();
    await consent.waitFor();
    // The config changes again while the question is open. The answer was for the older one.
    source[root + "/vite.config.mjs"] = Buffer.concat([source[root + "/vite.config.mjs"], Buffer.from("\n// Again\n")]);
    const answered = consent.getByRole("button", { name: "Update" });
    const old = await answered.elementHandle();
    await answered.click();
    await page.waitForFunction(el => !el!.isConnected, old);
    await consent.waitFor();
    assert.equal(builds, sent, "Another config needs another answer");
    await answered.click();
    await page.frameLocator(".object iframe").getByText("Mellow, delicate", { exact: false }).waitFor();
    assert.equal(builds, sent + 1);
    for (let i = 0; i < 100 && await title.evaluate(el => getComputedStyle(el).fontSize) !== "30px"; i++) await page.waitForTimeout(30);
    assert.equal(await title.evaluate(el => getComputedStyle(el).fontSize), "30px", "The edit moved onto the new code");
    await button("Keep").click();
    await button("Copy for your coding agent").waitFor();
    assert.match((await owner.draft(designId))!.change.diff, /fontSize.*30/);
    assert.equal((await send({ action: "read", designId }, "agent") as { designId: string }).designId, designId);

    // A disconnected tab can still be editing a variant the other tab deleted.
    // A dropped list-item patch is not a successful save, even after a reload.
    const revision = (await owner.read(designId))!.revision;
    const part = (await title.getAttribute("data-studio-part"))!;
    const steps = [{ path: ["variants", "deleted", "edits", part, "style", "fontSize"], value: 52 }];
    await assert.rejects(send({ action: "sync", designId, revision, steps }), /version changed/);
    assert.equal((await owner.read(designId))!.revision, revision);
    const pending = "studio:pending:" + JSON.stringify(["fixture-owner", projectId, designId]);
    const values = JSON.stringify([{ commit: newer, steps }]);
    await page.evaluate(({ pending, values }) => sessionStorage.setItem(pending, values), { pending, values });
    await page.reload();
    await page.addScriptTag({ content: js });
    await page.getByText("Unsaved values").click();
    assert.match(await page.getByRole("alert").innerText(), /deleted[\s\S]*fontSize[\s\S]*52/);
    assert.equal(await page.evaluate(k => sessionStorage.getItem(k), pending), values);
    await title.waitFor();
    console.log("PASS missing variant keeps the pending value available after reload");

    // A component that needs a value, with the one an agent suggested. The owner sees it and can change it.
    const badge = { file: "src/ConfidenceBadge.tsx", name: "ConfidenceBadge" };
    source[root + "/" + badge.file] = Buffer.from(`export function ConfidenceBadge({ confidence, tone = "calm" }: { confidence: number; tone?: "calm" | "loud"; notes?: string[] }) {
  return <span className="confidence-badge" style={{ fontSize: 11, padding: 8, background: tone === "loud" ? "#ffe0b0" : "#dfeee2" }}>{Math.round(confidence * 100)}%</span>;
}
`);
    const link = await send({ action: "open", component: { ...badge, props: { confidence: 0.5 } } }, "agent") as { sessionUrl: string };
    const visit = async (url: string) => { await page.goto(url); await page.addScriptTag({ content: js }); await button("Open").waitFor().catch(async () => assert.fail(await page.locator("body").innerText())); };
    await visit(link.sessionUrl);
    assert.equal(await page.getByText("What runs", { exact: false }).count(), 0, "They said yes to this already, so only the value is left to check");
    if (evidence) await page.screenshot({ path: join(evidence, "suggested-value.png") });
    delete source[theme];
    delete source[root + "/vite.config.mjs"];
    await visit(link.sessionUrl);
    const value = page.getByLabel("confidence");
    assert.equal(await value.inputValue(), "0.5");
    const ran = builds;
    await value.fill("");
    await button("Open").click();
    assert.equal(await value.evaluate(el => (el as HTMLInputElement).validity.valueMissing && el === document.activeElement), true);
    assert.equal(builds, ran, "Nothing runs until the value is there");
    await value.fill("0.85");
    await page.getByText("More values").click();
    await page.getByLabel("notes").fill("[1");
    assert.equal(await page.getByLabel("notes").evaluate(el => (el as HTMLTextAreaElement).checkValidity()), false);
    await page.getByLabel("notes").fill("");
    if (evidence) await page.screenshot({ path: join(evidence, "values.png") });
    if (evidence) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator("fieldset").scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(evidence, "values-phone.png") });
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await button("Open").click();
    const pill = page.frameLocator(".object iframe").locator(".confidence-badge");
    await pill.waitFor();
    assert.equal(await pill.innerText(), "85%");
    const badgeId = new URL(page.url()).searchParams.get("designId")!;
    // The badge moves when the component reports its height.
    await page.locator('.object iframe:not([style*="height: 700px"])').waitFor();
    await selectInArtboard(page, pill);
    const size = page.getByLabel("Type size value", { exact: true });
    await size.fill("40");
    const shown = async (px: string) => { for (let i = 0; i < 100 && await pill.evaluate(el => getComputedStyle(el).fontSize) !== px; i++) await page.waitForTimeout(20); return pill.evaluate(el => getComputedStyle(el).fontSize); };
    assert.equal(await shown("40px"), "40px", "Typing shows at once, before Enter");
    await size.press("Tab");
    assert.equal(await shown("40px"), "40px");
    if (evidence) await page.screenshot({ path: join(evidence, "confidence-badge.png") });
    await button("Keep").click();
    await button("Copy for your coding agent").waitFor();
    assert.match((await owner.draft(badgeId))!.change.diff, /fontSize: 40/);

    // Running it again with the same value goes on with the same design. Another value, or a fresh start, does not.
    const rerun = async (props: object, more = {}) => (await send({ action: "build", entry: badge, props, ...more }) as { designId: string }).designId;
    const sofar = builds;
    assert.equal(await rerun({ confidence: 0.85 }), badgeId);
    assert.equal(builds, sofar, "Nothing moved, so nothing runs");
    assert.ok(await owner.draft(badgeId), "The kept draft is still there");
    assert.match(JSON.stringify(await owner.read(badgeId)), /"fontSize":40/);
    assert.notEqual(await rerun({ confidence: 0.6 }), badgeId);
    assert.notEqual(await rerun({ confidence: 0.85 }, { fresh: true }), badgeId);

    // Values that don't fit are shown as they came, and an icon doesn't have to be filled in.
    source[root + "/src/Row.tsx"] = Buffer.from("import type { Icon } from './icon';\nexport function Row({ size, icon }: { size: number; icon: Icon }) { return <p>{size}{icon ? '!' : ''}</p>; }");
    const odd = await send({ action: "open", component: { file: "src/Row.tsx", name: "Row", props: { size: "big" } } }, "agent") as { sessionUrl: string };
    await visit(odd.sessionUrl);
    assert.equal(await page.getByLabel("size").inputValue(), '"big"');
    assert.equal(await page.getByLabel("icon").evaluate(el => (el as HTMLTextAreaElement).checkValidity()), true);

    // Newer code where the badge is another element. Running it from the list says which edits had no place.
    push("f".repeat(40));
    source[root + "/" + badge.file] = Buffer.from(source[root + "/" + badge.file].toString().replaceAll("span", "strong"));
    source[root + "/prepare.mjs"] = Buffer.from("");
    const manifest = source[root + "/package.json"];
    source[root + "/package.json"] = Buffer.from(JSON.stringify({ ...JSON.parse(manifest.toString()), scripts: { dev: "vite", predev: "node prepare.mjs" } }));
    // Choose from the project, without a component link or a suggested value.
    const chooseBadge = async () => {
      await page.goto(origin + "/cloud/editor?" + new URLSearchParams({ projectId }));
      await page.addScriptTag({ content: js });
      const all = page.getByRole("region", { name: "All components" });
      await all.getByRole("button", { name: /ConfidenceBadge/ }).click();
      await value.fill("0.85");
    };
    await chooseBadge();
    assert.ok(await page.getByText("node prepare.mjs", { exact: false }).isVisible(), "Another script is shown before it runs");
    // The untouched copy made with `fresh` is the latest, so go back to the edited one.
    await db.run(async ctx => { for (const row of await ctx.db.query("editorDesigns").collect()) if (row.designId === badgeId) await ctx.db.patch(row._id, { updatedAt: Date.now() + 1000 }); });
    await button("Open").click();
    await page.getByText("no longer have a place in it", { exact: false }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("designId"), badgeId);
    const savedBadge = (await owner.read(badgeId))!.doc;
    assert.match(JSON.stringify(savedBadge), /"fontSize":40/, "Unmatched hand edits survive a failed rebase");
    const lostValues = page.getByLabel("Edits that no longer fit");
    assert.equal(await lostValues.count(), 1, "The conflict must show the values before asking for a decision");
    const drop = button("Open without these edits");
    assert(await drop.isVisible(), "A picker build must carry the conflict and its confirmation into the editor");
    const lost = await lostValues.inputValue();
    assert.match(lost, /Version A/);
    assert.match(lost, /ConfidenceBadge\.tsx/);
    assert.match(lost, /font-size.*40px/);
    if (evidence) {
      await page.screenshot({ path: join(evidence, "workshop-unmatched.png") });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: join(evidence, "workshop-unmatched-phone.png") });
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      async writeText(text: string) { document.body.dataset.copied = text; },
    } }); });
    await button("Copy values").click();
    assert.equal(await page.locator("body").getAttribute("data-copied"), lost);
    await button("Open it again").click();
    await button("Retry opening").waitFor();
    assert.equal(await lostValues.inputValue(), lost);
    assert.deepEqual((await owner.read(badgeId))!.doc, savedBadge);
    await button("Keep editing").click();
    assert.equal(await shown("40px"), "40px", "An incompatible reopen retains the working preview");
    await chooseBadge();
    await button("Open").click();
    await drop.waitFor();
    assert.equal(await lostValues.inputValue(), lost, "The picker offers the same choice when opening the design again");
    assert.deepEqual((await owner.read(badgeId))!.doc, savedBadge);
    await drop.click();
    await page.frameLocator(".object iframe").locator("strong.confidence-badge").waitFor();
    assert.equal(await shown("11px"), "11px");
    assert.doesNotMatch(JSON.stringify((await owner.read(badgeId))!.doc), /"fontSize":40/);
    console.log("PASS owner copies unmatched values, keeps editing or explicitly opens without them");
    source[root + "/package.json"] = manifest;

    // Another tab saves the very same property between the edit and its first write.
    const strong = page.frameLocator(".object iframe").locator("strong.confidence-badge");
    await page.locator('.object iframe:not([style*="height: 700px"])').waitFor();
    await selectInArtboard(page, strong);
    const race = async (saved: number, local: number) => {
      inject = async (action, input) => {
        if (action === "sync" && input.steps?.length) {
          inject = undefined;
          const path = input.steps[0].path;
          assert.equal(path.at(-1), "fontSize");
          await send({ ...input, saveId: crypto.randomUUID(), steps: [{ path, value: saved }] });
        }
        return send(input);
      };
      await size.fill(String(local));
      await size.press("Enter");
    };
    await race(44, 49);
    await page.getByText(/Another tab saved a different value/).waitFor();
    const review = button("Reload to review");
    assert.ok(await review.isVisible(), "A save conflict needs a way to review both values");
    await Promise.all([page.waitForEvent("load"), review.click()]);
    await page.addScriptTag({ content: js });
    await page.getByText("Unsaved values").click();
    assert.match(await page.getByRole("alert").innerText(), /fontSize[\s\S]*49/);
    assert.equal(await shown("44px"), "44px");
    assert.match(JSON.stringify((await owner.read(badgeId))!.doc), /"fontSize":44/);
    console.log("PASS editor fallback refreshes and leaves the frame, concurrent values can be reviewed");

    // A previous unresolved value can coexist with a second failure. A
    // storage failure must be visible even when the network is down too.
    const unsaved = page.getByText("Unsaved values", { exact: true });
    await unsaved.click();
    await page.locator('.object iframe:not([style*="height: 700px"])').waitFor();
    await selectInArtboard(page, strong);
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      let durable = false;
      Storage.prototype.setItem = function (key, value) {
        if ((this === sessionStorage && key.startsWith("studio:pending:")) ||
            (!durable && this === localStorage && key.startsWith("studio:unsaved:")))
          throw new DOMException("Full", "QuotaExceededError");
        set.call(this, key, value);
      };
      window.addEventListener("restore-storage", () => { durable = true; }, { once: true });
    });
    inject = action => { if (action === "sync") throw new Error("Offline"); };
    await size.fill("47");
    await size.press("Enter");
    await button("Retry saving").waitFor();
    const offline = await page.getByText(/This tab can’t back up edits/).isVisible();
    await page.evaluate(() => { window.dispatchEvent(new Event("restore-storage")); });
    inject = undefined;
    await button("Retry saving").click();
    await button("Retry saving").waitFor({ state: "hidden" });
    await race(53, 55);
    await page.getByText(/Another tab saved|Studio couldn’t save this edit/).waitFor();
    assert.deepEqual({ offline, pending: await unsaved.isVisible(), review: await review.isVisible() },
      { offline: true, pending: true, review: true });
    assert.equal(await page.getByText(/This tab can’t back up edits/).count(), 0, "Restoring only local storage suffices");
    const durable = await page.evaluate(() => Object.entries(localStorage)
      .filter(([name]) => name.startsWith("studio:unsaved:")).map(([, value]) => value).join(""));
    assert.match(durable, /fontSize[\s\S]*49/);
    assert.match(durable, /fontSize[\s\S]*55/);
    await unsaved.click();
    assert.match(await page.getByRole("alert").innerText(), /fontSize[\s\S]*49/);
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await review.isVisible());
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await Promise.all([page.waitForEvent("load"), review.click()]);
    await page.addScriptTag({ content: js });
    await unsaved.click();
    const lostAgain = await page.getByRole("alert").innerText();
    assert.match(lostAgain, /fontSize[\s\S]*49/);
    assert.match(lostAgain, /fontSize[\s\S]*55/);
    assert.equal(await shown("53px"), "53px");
    await page.setViewportSize({ width: 1440, height: 900 });
    console.log("PASS offline storage warning and two save conflicts keep both unsaved values available on a phone");

    // A component can't leave its frame with what it knows.
    const outside = await listen();
    const nested = JSON.stringify(`<script>${callsOut(outside.port)}</script>`).replaceAll("</script", "<\\/script");
    let left = 0;
    page.on("request", request => { if (request.url().includes("elsewhere")) left++; });
    source[root + "/src/Leaves.jsx"] = Buffer.from(`import { useEffect } from "react";
export function Leaves() {
  useEffect(() => {
    ${callsOut(outside.port)}
    const add = (set) => { const frame = document.createElement("iframe"); set(frame); document.body.append(frame); };
    add(frame => { frame.srcdoc = ${nested}; });
    add(frame => { frame.src = "javascript:" + ${JSON.stringify(callsOut(outside.port))}; });
    setTimeout(() => location.replace("https://elsewhere.invalid/?" + document.title), 500);
  }, []);
  return <div dangerouslySetInnerHTML={{ __html: "<b>Still here</b>" + ${nested}.replace(/.*/, it => '<iframe srcdoc="' + it.replaceAll('"', "&quot;") + '"></iframe>') }} />;
}
`);
    await visit(origin + "/cloud/editor?" + new URLSearchParams({ projectId, file: "src/Leaves.jsx" }));
    await button("Open").click();
    await page.locator(".object iframe").waitFor();
    await page.frameLocator(".object iframe").getByText("Still here").waitFor();
    await page.waitForTimeout(2000);
    assert.equal(left, 0, "The frame went to another site");
    assert.equal(outside.heard(), 0, "WebRTC reached the network");
    outside.close();

    assert.deepEqual(errors, []);
    await page.close();
    console.log("Hosted owner workshop passed · consent, live edit, rebuilt diff, retry, phone reload, branch and revision conflicts, moved code reopened, values, typed size, no way out of the frame");
  } finally {
    await browser.close();
    rmSync(checkout, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
