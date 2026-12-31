/** Full-screen acceptance. Real pinned gallery, Chromium, MCP SDK, Convex test
 * backend, scripted agent edits. No project credentials, VMs or git writes. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { screenHost } from "./hosts/screen";
import { screenFixture } from "./runner/screen";
import { launchBrowser } from "./runner/browser";
import { preparePlan } from "../../lib/cloud/runner/preview";
import { CloudError, exactEdits } from "../../lib/cloud/edits";
import { combineSections } from "../../lib/cloud/screen";
import { screenStrip } from "../../lib/cloud/canvas";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import type { CloudOption, CloudResponse } from "../../lib/cloud/types";
import { viewerHtml } from "./viewer/harness";
import { testStore } from "./test-store";

const sha = "4fdbcc358943a4b003deba6c25d24be96e7483a1";
const path = "gallery/src/gallery/pages/00-showcase.tsx";
const route = "/showcase";
const brief =
  "Rework the entire Showcase. Try three distinct layouts and let me borrow the header and tune the gallery.";
function proposals(): CloudOption[] {
  return [
    {
      id: "journal",
      title: "The journal",
      summary: "Large editorial type and a gallery with a caption rail.",
      hero: 'padding:"20px 0 0", borderTop:"2px solid currentColor"',
      headline:
        'fontFamily:"Georgia, serif", fontWeight:400, fontStyle:"italic", letterSpacing:"-.055em", color:"#3649bc"',
      size: 78,
      filters: 'padding:"12px 0",borderBlock:"1px solid #9997"',
      gallery: 'gridTemplateColumns:"clamp(150px,16vw,190px) minmax(0,1fr)"',
      gap: 26,
    },
    {
      id: "studio",
      title: "Soft studio",
      summary: "A compact, peach-toned typographic panel with softened corners.",
      hero: 'background:"#ffe3cc", padding:28, borderRadius:30',
      headline: 'fontWeight:600,letterSpacing:"-.065em",color:"#992d15"',
      size: 54,
      filters: 'padding:8,background:"#ffffff90",borderRadius:18',
      gallery: 'borderTop:"1px solid #c9c1bb",paddingTop:18',
      gap: 12,
    },
    {
      id: "index",
      title: "Exhibition index",
      summary: "A high-contrast banner with a separate navigation strip and a wider gallery.",
      hero: "gap:16",
      headline: 'fontWeight:500,letterSpacing:"-.065em",textTransform:"uppercase",color:"#dcfe80"',
      size: 56,
      filters: 'alignItems:"center",padding:"0px 10px"',
      gallery: 'padding:"8px 0",borderTop:"2px solid currentColor"',
      gap: 16,
    },
  ].map(({ id, title, summary, hero, headline, size, filters, gallery, gap }) => {
    const patch = (section: string, find: string, style: string) => ({
      section,
      path,
      find,
      replace: find.slice(0, -1) + " style={{ " + style + " }}>",
    });
    const banner =
      id === "index" ? 'background:"#152d27", padding:"26px 30px", borderRadius:12' : 'alignItems:"center"';
    return {
      id,
      title,
      summary,
      edits: [
        patch("Header", '<header className="grid gap-6">', hero),
        patch("Header", '<div className="flex flex-wrap items-start justify-between gap-4">', banner),
        patch(
          "Header",
          '<h1 id="page-showcase" tabIndex={-1} className="text-h1 text-balance text-fg outline-none">',
          headline + ",fontSize:{{size}},lineHeight:1",
        ),
        patch(
          "Header",
          '<p className="max-w-(--measure) text-reading text-fg-muted">',
          id === "index" ? 'color:"#e3ebe5"' : "maxWidth:550",
        ),
        patch("Navigation", '<div className="flex flex-wrap items-center justify-between gap-4">', filters),
        patch(
          "Gallery",
          '<section aria-labelledby="showcase-world-heading" className="@container grid gap-6">',
          gallery + ",gap:{{gap}}",
        ),
        patch(
          "Gallery",
          '<article aria-labelledby="page-showcase" className="@container grid gap-10 pb-24">',
          "gap:{{gap}}",
        ),
      ],
      controls: [
        { id: "size", label: "Headline size", min: 32, max: 96, step: 2, unit: "px", value: size },
        { id: "gap", label: "Gallery spacing", min: 8, max: 48, step: 2, unit: "px", value: gap },
      ],
    };
  });
}
async function run() {
  const checkout = process.env.STUDIO_LITT_CHECKOUT;
  assert(checkout, "Set STUDIO_LITT_CHECKOUT to the pinned, unmodified repository.");
  const output = process.env.STUDIO_CLOUD_EVIDENCE;
  if (output) await mkdir(output, { recursive: true });
  const options = proposals();
  const mixed = combineSections(options[2], options[0], "Header");
  const tuned = structuredClone(mixed);
  tuned.controls.find((c) => c.label === "Headline size")!.value += 2;
  const { projectId, store } = await testStore(sha, "litterthanlit/litt.md", "gallery");
  const fixture = await screenFixture(checkout, [...options, mixed, tuned].map(exactEdits));
  const owner: CloudServices = {
    role: "owner",
    origin: "http://localhost",
    projectId,
    store: store(false),
    source: async () => fixture.files,
    head: async () => sha,
    plan: preparePlan,
    runner: fixture.runner,
  };
  const agent: CloudServices = { ...owner, role: "agent", store: store(true) };
  const browser = await launchBrowser();
  const host = await screenHost(agent);
  try {
    const launched = await host.call("open_cloud_session", {
      taskId: "whole-gallery",
      trigger: "visual",
      intent: brief,
      route,
    });
    const { sessionId, sessionUrl } = launched.data;
    const ids = { sessionId, projectId };
    const read = async () => (await cloudSession(owner, { ...ids, action: "status" })) as CloudResponse;
    const html = await viewerHtml(projectId, sessionId);
    async function open() {
      const page = await browser.newPage({ viewport: { width: 1540, height: 980 } });
      page.setDefaultTimeout(170000);
      page.on("pageerror", (e) => console.error(e.message));
      await page.route("**/*", async (intercept) => {
        const url = new URL(intercept.request().url());
        if (url.origin !== owner.origin) return intercept.abort();
        if (url.pathname === "/cloud") return intercept.fulfill({ contentType: "text/html", body: html });
        if (url.pathname !== "/api/cloud") return intercept.abort();
        const body = intercept.request().postDataJSON();
        try {
          const answer = (await cloudSession(owner, body)) as CloudResponse;
          if (
            output &&
            body.action === "switch" &&
            answer.frame &&
            options.some((o) => o.id === body.optionId)
          ) {
            await writeFile(
              output + "/" + body.optionId + ".png",
              Buffer.from(answer.frame.image.split(",")[1], "base64"),
            );
          }
          if (body.action !== "status")
            console.log(body.action, answer.session.status, answer.session.revision);
          return intercept.fulfill({ json: answer });
        } catch (e) {
          console.error(body.action, String(e));
          return intercept.fulfill({
            status: e instanceof CloudError ? e.status : 500,
            json: { error: String(e) },
          });
        }
      });
      await page.goto(sessionUrl);
      return page;
    }
    let page = await open();
    const el = (name: string) => page.getByTestId("cloud-" + name);
    const settled = (revision: number) =>
      page.locator('[aria-busy=false][data-revision="' + revision + '"]').waitFor();
    async function click(name: string, inc = 2) {
      const { revision } = (await read()).session;
      await el(name).click();
      await settled(revision + inc);
    }
    async function shot(name: string) {
      if (!output) return;
      await page.screenshot({ path: output + "/" + name + ".png", animations: "disabled" });
      const { frame } = await read();
      if (frame)
        await writeFile(output + "/" + name + "-frame.png", Buffer.from(frame.image.split(",")[1], "base64"));
    }
    await el("consent").waitFor();
    await click("consent");
    await page.locator("summary").first().click();
    const before = (await read()).session.revision;
    await page.getByLabel("Reduce motion").click();
    await settled(before + 2);
    assert((await read()).session.reducedMotion);
    if (await page.getByLabel("Reduce motion").isVisible()) await page.locator("summary").first().click();
    await shot("01-original");
    const start = await read();
    assert((start.frame?.scrollHeight ?? 0) > 1600);
    await click("page-down");
    const lower = await read();
    assert.equal(lower.frame?.scrollY, 800);
    assert.notEqual(lower.frame?.image, start.frame?.image);
    await shot("01-below-fold");
    await click("page-up");
    assert.equal((await read()).frame?.scrollY, 0);
    await el("screen").click();
    await el("brief").fill(brief);
    assert.equal(await el("path").inputValue(), path);
    await el("path").selectOption(path);
    await shot("02-selection");
    await click("confirm", 1);
    const pin = { sessionId, revision: (await read()).session.revision };
    const inspect = "inspect_cloud_session";
    const source = (await host.call(inspect, { ...pin, sourcePath: path })).data;
    assert.equal(source.baseSha, sha);
    assert(options.every((o) => o.edits.every((e) => source.content.includes(e.find))));
    const png = (await host.call(inspect, { ...pin, includeScreen: true })).raw;
    assert(Array.isArray(png.content) && png.content[1]?.type === "image");
    await host.call("submit_cloud_options", { ...pin, options });
    await el("compare").waitFor();
    if (!(await el("comparison").isVisible())) await el("compare").click();
    await click("build-all", 6);
    const built = await read();
    assert.equal(built.session.activeId, "index");
    assert.equal(new Set(built.previews?.map((p) => p.image)).size, 4);
    await shot("03-compare");
    await el("preview-index").click();
    await click("mix-journal-Header");
    const composed = await read();
    assert.deepEqual(composed.session.options[3].edits, mixed.edits);
    await shot("04-mixed");
    await page.getByRole("slider", { name: "Headline size" }).press("ArrowRight");
    await settled(composed.session.revision + 2);
    const adjusted = await read();
    assert.deepEqual(exactEdits(adjusted.session.options[3]), exactEdits(tuned));
    assert.notEqual(adjusted.frame!.image, composed.frame!.image);
    await shot("05-shaped");
    await click("keep", 1);
    await page.close();
    page = await open();
    await el("review").waitFor();
    const saved = await read();
    assert.deepEqual(saved.session.draft?.edits, exactEdits(tuned));
    assert.equal(screenStrip(saved, [])?.cards.length, 5);
    assert.equal(saved.frame!.image, adjusted.frame!.image);
    const resumed = await screenHost(agent);
    try {
      const session = (await resumed.call("open_cloud_session", { trigger: "explicit", sessionId })).data;
      assert.equal(session.activeId, saved.session.activeId);
      assert.equal(session.status, "kept");
    } finally {
      await resumed.close();
    }
    await shot("06-resumed");
    await el("review").click();
    await click("approve");
    const final = await read();
    assert.equal(final.session.approval?.dryRun, true);
    assert.equal(final.session.approval?.verified, true);
    assert.equal(final.frame!.image, adjusted.frame!.image);
    await shot("07-verified");
    console.log(
      "PASS pinned gallery · 3 actual renders, header mix, hand tuning, fresh browser and MCP resume, exact dry-run verification",
    );
  } finally {
    await host.close();
    await browser.close();
    await fixture.close();
  }
}
await run();
