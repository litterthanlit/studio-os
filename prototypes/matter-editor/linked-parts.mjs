import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";

const safari = process.argv[2] === "webkit";
const browser = await (safari
  ? webkit.launch({ executablePath: webkit.executablePath() })
  : chromium.launch({
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(7500);
const url = "http://matter.test/";
const singleUrl = "http://single.matter.test/";
const errors = [];
const external = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.route("**/*", (route) => {
  if (
    [url, singleUrl].includes(route.request().url()) &&
    route.request().isNavigationRequest()
  )
    return route.fulfill({
      path: resolve("Studio-Full-Editor.html"),
      contentType: "text/html",
    });
  external.push(route.request().url());
  return route.abort();
});
const btn = (name) => page.getByRole("button", { name, exact: true });
const rows = page.locator(".object .recent");
const avatars = page.locator(".object .recent-avatar");
const undo = btn("Undo (⌘Z)");
const values = (parts, key) =>
  parts.evaluateAll(
    (els, prop) => els.map((el) => parseFloat(getComputedStyle(el)[prop])),
    key,
  );
const checkRows = async (expected) =>
  assert.deepEqual(await values(rows, "height"), expected);
const fit = async (expected) => {
  await page.getByText("Fits at 390 and 816 px", { exact: true }).waitFor();
  assert.deepEqual(
    await values(page.locator(".probes .transfer"), "width"),
    [390, 816],
  );
  assert.deepEqual(await values(page.locator(".probes .recent"), "height"), [
    ...expected,
    ...expected,
  ]);
  assert.equal(
    await page
      .locator(".probes .recent")
      .evaluateAll((els) =>
        els.every(
          (r) =>
            r.scrollWidth <= r.clientWidth + 1 &&
            r.scrollHeight <= r.clientHeight + 1,
        ),
      ),
    true,
  );
};
const typed = async (label, n) => {
  const input = page.getByLabel(label + " value", { exact: true });
  await input.fill(String(n));
  await input.press("Enter");
};
const handle = (name) => page.locator(".h-" + name);
async function drag(name, delta, during, back = false) {
  const button = handle(name);
  await button.waitFor();
  const { x, y, width, height } = await button.boundingBox();
  const cx = x + width / 2,
    cy = y + height / 2;
  const scale = await rows
    .first()
    .evaluate((el) => el.getBoundingClientRect().width / el.offsetWidth);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(
    cx + (name === "size" ? 0 : delta * scale),
    cy + (name === "size" ? delta * scale : 0),
    { steps: 6 },
  );
  await during();
  if (back) await page.mouse.move(cx, cy, { steps: 5 });
  await page.mouse.up();
}
const stored = () =>
  page.evaluate(() =>
    JSON.parse(localStorage.getItem("studio-matter-full-v1")),
  );
async function keepAndCheck(target, h) {
  await btn("Keep").click();
  await page.getByText("1 change", { exact: true }).waitFor();
  await btn("View CSS").click();
  const css = ".transfer-card " + target + " {\n  height: " + h + "px;\n}";
  assert.equal(await page.locator(".dialog pre").textContent(), css);
  await page.waitForFunction(
    (text) =>
      JSON.parse(localStorage.getItem("studio-matter-full-v1"))?.kept
        ?.source === text,
    css,
  );
  // Apply the exact saved rule to fresh markup in reverse order.
  const actual = await page.evaluate((text) => {
    const card = document
      .querySelector(".object .transfer-card")
      .cloneNode(true);
    card.removeAttribute("data-frame");
    const parent = card.querySelector(".activity");
    parent.append(parent.querySelector(".recent"));
    const sheet = document.createElement("style");
    sheet.textContent = text;
    document.body.append(card, sheet);
    const heights = [...card.querySelectorAll(".recent")].map(
      (r) => r.offsetHeight,
    );
    card.remove();
    sheet.remove();
    return heights;
  }, css);
  assert.deepEqual(actual, target.includes("data-copy") ? [h, 44] : [h, h]);
  await btn("Keep playing").click();
}
try {
  await page.goto(url);
  await rows.first().click();
  await page.getByText("All 2 change together", { exact: true }).waitFor();
  assert.equal(await rows.last().getAttribute("data-twin"), "true");
  assert.equal(await page.locator("[data-twin]").count(), 1);
  await checkRows([44, 44]);
  await drag("size", 20, () => checkRows([64, 64]));
  await fit([64, 64]);
  await undo.click();
  await checkRows([44, 44]);
  assert(await undo.isDisabled());
  await btn("Redo (⇧⌘Z)").click();
  await page.keyboard.down("o");
  await checkRows([44, 44]);
  await page.keyboard.up("o");
  await checkRows([64, 64]);
  await btn("Compare versions").click();
  assert.deepEqual(
    await values(page.locator(".version .recent"), "height"),
    [44, 44, 64, 64],
  );
  await page.locator(".version.current .editchoice").click();
  await keepAndCheck('[data-src="recent-row"]', 64);
  await page.reload();
  await rows.first().waitFor();
  await checkRows([64, 64]);
  assert.equal((await stored()).kept.repeats["recent-row"].all.size, 64);
  console.log(
    "Linked drag, undo, original, compare, one saved rule and reload passed",
  );

  // Isolate storage from the previous page's pending autosave. Each case
  // still reloads on its own origin to check the actual persisted draft.
  await page.goto(singleUrl);
  await rows.last().waitFor();
  await checkRows([44, 44]);
  await rows.last().click();
  await btn("Only this one").click();
  assert.equal(await page.locator("[data-twin]").count(), 0);
  await drag("size", 14, () => checkRows([44, 58]));
  await btn("All 2").click();
  await drag("size", 12, () => checkRows([70, 70]), true);
  await checkRows([44, 58]);
  await keepAndCheck('[data-src="recent-row"][data-copy="tx-407"]', 58);
  await page.reload();
  await rows.first().waitFor();
  await checkRows([44, 58]);
  await rows.first().click();
  await fit([44, 58]);
  console.log("Only this one, drag back, reordered source and reload passed");

  await btn("Tune").click();
  for (const [src, elements, specs] of [
    [
      "row",
      rows,
      [
        ["size", "Height", "height", 16, 62],
        ["pad", "Padding", "paddingLeft", 10, 8],
        ["radius", "Corner", "borderTopLeftRadius", 6, 4],
      ],
    ],
    [
      "avatar",
      avatars,
      [
        ["size", "Size", "width", 6, 40],
        ["pad", "Padding", "paddingLeft", 3, 2],
        ["radius", "Corner", "borderTopLeftRadius", -8, 6],
      ],
    ],
  ]) {
    await elements.first().click();
    await page.getByText("All 2 change together", { exact: true }).waitFor();
    assert.equal(await elements.last().getAttribute("data-twin"), "true");
    for (const [key, label, prop, delta, entry] of specs) {
      const initial = (await values(elements, prop))[0];
      const check = async (v) =>
        assert.deepEqual(
          await values(elements, prop),
          [v, v],
          src + " " + label,
        );
      await drag(key, delta, () => check(initial + delta));
      await typed(label, entry);
      await check(entry);
      await handle(key).press("ArrowUp");
      await check(entry + 1);
      await undo.click();
      await check(entry);
    }
    await fit([62, 62]);
  }
  assert.deepEqual(await values(avatars, "height"), [40, 40]);
  assert.equal(await page.locator(".object .recipient [data-src]").count(), 0);
  await btn("Only this one").click();
  await typed("Size", 24);
  assert.deepEqual(await values(avatars, "width"), [24, 40]);
  console.log(
    "All six handles passed live drag, numeric input, keyboard and undo",
  );

  const amount = page.locator(".object .amount"),
    recipient = page.locator(".object .recipient");
  const radius = "borderTopLeftRadius";
  await amount.click();
  await typed("Radius", 8);
  assert.deepEqual(await values(recipient, radius), [16]);
  await recipient.click();
  await typed("Radius", 11);
  assert.deepEqual(await values(amount, radius), [8]);
  await rows.first().click();
  await btn("Phone · 390 px").click();
  await fit([62, 62]);
  await btn("Desktop · 816 px").click();
  await fit([62, 62]);
  await btn("Phone · 390 px").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await rows.first().click();
  await fit([62, 62]);
  await btn("Avatar").click();
  for (const key of ["size", "pad", "radius"]) {
    assert(
      await handle(key).evaluate((el) => {
        const r = el.getBoundingClientRect();
        return (
          r.width >= 44 &&
          r.height >= 44 &&
          document.elementFromPoint(
            r.left + r.width / 2,
            r.top + r.height / 2,
          ) === el
        );
      }),
      "Mobile handle blocked: " + key,
    );
  }
  await drag("size", 8, async () => {
    const [a, b] = await values(avatars, "width");
    assert.equal(a, b);
    assert(a > 24);
  });
  await fit([62, 62]);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log(
    "Independent fields, 390/816 fit, phone handles and offline operation passed",
  );
} finally {
  await browser.close();
}
