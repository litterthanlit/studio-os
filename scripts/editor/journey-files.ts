/** Real loopback server and real writes in a disposable copy. No GitHub or app server. */
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { serveEditor } from "../../lib/editor/source/serve";
import { editorPage } from "../../prototypes/matter-editor/page.mjs";
import { launchBrowser, selectInArtboard } from "./browser";
import { expectSize } from "./owner-browser";

async function filesJourney() {
  const folder = mkdtempSync(join(tmpdir(), "studio-files-"));
  const file = "src/Checkout.jsx";
  cpSync("scripts/cloud/runner/vite", folder, { recursive: true });
  symlinkSync(resolve("node_modules"), join(folder, "node_modules"), "dir");
  const read = () => readFileSync(join(folder, file), "utf8");
  const original = read();
  const html = await editorPage({ entry: "code.jsx", title: "Checkout", connect: "'self'" });
  const server = await serveEditor({ folder, file, name: "default" }, () => html);
  const browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const title = page.frameLocator(".object iframe").locator("h1");
  // The file receipt is visible before a successful rebuild replaces its old frame.
  const rebuild = async (action: () => Promise<void>) => {
    const previous = await (await title.elementHandle()).ownerFrame();
    assert(previous);
    await Promise.all([page.waitForEvent("framedetached", frame => frame === previous), action()]);
  };
  let writes = 0, undos = 0, checks = 0;
  page.on("request", req => {
    if (req.url().endsWith("/write")) writes++;
    if (req.url().endsWith("/undo")) undos++;
    if (req.url().endsWith("/undoResult")) checks++;
  });
  try {
    await page.goto(server.url);
    await title.waitFor();
    await page.waitForTimeout(500);
    await selectInArtboard(page, title);
    const field = page.getByLabel("Type size value", { exact: true });
    await field.waitFor();
    const scope = page.getByText(/Size changes apply .*preview.*phones/i);
    assert(await scope.isVisible(), "Explain what a type size change does to a phone before the first change");
    await field.fill("43");
    await field.press("Enter");
    await expectSize(title, 43);
    await page.reload();
    await expectSize(title, 43);
    // A standalone editor persists the whole document under one key. A
    // second writer must not be able to replace that key with stale work.
    const other = await context.newPage();
    await other.goto(server.url);
    await other.locator(".object iframe, [role=alert]").first().waitFor();
    assert.equal(await other.locator(".object iframe").count(), 0, "Two writable tabs share the same local draft");
    assert.match(await other.getByRole("alert").innerText(), /another tab/i);
    await page.bringToFront();
    await button("Keep").click();
    await button("Approve").click();
    assert.equal(read(), original);
    // The write lands, but the build that would normally show it fails.
    await page.route("**/open", req => req.abort(), { times: 1 });
    await button("Write to my files").evaluate(el => { (el as HTMLElement).click(); (el as HTMLElement).click(); });
    await page.getByText(/Lost the connection/).first().waitFor();
    assert.equal(writes, 1);
    assert.equal(read(), original.replace("<h1>", "<h1 style={{ fontSize: 43 }}>"));
    const undo = button("Undo this change");
    assert.equal(await undo.count(), 1, "The receipt must survive a failed post-write build");
    await page.reload();
    await expectSize(title, 43);
    assert.equal(await undo.count(), 1, "Reload after a write lost the only way to undo it");
    // The files go back, then the refresh fails. Keep the receipt consumed.
    await page.route("**/open", req => req.abort(), { times: 1 });
    await undo.evaluate(el => { (el as HTMLElement).click(); (el as HTMLElement).click(); });
    await page.getByText(/Lost the connection|preview is out of date/i).first().waitFor();
    assert.equal(read(), original);
    assert.equal(await undo.count(), 0, "A failed refresh offered to undo an already restored file");
    await page.getByText(/Taken back in src/).waitFor();
    await rebuild(() => button("Retry preview").click());
    await expectSize(title, 52);
    await button("Retry preview").waitFor({ state: "hidden" });
    assert.equal(await undo.count(), 0);
    assert.equal(undos, 1);
    assert.equal(read(), original);
    // Lose the Write response itself, after the bytes have reached disk.
    await page.reload();
    await expectSize(title, 52);
    await selectInArtboard(page, title);
    await field.fill("41");
    await field.press("Enter");
    await expectSize(title, 41);
    await button("Keep").click();
    await button("Approve").click();
    await page.route("**/write", async request => {
      assert.equal((await request.fetch()).status(), 200);
      await request.abort();
    }, { times: 1 });
    await button("Write to my files").click();
    await page.getByText(/Lost the connection/).first().waitFor();
    assert.equal(read(), original.replace("<h1>", "<h1 style={{ fontSize: 41 }}>"));
    await page.reload();
    await expectSize(title, 41);
    // Drop the Undo response itself. A read can confirm the result without
    // replaying the operation or guessing that a transport error meant failure.
    await page.route("**/undo", async request => {
      const reply = await request.fetch();
      assert.equal((await reply.json()).ok, true);
      assert.equal(read(), original);
      await request.abort();
    }, { times: 1 });
    await rebuild(() => undo.click());
    await page.getByText(/Taken back in src/).waitFor();
    assert.equal(await undo.count(), 0, "A missing Undo reply must not leave the receipt active");
    await expectSize(title, 52);
    assert.equal(read(), original);
    assert.equal(writes, 2);
    assert.equal(undos, 2);
    assert.equal(checks, 1);
    // Both the Undo and the confirmation response disappear. After the
    // connection returns only a read is needed, even if a stale tab also
    // sent the same receipt while the first response was in flight.
    await page.reload();
    await expectSize(title, 52);
    await selectInArtboard(page, title);
    await field.fill("37");
    await field.press("Enter");
    await expectSize(title, 37);
    await button("Keep").click();
    await button("Approve").click();
    await rebuild(() => button("Write to my files").click());
    await expectSize(title, 37);
    assert.equal(read(), original.replace("<h1>", "<h1 style={{ fontSize: 37 }}>"));
    let duplicate: { ok: boolean; note?: string } | undefined;
    await page.route("**/undo", async request => {
      assert.equal((await (await request.fetch()).json()).ok, true);
      assert.equal(read(), original);
      const restored = statSync(join(folder, file), { bigint: true });
      duplicate = await (await request.fetch()).json();
      assert.equal(statSync(join(folder, file), { bigint: true }).ctimeNs, restored.ctimeNs);
      await request.abort();
    }, { times: 1 });
    await page.route("**/undoResult", request => request.abort(), { times: 2 });
    await undo.click();
    const status = page.locator(".else-wrote");
    await page.getByText(/couldn’t confirm Undo|Lost the connection/i).first().waitFor();
    assert.equal(await undo.count(), 0, "A second lost reply must not offer to mutate files again");
    assert.doesNotMatch(await status.innerText(), /Written to|Nothing was taken back/);
    assert(duplicate?.ok && duplicate.note?.includes("Taken back"), "A second copy of this receipt must report the recorded restoration");
    const check = button("Check files");
    await check.click();
    await page.waitForFunction(() => Array.from(document.querySelectorAll("button")).some(button =>
      button.textContent?.includes("Check files") && !button.disabled));
    assert.equal(checks, 3);
    assert.equal(await undo.count(), 0);
    await rebuild(() => check.click());
    await page.getByText(/Taken back in src/).waitFor();
    await expectSize(title, 52);
    assert.equal(read(), original);
    assert.equal(writes, 3);
    assert.equal(undos, 3);
    assert.equal(checks, 4);
    await page.reload();
    await expectSize(title, 52);
    await page.close();
    await other.getByRole("button", { name: "Retry opening" }).click();
    await expectSize(other.frameLocator(".object iframe").locator("h1"), 52);
    assert.equal(await other.getByRole("button", { name: "Undo this change" }).count(), 0, "Undo consumed the receipt");
    console.log("PASS local write, failed reopen, reload, exact undo and two-tab handoff");
  } catch (error) {
    if (!page.isClosed()) console.error((await page.locator("body").innerText()).slice(-800));
    throw error;
  } finally {
    await browser.close();
    await server.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
filesJourney().catch(error => { console.error(error); process.exitCode = 1; });
