import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { applyEdits, exactEdits } from "../../lib/cloud/edits";
import { layoutOptionForSource, validateLayoutLive } from "../../lib/cloud/layout-live/validate";
import type { CloudOption } from "../../lib/cloud/types";
import { launchBrowser } from "./runner/browser";
import { openMirror } from "./layout-live-proof";
import { screenFixture } from "./runner/screen";

// Use the existing pinned, hash-checked fixture and allowlisted presentation
// edits only. The gallery checkout is read-only and never starts a server.
async function verify() {
  const checkout = process.env.STUDIO_LITT_CHECKOUT;
  assert(checkout, "Set STUDIO_LITT_CHECKOUT to the pinned gallery.");
  const output = process.env.STUDIO_CLOUD_EVIDENCE;
  const path = "gallery/src/gallery/pages/00-showcase.tsx";
  function style(find: string, value: string) {
    return { path, find, replace: find.slice(0, -1) + " style={{ " + value + " }}>" };
  }
  const option: CloudOption = {
    id: "gallery", title: "Gallery", summary: "Live type and spacing",
    controls: [
      { id: "size", label: "Headline", value: 64, min: 32, max: 96, step: 2, unit: "px" },
      { id: "gap", label: "Spacing", value: 18, min: 8, max: 48, step: 2, unit: "px" },
    ],
    edits: [
      style('<h1 id="page-showcase" tabIndex={-1} className="text-h1 text-balance text-fg outline-none">',
        'fontFamily:"Georgia, serif",fontSize:{{size}},lineHeight:1'),
      style('<section aria-labelledby="showcase-world-heading" className="@container grid gap-6">', "gap:{{gap}}"),
      style('<article aria-labelledby="page-showcase" className="@container grid gap-10 pb-24">', "gap:{{gap}}"),
    ],
  };
  const edits = exactEdits(option);
  let packet: unknown;
  const fixture = await screenFixture(checkout, [edits], data => { packet = data; });
  try {
    const files = applyEdits(fixture.files, { rootPath: "gallery", paths: [path] }, edits);
    const shot = await fixture.runner.render({
      files, route: "/showcase", theme: "light", reducedMotion: true, rootPath: "gallery", option,
    });
    assert(packet, "gallery DOM extraction available");
    const layout = validateLayoutLive(packet, layoutOptionForSource(files, option));
    assert(layout, "gallery transport validated");
    assert.deepEqual(layout.ids.sort(), ["gap", "size"]);
    assert.equal(layout.bindings.length, 3);
    const browser = await launchBrowser();
    try {
      const initial = option.controls.map(({ id, value }) => ({ id, value }));
      const { page, frame, adjust, close } = await openMirror(browser, layout, initial);
      const measured = () => {
        const heading = document.getElementById("page-showcase")!;
        const wall = document.querySelector<HTMLElement>('[aria-labelledby="showcase-world-heading"]')!;
        return {
          size: getComputedStyle(heading).fontSize, gap: getComputedStyle(wall).gap,
          articleGap: getComputedStyle(heading.closest("article")!).gap,
          top: heading.getBoundingClientRect().top, wallTop: wall.getBoundingClientRect().top,
        };
      };
      const baseline = await frame.evaluate(measured);
      const real = Buffer.from(shot.image.split(",")[1], "base64");
      const mirror = await page.screenshot();
      const decode = (image: Buffer) => sharp(image).removeAlpha().raw().toBuffer();
      const [a, b] = await Promise.all([decode(real), decode(mirror)]);
      assert.equal(a.length, b.length);
      const mean = a.reduce((sum, channel, i) => sum + Math.abs(channel - b[i]), 0) / a.length;
      console.log("Transport bytes", Buffer.byteLength(JSON.stringify(layout)), "mean channel difference", mean.toFixed(2));
      assert.equal(baseline.size, "64px");
      assert.equal(baseline.gap, "18px");
      assert.equal(baseline.articleGap, baseline.gap);
      const title = shot.targets.find(t => t.selector === "#page-showcase")!;
      console.log("Source top", title.y, "mirror top", baseline.top, "wall top", baseline.wallTop);
      await adjust([{ id: "size", value: 88 }, { id: "gap", value: 42 }]);
      await frame.waitForFunction(() => getComputedStyle(document.getElementById("page-showcase")!).fontSize === "88px");
      const tuned = await frame.evaluate(measured);
      assert.equal(tuned.gap, "42px");
      assert.equal(tuned.articleGap, tuned.gap);
      assert(tuned.wallTop > baseline.wallTop + 40);
      if (output) {
        await mkdir(output, { recursive: true });
        await writeFile(output + "/gallery-capture.png", real);
        await writeFile(output + "/gallery-live.png", mirror);
        await page.screenshot({path: output + "/gallery-tuned.png"});
      }
      await adjust(initial);
      await frame.waitForFunction(() => getComputedStyle(document.getElementById("page-showcase")!).fontSize === "64px");
      assert.deepEqual(await frame.evaluate(measured), baseline);
      await close();
      console.log("PASS pinned gallery • live JSX headline, one spacing control on two nodes, real reflow and rollback");
    } finally { await browser.close(); }
  } finally { await fixture.close(); }
}

verify().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
