/** Additional signed-in local smoke run with STUDIO_EDITOR_TIMINGS=1.
 * Keep measurement out of the deliberate pauses and reloads in the main test. */
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import type { FrameLocator, Page } from "playwright";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api";
import { screenFixture } from "./screens-journey";
import { painted, probe, type Probe } from "./measure-frame";
import { selectInArtboard } from "./browser";

export async function screenTiming(owner: Page, base: string, convexUrl: string) {
  const page = await owner.context().newPage();
  const auth = await owner.evaluate(() => Object.entries(localStorage).find(([key]) => key.startsWith("__convexAuthJWT"))?.[1]);
  const db = new ConvexHttpClient(convexUrl, { auth });
  const slug = "speed-" + crypto.randomUUID();
  const projectId = await db.mutation(api.projects.upsertBySlug, { slug, name: "Timing sample", linkedRepo: {
    source: "github", fullName: "flora/tea-shop", githubRepoId: 20, installationId: 17,
    defaultBranch: "main", lastSyncedRef: "a".repeat(40), rootPath: "",
  } });
  await page.goto(base + "/home");
  const { built, folder, control } = await screenFixture(page, base, projectId, convexUrl);
  try {
    page.setDefaultTimeout(30_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(probe);
    await page.addInitScript(() => {
      addEventListener("click", event => {
        if ((event.target as Element).closest("[data-testid=edit-selected-screen]"))
          sessionStorage.setItem("timing-start", String(performance.timeOrigin + performance.now()));
      }, true);
    });
    const canvas = base + "/canvas?project=" + slug;
    await page.goto(canvas);
    const screen = page.getByRole("img", { name: "/pricing", exact: true }).first();
    await screen.click();
    const edit = page.getByTestId("edit-selected-screen").first();
    await edit.click();
    await page.waitForURL(url => url.searchParams.has("edit") || url.pathname === "/cloud/editor");
    const start = () => page.evaluate(() => Number(sessionStorage.getItem("timing-start")));
    const editor: Page | FrameLocator = new URL(page.url()).pathname === "/cloud/editor" ? page : page.frameLocator('iframe[title="Screen editor"]');
    const heading = editor.frameLocator(".object iframe").locator("h1");
    const press = await start();
    const consent = editor.getByRole("button", { name: "Open my app" });
    await consent.waitFor();
    assert.deepEqual(built, []);
    const toConsentMs = Math.round(Date.now() - press);
    await consent.click();
    const opened = await painted(heading, 64);
    const run = await editor.locator("body").evaluate(() => (window as unknown as Probe).clickAt);
    const hit = editor.locator(".code-hit").first();
    await hit.click({ trial: true });
    await selectInArtboard(page, heading, 1, editor);
    const field = editor.getByLabel("Type size value", { exact: true });
    await field.fill("52");
    await field.press("Enter");
    const changed = await painted(heading, 52);
    await editor.getByRole("link", { name: "Back to canvas" }).click();
    await page.waitForURL(url => url.pathname === "/canvas" && !url.searchParams.has("edit"));
    await page.getByText("Edited in Studio, not in your code yet").first().waitFor();
    await edit.waitFor();
    // Saved work opens without waiting for the code to be read.
    const code = Promise.withResolvers<void>();
    control.reading = code.promise;
    await edit.click();
    const reopened = await painted(heading, 52);
    code.resolve();
    control.reading = undefined;
    const repeat = await start();
    assert.deepEqual(built, ["app/pricing/page.tsx"]);
    await hit.click({ trial: true });
    await selectInArtboard(page, heading, 1, editor);
    await field.waitFor();
    const box = (await editor.locator(".tune:has(#s-font) .matter-tray").boundingBox())!;
    const move = (fraction: number, steps: number) => page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2, { steps });
    await move(0.2, 1);
    const requested: string[] = [];
    page.on("request", req => {
      if (req.url() === base + "/api/cloud/editor") requested.push(req.postDataJSON().action);
    });
    await page.mouse.down();
    for (const end of [0.8, 0.2, 0.8]) await move(end, 40);
    assert.deepEqual(requested, [], "Dragging never waits for a request or sends an intermediate value");
    await page.mouse.up();
    const [down, up, writes] = await editor.locator("body").evaluate(() => {
      const w = window as unknown as Probe;
      return [w.downAt, w.upAt, w.writes];
    });
    assert.equal(writes, 0, "Drag should not wait on storage");
    const frames = await heading.evaluate(() => (window as unknown as Probe).samples);
    const visible = frames.filter(f => f.at >= down && f.at <= up);
    assert(visible.length > 10, "The page must change under the pointer");
    const intervals = visible.slice(1).map((v, i) => v.at - visible[i].at).sort((a, b) => a - b);
    console.log("screen timing", JSON.stringify({
      toConsentMs, runToPageMs: Math.round(opened - run), editToChangeMs: Math.round(changed - press),
      reopenMs: Math.round(reopened - repeat), dragFps: Math.round(1000 * visible.length / (up - down)),
      frameP95Ms: Math.round(intervals[Math.ceil(intervals.length * .95) - 1]),
    }));
  } finally {
    await page.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
