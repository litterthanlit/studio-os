/** Where a page and a part of one stand in the editor. Plain sums, so they can be checked at any size. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { inWindow, laidOut, onBench, RAIL } from "../../prototypes/matter-editor/room.mjs";

/** The window of a page in Studio this large, as CodeEditor cuts it out. `beside` is the room of the app's other pages. */
const windowAt = (W: number, H: number, beside = RAIL.defaultWidth + 24) => ({ left: 20, top: H <= 750 ? 56 : 64, right: W - 20 - beside, bottom: H - 20 });
/** Nothing to move can come out as -0. */
const moved = (by: number[]) => by.map(n => n + 0);
const near = (a: number, b: number, what: string) => assert(Math.abs(a - b) < 0.01, `${what}: ${a}, expected ${b}`);

for (const [W, H, beside, scale] of [
  [1440, 900, 320, 0.75], [1440, 900, 0, 0.9722], [1280, 800, 320, 0.6389], [1280, 720, 320, 0.6389], [1920, 1080, 320, 1.0833], [2560, 1440, 320, 1.3333], [820, 1180, 0, 0.5417],
] as const) test(`a page fills its window at ${W} by ${H}${beside ? " beside the other pages" : ""}`, () => {
  const view = windowAt(W, H, beside), pageWidth = laidOut(view.right - view.left);
  const it = inWindow({ view, fit: 4000, pageWidth, zoom: 1, covered: 0 });
  const { factor, X, top } = it.place([0, 0]);
  near(factor, scale, "scale");
  near(X - (pageWidth * factor) / 2, view.left, "left edge");
  near(X + (pageWidth * factor) / 2, view.right, "right edge");
  near(top, view.top, "top");
  assert(it.least * factor >= view.bottom - view.top, "A short page reaches the lower edge too");
});

test("a page scrolls from its top to its end, and a short one stays", () => {
  const view = windowAt(1440, 900), sizes = { view, pageWidth: 1440, zoom: 1, covered: 0 };
  const long = inWindow({ ...sizes, fit: 4000 });
  assert.deepEqual(moved(long.hold([0, 500])), [0, 0]);
  const [, end] = long.hold([0, -Infinity]);
  near(long.place([0, end]).top + 4000 * long.factor, view.bottom, "end of the page");
  assert.deepEqual(moved(inWindow({ ...sizes, fit: 300 }).hold([40, -40])), [0, 0]);
});

test("a page that is zoomed in can be moved to each of its sides, and one that is zoomed out stays in the middle", () => {
  const view = windowAt(1440, 900), sizes = { view, pageWidth: 1440, fit: 4000, covered: 0 };
  const large = inWindow({ ...sizes, zoom: 2 }), left = large.place([Infinity, 0]), right = large.place([-Infinity, 0]);
  near(left.X - (1440 * left.factor) / 2, view.left, "left side");
  near(right.X + (1440 * right.factor) / 2, view.right, "right side");
  assert.equal(inWindow({ ...sizes, zoom: 0.5 }).place([200, 0]).X, (view.left + view.right) / 2);
});

test("a page can be pulled out from under the controls, and goes back without them", () => {
  const view = windowAt(1024, 768, 0), sizes = { view, pageWidth: 1440, fit: 4000, zoom: 1 };
  const under = inWindow({ ...sizes, covered: 320 });
  const [x, y] = under.hold([-900, 0]);
  assert.deepEqual(moved([x, y]), [-320, 0]);
  assert.deepEqual(moved(inWindow({ ...sizes, covered: 0 }).hold([x, y])), [0, 0]);
});

test("a phone's page keeps its size in a large window", () => {
  const { factor, least } = inWindow({ view: windowAt(1440, 900), fit: 300, pageWidth: 390, zoom: 1, covered: 0 });
  assert.deepEqual([factor, least], [1, 844]);
});

test("a part stands on its bench as it always did", () => {
  const sizes = { mobile: false, snug: false, whole: false, zoom: 1, sheet: 0, list: 0, panels: 296 };
  // A small part keeps its size, in the middle of what the controls leave.
  assert.deepEqual(onBench({ ...sizes, W: 1440, H: 900, top: 80, fit: 400, pageWidth: 816 }).place([0, 0]), { factor: 1, X: 580, top: 244, left: 0, right: 1440 });
  // A tall one gets smaller, but never too small to read.
  assert.equal(onBench({ ...sizes, W: 1440, H: 900, top: 80, fit: 1040, pageWidth: 816 }).factor, 0.7);
  assert.equal(onBench({ ...sizes, W: 1440, H: 900, top: 80, fit: 9000, pageWidth: 816 }).factor, 0.5);
  const phone = onBench({ ...sizes, W: 390, H: 844, top: undefined, mobile: true, whole: true, fit: 3000, pageWidth: 390, panels: 0 });
  near(phone.factor, 356 / 390, "a whole page on a phone");
  assert.equal(phone.least, 0, "Only a window has to be filled");
});
