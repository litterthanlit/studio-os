/**
 * Proof gate (plan 024): a node's flexGrow takes effect on the canvas, in the
 * server renderer, and in HTML exports without changing designs that do not use Grow.
 *
 * Run: npm run proof:flex-grow
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import type { DesignNode } from "../lib/canvas/design-node";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { childWrapperStyle } from "../lib/canvas/node-content-style";
import { renderDesignTree } from "../lib/render/render";

const COVER_DATA_URL = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";

const text = (id: string, value: string, style: Record<string, unknown> = {}): DesignNode =>
  ({ id, type: "text", name: id, style: { fontSize: 14, lineHeight: 1.4, ...style }, content: { text: value } }) as DesignNode;
const frame = (id: string, style: Record<string, unknown>, children: DesignNode[] = []): DesignNode =>
  ({ id, type: "frame", name: id, style, children }) as DesignNode;

function near(actual: number, expected: number, label: string, tolerance = 1) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} (±${tolerance}), got ${actual}`,
  );
}

function chromiumAvailable(): boolean {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return true;
  try {
    const p = execFileSync(process.execPath, ["-p", "require('playwright').chromium.executablePath()"], { encoding: "utf8" }).trim();
    if (existsSync(p)) {
      process.env.PUPPETEER_EXECUTABLE_PATH = p;
      return true;
    }
  } catch {
    // no Playwright browser
  }
  return ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].some(existsSync);
}

function runPartA() {
  // 1. flex column, flexGrow: 1
  assert.deepEqual(
    childWrapperStyle(frame("p", { display: "flex", flexDirection: "column" }), frame("c", { flexGrow: 1 }), false),
    { flexGrow: 1, display: "flex", flexDirection: "column" },
  );

  // 2. flex row, flexGrow: 2
  assert.deepEqual(
    childWrapperStyle(frame("p", { display: "flex", flexDirection: "row" }), frame("c", { flexGrow: 2 }), false),
    { flexGrow: 2, display: "flex", flexDirection: "row" },
  );

  // 3. flexDirection only (no display: "flex")
  assert.deepEqual(
    childWrapperStyle(frame("p", { flexDirection: "row" }), frame("c", { flexGrow: 3 }), false),
    { flexGrow: 3, display: "flex", flexDirection: "row" },
  );

  // 4. display: "flex" with no direction defaults to column
  assert.deepEqual(
    childWrapperStyle(frame("p", { display: "flex" }), frame("c", { flexGrow: 1 }), false),
    { flexGrow: 1, display: "flex", flexDirection: "column" },
  );

  // 5. grid parent ignores flexGrow
  assert.deepEqual(
    childWrapperStyle(frame("p", { display: "grid", gridTemplate: "1fr 1fr" }), frame("c", { flexGrow: 1 }), false),
    {},
  );

  // 6. parent with no layout ignores flexGrow
  assert.deepEqual(
    childWrapperStyle(frame("p", {}), frame("c", { flexGrow: 1 }), false),
    {},
  );

  // 7. flexGrow: 0 and no flexGrow
  assert.deepEqual(
    childWrapperStyle(frame("p", { display: "flex", flexDirection: "row" }), frame("c", { flexGrow: 0 }), false),
    {},
  );
  assert.deepEqual(
    childWrapperStyle(frame("p", { display: "flex", flexDirection: "row" }), frame("c", {}), false),
    {},
  );

  // 8. overCover true
  assert.deepEqual(
    childWrapperStyle(frame("p", { display: "flex", flexDirection: "column" }), frame("c", {}), true),
    { position: "relative", zIndex: 1 },
  );
  assert.deepEqual(
    childWrapperStyle(frame("p", { display: "flex", flexDirection: "column" }), frame("c", { flexGrow: 1 }), true),
    { position: "relative", zIndex: 1, flexGrow: 1, display: "flex", flexDirection: "column" },
  );

  // 8a. absolute child ignores flexGrow
  assert.deepEqual(
    childWrapperStyle(frame("p", { display: "flex", flexDirection: "column" }), frame("c", { flexGrow: 1, position: "absolute" }), false),
    {},
  );

  // 8b. numeric maxWidth forwarded only in row; percentage maxWidth and column ignored
  assert.deepEqual(
    childWrapperStyle(frame("p", { display: "flex", flexDirection: "row" }), frame("c", { flexGrow: 1, maxWidth: 300 }), false),
    { flexGrow: 1, display: "flex", flexDirection: "row", maxWidth: 300 },
  );
  const colMax = childWrapperStyle(frame("p", { display: "flex", flexDirection: "column" }), frame("c", { flexGrow: 1, maxWidth: 300 }), false);
  assert.equal("maxWidth" in colMax, false);
  const pctMax = childWrapperStyle(frame("p", { display: "flex", flexDirection: "row" }), frame("c", { flexGrow: 1, maxWidth: "70%" }), false);
  assert.equal("maxWidth" in pctMax, false);

  // 9. Designs without Grow are written exactly as before
  const noGrowTree = frame("root", { display: "flex", flexDirection: "column" }, [
    frame("row", { display: "flex", flexDirection: "row" }, [text("r1", "A"), text("r2", "B")]),
    frame("grid", { display: "grid", gridTemplate: "1fr 1fr" }, [frame("g1", {}), frame("g2", {})]),
    frame("cover", { display: "flex", flexDirection: "column", coverImage: COVER_DATA_URL }, [text("c1", "C"), text("c2", "D")]),
    text("t", "E"),
  ]);
  const noGrowHtml = designNodeToHTML(noGrowTree);
  assert.equal(noGrowHtml.includes("flex-grow"), false, "no flex-grow when no node grows");
  const lines = noGrowHtml.split("\n").map((line) => line.trim());
  assert.equal(lines.filter((line) => line === "<div>").length, 8, "8 plain <div> wrappers");
  assert.equal(lines.filter((line) => line === '<div style="position: relative; z-index: 1">').length, 2, "2 cover wrappers");

  // 10. Growing wrapper carries style in HTML
  const growHtml = designNodeToHTML(
    frame("root", { display: "flex", flexDirection: "column" }, [frame("body", { flexGrow: 1 })]),
  );
  assert.ok(
    growHtml.includes('<div style="flex-grow: 1; display: flex; flex-direction: column">'),
    "growing child wrapper emits flex-grow + flex column",
  );

  console.log("[proof:flex-grow] Part A (12 unit & HTML cases) OK");
}

async function runPartB(): Promise<boolean> {
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true" || !chromiumAvailable()) {
    console.log("[proof] SKIP flex-grow layout (no Chromium)");
    return false;
  }

  // 11 & 12. Mobile screen + label pushing neighbour to right edge
  const mobileScreen = frame("mobile", { display: "flex", flexDirection: "column", width: 375, height: 812, background: "#FFFFFF" }, [
    frame("header", { display: "flex", flexDirection: "row", padding: { top: 16, right: 16, bottom: 16, left: 16 } }, [
      text("title", "Header"),
    ]),
    frame("body", { display: "flex", flexDirection: "column", flexGrow: 1 }, [
      frame("row", { display: "flex", flexDirection: "row", alignItems: "center", padding: { top: 16, right: 16, bottom: 16, left: 16 } }, [
        text("label", "Notifications", { flexGrow: 1 }),
        text("value", "On"),
      ]),
    ]),
    frame("tabbar", { display: "flex", flexDirection: "row", height: 56 }, [text("tab", "Home")]),
  ]);
  const rMobile = await renderDesignTree(mobileScreen, { width: 375, height: 720 });
  const tabBox = rMobile.nodes["tabbar"]!.box;
  const bodyBox = rMobile.nodes["body"]!.box;
  near(tabBox.y + tabBox.height, 812, "case 11 tab bar bottom");
  near(bodyBox.y + bodyBox.height, tabBox.y, "case 11 body bottom equals tab bar top");
  assert.ok(bodyBox.height > 600, `case 11 body height > 600 (got ${bodyBox.height})`);

  const rowBox = rMobile.nodes["row"]!.box;
  const valBox = rMobile.nodes["value"]!.box;
  near(valBox.x + valBox.width, rowBox.x + rowBox.width - 16, "case 12 second text right edge");

  // 13. Growth shared by factor
  const ratioRow = frame("ratio", { display: "flex", flexDirection: "row", width: 800 }, [
    frame("a", { width: 200, height: 40 }),
    frame("b", { flexGrow: 1, height: 40 }),
    frame("c", { flexGrow: 2, height: 40 }),
  ]);
  const rRatio = await renderDesignTree(ratioRow, { width: 800, height: 720 });
  near(rRatio.nodes["a"]!.box.width, 200, "case 13 a width");
  near(rRatio.nodes["b"]!.box.width, 200, "case 13 b width");
  near(rRatio.nodes["c"]!.box.width, 400, "case 13 c width");
  near(rRatio.nodes["b"]!.box.x, rRatio.nodes["a"]!.box.x + 200, "case 13 b adjacent to a");
  near(rRatio.nodes["c"]!.box.x, rRatio.nodes["b"]!.box.x + 200, "case 13 c adjacent to b");

  // 14. Grid untouched
  const gridTree = frame("grid", { display: "grid", gridTemplate: "1fr 1fr", width: 800 }, [
    frame("ga", { flexGrow: 1, height: 40 }),
    frame("gb", { height: 40 }),
  ]);
  const rGrid = await renderDesignTree(gridTree, { width: 800, height: 720 });
  near(rGrid.nodes["ga"]!.box.width, 400, "case 14 grid first cell");
  near(rGrid.nodes["gb"]!.box.width, 400, "case 14 grid second cell");

  // 15. Over a cover image
  const coverTree = frame("cover", { display: "flex", flexDirection: "column", width: 800, height: 400, coverImage: COVER_DATA_URL }, [
    text("top", "Top"),
    frame("mid", { flexGrow: 1 }),
    text("bot", "Bottom"),
  ]);
  const rCover = await renderDesignTree(coverTree, { width: 800, height: 720 });
  near(rCover.nodes["bot"]!.box.y + rCover.nodes["bot"]!.box.height, 400, "case 15 bottom text edge");
  near(rCover.nodes["mid"]!.box.y, rCover.nodes["top"]!.box.y + rCover.nodes["top"]!.box.height, "case 15 mid top equals top bottom");

  // 16. Centred row keeps child's own height
  const centredRow = frame("centred", { display: "flex", flexDirection: "row", alignItems: "center", width: 800 }, [
    frame("fixed", { width: 100, height: 120 }),
    frame("grow", { flexGrow: 1 }, [text("line", "Single line")]),
  ]);
  const rCentred = await renderDesignTree(centredRow, { width: 800, height: 720 });
  const cGrow = rCentred.nodes["grow"]!.box;
  near(cGrow.width, 700, "case 16 growing width");
  assert.ok(cGrow.height < 40, `case 16 growing height < 40 (got ${cGrow.height})`);
  near(cGrow.y + cGrow.height / 2, 60, "case 16 vertically centred at 60");

  // 17. Stretching row stretches growing child
  const stretchRow = frame("stretch", { display: "flex", flexDirection: "row", width: 800 }, [
    frame("fixed", { width: 100, height: 120 }),
    frame("grow", { flexGrow: 1 }, [text("line", "Single line")]),
  ]);
  const rStretch = await renderDesignTree(stretchRow, { width: 800, height: 720 });
  near(rStretch.nodes["grow"]!.box.width, 700, "case 17 growing width");
  near(rStretch.nodes["grow"]!.box.height, 120, "case 17 stretched height");

  // 18. Text can grow
  const textGrow = frame("tg", { display: "flex", flexDirection: "column", width: 300, height: 300 }, [
    text("t1", "One"),
    text("t2", "Two", { flexGrow: 1 }),
    text("t3", "Three"),
  ]);
  const rText = await renderDesignTree(textGrow, { width: 300, height: 720 });
  near(rText.nodes["t3"]!.box.y + rText.nodes["t3"]!.box.height, 300, "case 18 last text bottom");

  // 19. Two special cases: absolute child with flexGrow, and maxWidth in row
  const absTree = frame("abs", { display: "flex", flexDirection: "column", width: 400, height: 600 }, [
    frame("first", { height: 100 }),
    frame("floating", { position: "absolute", x: 10, y: 10, width: 50, height: 50, flexGrow: 1 }),
    frame("last", { height: 50 }),
  ]);
  const rAbs = await renderDesignTree(absTree, { width: 800, height: 720 });
  near(rAbs.nodes["last"]!.box.y, 100, "case 19a last frame top ignores absolute growing sibling");

  const maxRow = frame("maxrow", { display: "flex", flexDirection: "row", width: 800 }, [
    frame("capped", { flexGrow: 1, maxWidth: 300, height: 40 }),
    frame("after", { width: 100, height: 40 }),
  ]);
  const rMax = await renderDesignTree(maxRow, { width: 800, height: 720 });
  near(rMax.nodes["capped"]!.box.width, 300, "case 19b capped width");
  near(rMax.nodes["after"]!.box.x, 300, "case 19b after left edge");

  console.log("[proof:flex-grow] Part B (9 Chromium layout cases) OK");
  return true;
}

async function main() {
  runPartA();
  const ranBrowser = await runPartB();
  if (!ranBrowser) return;
  console.log("[proof:flex-grow] ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
