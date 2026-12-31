// From a directory with Playwright installed, run node qa-full.mjs and node qa-full.mjs webkit.
// Provide the prototype as ./Studio-Full-Editor.html or set MATTER_HTML to its path.
// Optional extra arguments name individual test groups, e.g. node qa-full.mjs webkit motion phone.
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";
const source = process.env.MATTER_HTML || resolve("Studio-Full-Editor.html");
const safari = process.argv.includes("webkit");
const wanted = process.argv
  .slice(2)
  .filter((s) => !["webkit", "chromium"].includes(s));
let failures = 0;
const pageURL = pathToFileURL(resolve(source)).href;
const startTime = Date.now();
const log = (...args) =>
  console.log(Math.round((Date.now() - startTime) / 100) / 10, ...args);
(async () => {
  const browser = safari
    ? await webkit.launch({ executablePath: webkit.executablePath() })
    : await chromium.launch();
  try {
    log(safari ? "WebKit" : "Chromium", browser.version());
    async function check(name, run, mob = false) {
      if (wanted.length && !wanted.includes(name)) return;
      const context = await browser.newContext({
        viewport: mob
          ? { width: 390, height: 844 }
          : { width: 1440, height: 900 },
        hasTouch: mob,
        isMobile: mob,
      });
      const p = await context.newPage();
      p.setDefaultTimeout(11000);
      p.setDefaultNavigationTimeout(17500);
      const errors = [],
        network = [];
      p.on("pageerror", (error) => errors.push(error.message.slice(0, 200)));
      await p.route("**/*", (route) => {
        const u = route.request().url();
        if (
          u.startsWith("file:") ||
          u.startsWith("blob:") ||
          u.startsWith("data:")
        )
          return route.continue();
        network.push(u.slice(0, 120));
        return route.abort();
      });
      try {
        await p.goto(pageURL);
        await p.locator(".object .recipient").waitFor();
        const btn = (name) => p.getByRole("button", { name, exact: true });
        const rail = (name) =>
          p.locator(".rail-tabs").getByRole("button", { name, exact: true });
        const click = (loc) => (mob ? loc.tap() : loc.click());
        const showAll = async () => {
          await click(rail("Style"));
          await click(btn("All properties"));
          await p.locator(".editor-inspector").waitFor();
        };
        const num = (label) =>
          p.locator('.editor-inspector input[aria-label="' + label + '"]');
        const set = async (label, n) => {
          const input = num(label);
          await input.scrollIntoViewIfNeeded();
          await input.fill(String(n));
          await input.blur();
          await p.waitForTimeout(70);
        };
        const part = (name) => p.locator(".object ." + name);
        const vals = (selector, property) =>
          p
            .locator(selector)
            .evaluateAll(
              (els, key) =>
                els.map((el) => parseFloat(getComputedStyle(el)[key])),
              property,
            );
        const metric = (name, prop) => vals(".object ." + name, prop);
        const recipient = part("recipient"),
          amount = part("amount"),
          rows = part("recent"),
          avatars = part("recent-avatar");
        const undo = btn("Undo (⌘Z)"),
          redo = btn("Redo (⇧⌘Z)");
        const radius = "borderTopLeftRadius";
        const r = () => metric("recipient", radius);
        const sides = () =>
          recipient.evaluate((el) =>
            ["Top", "Right", "Bottom", "Left"].map((s) =>
              parseFloat(getComputedStyle(el)["padding" + s]),
            ),
          );
        const drag = async (selector, dy, live) => {
          const h = p.locator(selector);
          await h.waitFor();
          const rect = await h.boundingBox();
          const scale = await rows
            .first()
            .evaluate(
              (el) => el.getBoundingClientRect().width / el.offsetWidth,
            );
          const x = rect.x + rect.width / 2,
            y = rect.y + rect.height / 2;
          if (!mob || safari) {
            await p.mouse.move(x, y);
            await p.mouse.down();
            await p.mouse.move(x, y + dy * scale, { steps: 5 });
            await p.waitForTimeout(40);
            await live();
            await p.mouse.up();
          } else {
            const client = await context.newCDPSession(p);
            const event = (type, points) =>
              client.send("Input.dispatchTouchEvent", {
                type,
                touchPoints: points,
              });
            await event("touchStart", [{ x, y }]);
            for (let k = 1; k <= 6; k++)
              await event("touchMove", [{ x, y: y + (dy * scale * k) / 6 }]);
            await p.waitForTimeout(80);
            await live();
            await event("touchEnd", []);
            await client.detach();
          }
        };
        const fit = async () => {
          const widths = await vals(".probes .transfer", "width");
          assert.deepEqual(widths, [390, 816]);
          const over = await p
            .locator(".probes .recent")
            .evaluateAll(
              (els) =>
                els.filter(
                  (r) =>
                    r.scrollWidth > r.clientWidth + 1 ||
                    r.scrollHeight > r.clientHeight + 1,
                ).length,
            );
          assert.equal(over, 0);
        };
        const keep = async () => {
          await btn("Keep").click();
          await btn("View CSS").click();
          const result = await p.locator(".dialog pre").textContent();
          await p.waitForTimeout(325);
          await btn("Keep playing").click();
          return result;
        };
        // The panel opens on Layout. The full inspector is one step into Style.
        assert.equal(
          await p.locator(".rail-tabs .current").innerText(),
          "Layout",
        );
        assert.equal(await p.locator(".editor-inspector").count(), 0);
        await showAll();
        await run({
          p,
          btn,
          rail,
          num,
          set,
          part,
          vals,
          metric,
          recipient,
          amount,
          rows,
          avatars,
          undo,
          redo,
          radius,
          r,
          sides,
          drag,
          fit,
          keep,
          click,
        });
        assert.deepEqual(errors, []);
        assert.deepEqual(network, []);
        log("PASS", name);
      } catch (e) {
        failures++;
        log(
          "FAIL",
          name,
          e.stack?.split("\n").slice(0, 8).join("\n"),
          JSON.stringify(errors),
          JSON.stringify(network),
        );
      } finally {
        await context.close();
      }
    }
    await check("overview", async ({ p, rail, num, undo }) => {
      const sections = await p
        .locator(".editor-inspector [data-inspector-section]")
        .evaluateAll((els) => els.map((e) => e.dataset.inspectorSection));
      const inputLabels = await p
        .locator(".editor-inspector input")
        .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
      const name = await p.locator(".inshead").innerText();
      log(
        "selection",
        name,
        "sections",
        sections.join("|"),
        "fields",
        inputLabels.join("|"),
      );
      assert.match(name, /Recipient/);
      assert(await rail("Style").isVisible());
      assert(await num("Corner radius").isVisible());
      assert(await undo.isDisabled());
      for (const section of ["Size", "Layout", "Appearance", "Fill", "Border"])
        assert(sections.includes(section), section);
    });
    await check(
      "radius",
      async ({ p, btn, undo, redo, r, radius, metric, set, vals, keep }) => {
        assert.deepEqual(await r(), [16]);
        await set("Corner radius", 27);
        assert.deepEqual(await r(), [27]);
        assert.deepEqual(await metric("amount", radius), [16]);
        await undo.click();
        assert.deepEqual(await r(), [16]);
        assert(await undo.isDisabled());
        await redo.click();
        assert.deepEqual(await r(), [27]);
        await p.keyboard.down("o");
        assert.deepEqual(await r(), [16]);
        await p.keyboard.up("o");
        assert.deepEqual(await r(), [27]);
        await btn("Compare versions").click();
        assert.deepEqual(await vals(".version .recipient", radius), [16, 27]);
        await p.locator(".version.current .editchoice").click();
        const css = await keep();
        log("kept radius", css);
        assert.match(css, /border-radius:\s*27px/);
        await p.reload();
        await p.locator(".object .recipient").waitFor();
        assert.deepEqual(await r(), [27]);
        assert(await btn("Review").isVisible());
      },
    );
    await check("padding", async ({ btn, sides, set, undo, redo, keep, p }) => {
      assert.deepEqual(await sides(), [16, 16, 16, 16]);
      await btn("Edit each padding side").click();
      await set("Left padding", 28);
      assert.deepEqual(await sides(), [16, 16, 16, 28]);
      await undo.click();
      assert.deepEqual(await sides(), [16, 16, 16, 16]);
      await redo.click();
      assert.deepEqual(await sides(), [16, 16, 16, 28]);
      const css = await keep();
      log("kept padding", css);
      assert.match(css, /padding-left:\s*28px|padding:\s*16px 16px 16px 28px/);
      await p.reload();
      await p.locator(".object .recipient").waitFor();
      assert.deepEqual(await sides(), [16, 16, 16, 28]);
    });
    await check("scrub", async ({ p, num, r, undo }) => {
      const field = num("Corner radius");
      await field.scrollIntoViewIfNeeded();
      const box = await field.boundingBox();
      const x = box.x + box.width / 2,
        y = box.y + box.height / 2;
      for (const pause of [0, 650]) {
        await p.mouse.move(x, y);
        await p.mouse.down();
        await p.mouse.move(x + 9, y, { steps: 4 });
        if (pause) await p.waitForTimeout(pause);
        await p.mouse.move(x + 18, y, { steps: 4 });
        await p.mouse.up();
        log("scrub 16+18, pause", pause, await r());
        assert.deepEqual(await r(), [34]);
        await undo.click();
        assert.deepEqual(await r(), [16]);
        assert(await undo.isDisabled());
      }
    });
    await check(
      "linked",
      async ({ p, rows, metric, drag, undo, redo, fit, keep, btn }) => {
        await rows.first().click();
        await p.getByText("All 2 change together", { exact: true }).waitFor();
        assert.equal(await rows.last().getAttribute("data-twin"), "true");
        const heights = () => metric("recent", "height");
        await drag(".h-size", 20, async () =>
          assert.deepEqual(await heights(), [64, 64]),
        );
        await fit();
        await undo.click();
        assert.deepEqual(await heights(), [44, 44]);
        assert(await undo.isDisabled());
        await redo.click();
        assert.deepEqual(await heights(), [64, 64]);
        const css = await keep();
        log("kept rows", css);
        assert.equal((css.match(/height:\s*64px/g) || []).length, 1);
        assert(!css.includes("data-copy"));
        await btn("Only this one").click();
        await drag(".h-size", 8, async () =>
          assert.deepEqual(await heights(), [72, 64]),
        );
        const one = await keep();
        log("kept override", one);
        assert(one.includes("tx-308"));
        assert(!one.includes("tx-407"));
        await p.reload();
        await rows.first().waitFor();
        assert.deepEqual(await heights(), [72, 64]);
      },
    );
    await check(
      "linked-inspector",
      async ({ p, rows, rail, metric, btn, num, set, keep, radius }) => {
        await rows.first().click();
        await rail("Style").click();
        log(
          "row controls",
          await p
            .locator(".editor-inspector input")
            .evaluateAll((els) =>
              els.map((el) => el.getAttribute("aria-label")).join("|"),
            ),
        );
        assert.equal(await num("Corner radius").inputValue(), "8");
        await set("Corner radius", 12);
        assert.deepEqual(await metric("recent", radius), [12, 12]);
        await btn("Only this one").click();
        await set("Corner radius", 18);
        assert.deepEqual(await metric("recent", radius), [18, 12]);
        const css = await keep();
        log("kept one corner", css);
        assert(css.includes("tx-308"));
        assert(!css.includes("tx-407"));
      },
    );
    await check("layout", async ({ p, rail, btn, fit }) => {
      await rail("Layout").click();
      const order = () =>
        p
          .locator(".object .stack > [data-k]")
          .evaluateAll((els) => els.map((e) => e.dataset.k));
      assert.deepEqual(await order(), [
        "wallet",
        "activity",
        "amount",
        "person",
        "send",
      ]);
      await btn("Move earlier (Alt + ↑)").click();
      assert.deepEqual(await order(), [
        "wallet",
        "activity",
        "person",
        "amount",
        "send",
      ]);
      await btn("Stack").click();
      assert(await p.locator(".object .transfer.stacked").isVisible());
      await btn("Columns").click();
      assert(await p.locator(".object .transfer.split").isVisible());
      const gap = p.getByLabel("Gap value", { exact: true });
      await gap.fill("20");
      await gap.press("Enter");
      assert.equal(
        await p
          .locator(".object .stack")
          .first()
          .evaluate((el) => getComputedStyle(el).gap),
        "20px",
      );
      await fit();
      await rail("Style").click();
      assert(await p.locator(".editor-inspector").isVisible());
    });
    await check("interact", async ({ p, btn, r, set }) => {
      await set("Corner radius", 23);
      await btn("Interact (I)").click();
      const amount = p.locator(".object input[aria-label='Transfer amount']");
      await amount.fill("85.43");
      await amount.press("Enter");
      await btn("Edit (E)").click();
      assert.equal(await amount.inputValue(), "85.43");
      assert.deepEqual(await r(), [23]);
      await p.locator(".object .recent").last().click();
      assert.equal(await amount.inputValue(), "85.43");
      await btn("Interact (I)").click();
      await p.locator(".object .recent").last().click();
      assert.equal(await amount.inputValue(), "65.00");
    });
    await check("zero", async ({ set, r, metric, num }) => {
      await set("Corner radius", 0);
      const a = await r();
      log("zero radius", a, "control", await num("Corner radius").inputValue());
      await set("Opacity", 40);
      const b = await metric("recipient", "opacity");
      await set("Opacity", 100);
      const c = await metric("recipient", "opacity");
      log(
        "opacity low/full",
        b,
        c,
        "control",
        await num("Opacity").inputValue(),
      );
      assert.deepEqual([a, b, c], [[0], [0.4], [1]]);
    });
    await check("corners", async ({ btn, set, r, metric, undo, keep }) => {
      await btn("Radius per corner").click();
      await set("Top left radius", 28);
      assert.deepEqual(await r(), [28]);
      assert.deepEqual(await metric("recipient", "borderTopRightRadius"), [16]);
      log("per-corner", await keep());
      await undo.click();
      await undo.click();
      assert.deepEqual(await r(), [16]);
    });
    await check("states", async ({ p, set, r, keep, btn }) => {
      const tabs = (name) =>
        p
          .locator('[data-inspector-state-bar] button[role="tab"]')
          .filter({ hasText: name });
      await tabs("Hover").click();
      await set("Corner radius", 31);
      log("hover", await r());
      assert.deepEqual(await r(), [31]);
      await tabs("Default").click();
      assert.deepEqual(await r(), [16]);
      await btn("Interact (I)").click();
      await p.locator(".object .recipient").hover();
      await p.waitForTimeout(300);
      assert.deepEqual(await r(), [31]);
      await btn("Edit (E)").click();
      const css = await keep();
      log("state CSS", css);
      assert(css.includes(":hover"));
    });
    await check("text", async ({ p, set, btn, keep }) => {
      await btn("Recipient label").click();
      const label = p.locator(".object .recipient label");
      await set("Font size", 21);
      assert.equal(
        await label.evaluate((el) => getComputedStyle(el).fontSize),
        "21px",
      );
      log(
        "text input",
        await p
          .locator(".editor-inspector textarea")
          .evaluateAll((els) => els.map((e) => e.getAttribute("aria-label"))),
      );
      log("label CSS", await keep());
    });
    await check("motion", async ({ p, btn, recipient }) => {
      await recipient.evaluate((el) => {
        window.motionEvents = [];
        el.addEventListener("animationstart", (e) =>
          window.motionEvents.push(e.animationName),
        );
      });
      await btn("Add motion").click();
      await p.waitForTimeout(1000);
      const before = await p.evaluate(() => window.motionEvents.length);
      await btn("Replay motion").click();
      await p.waitForTimeout(500);
      log(
        "animation starts",
        before,
        await p.evaluate(() => window.motionEvents),
      );
      assert.equal(
        await p.evaluate(() => window.motionEvents.length),
        before + 1,
      );
    });
    await check("invalid-amount", async ({ p, btn }) => {
      await p.locator(".object .send").click();
      await btn("Button label").click();
      await btn("Interact (I)").click();
      await p.locator(".object input[aria-label='Transfer amount']").fill("");
      await btn("Edit (E)").click();
      assert(!(await btn("Button label").isVisible()));
      assert.equal(await p.locator(".editor-inspector").count(), 1);
    });
    await check("wide-screen", async ({ p, btn, set, undo }) => {
      await p.locator(".object .headline").click();
      await set("Width", 900);
      const fit = () => p.locator(".rail-fit").innerText();
      assert.match(await fit(), /overflow.*390/);
      await btn("Keep").click();
      assert(!(await p.locator(".dialog.review").isVisible()));
      await undo.click();
      assert.match(await fit(), /Fits/);
    });
    await check("mixed-scope", async ({ p, set, btn, metric }) => {
      await p.locator(".object .recent").first().click();
      await set("Height", 112);
      assert.deepEqual(await metric("recent", "height"), [112, 112]);
      await btn("Only this one").click();
      await set("Height", 72);
      assert.deepEqual(await metric("recent", "height"), [72, 112]);
      await btn("All 2").click();
      await p
        .locator('[data-inspector-state-bar] button[role="tab"]')
        .filter({ hasText: "Hover" })
        .click();
      await set("Opacity", 20);
      assert.deepEqual(await metric("recent", "opacity"), [0.2, 0.2]);
    });
    await check("safety", async ({ p, set, btn, undo }) => {
      await set("Width", 620);
      const status = await p.locator(".rail-fit").innerText();
      log("overflow status", status);
      assert.match(status, /overflows|overlap/);
      await btn("Keep").click();
      assert(!(await p.locator(".dialog.review").isVisible()));
      await undo.click();
    });
    await check("drag-tracks", async ({ p, rows, btn }) => {
      const card = p.locator(".object .transfer");
      await rows.first().click();
      await btn("Main controls").click();
      await p.waitForTimeout(350);
      const top = (await card.boundingBox()).y;
      const grip = p.locator(".h-size");
      const at = async () => {
        const r = await grip.boundingBox();
        return [r.x + r.width / 2, r.y + r.height / 2];
      };
      const [x, y] = await at();
      await p.mouse.move(x, y);
      await p.mouse.down();
      for (const dy of [30, 90, 60]) {
        await p.mouse.move(x, y + dy, { steps: 4 });
        await p.waitForTimeout(60);
        assert(
          Math.abs((await at())[1] - (y + dy)) <= 1.5,
          "handle left the pointer",
        );
        assert.equal((await card.boundingBox()).y, top);
      }
      await p.mouse.up();
    });
    await check("canvas", async ({ p, btn }) => {
      const card = p.locator(".object .transfer");
      const a = await card.boundingBox();
      const spot = [a.x + a.width * 0.25, a.y + a.height * 0.7];
      await p.mouse.move(...spot);
      await p.keyboard.down("Control");
      for (let i = 0; i < 4; i++) await p.mouse.wheel(0, -30);
      await p.keyboard.up("Control");
      await p.waitForTimeout(80);
      const z = await card.boundingBox();
      assert(z.width > a.width * 1.5);
      assert(Math.abs((spot[0] - z.x) / z.width - 0.25) < 0.004);
      assert(Math.abs((spot[1] - z.y) / z.height - 0.7) < 0.004);
      await p.mouse.wheel(40, 25);
      await p.waitForTimeout(80);
      const moved = await card.boundingBox();
      assert(
        Math.abs(z.x - moved.x - 40) < 1 && Math.abs(z.y - moved.y - 25) < 1,
      );
      await btn("Fit to view").click();
      await p.waitForTimeout(400);
      const back = await card.boundingBox();
      assert(Math.abs(back.x - a.x) < 1 && Math.abs(back.width - a.width) < 1);
    });
    await check("side-panel", async ({ p, btn }) => {
      for (const [width, height] of [
        [560, 720],
        [620, 800],
        [760, 900],
      ]) {
        await p.setViewportSize({ width, height });
        await p.waitForTimeout(400);
        const box = async (s) => {
          const r = await p.locator(s).first().boundingBox();
          return { l: r.x, r: r.x + r.width, t: r.y, b: r.y + r.height };
        };
        const all = {
          project: await box(".project"),
          modes: await box("header .modes"),
          actions: await box(".actions"),
          screen: await box(".object .transfer"),
          panel: await box(".inspector"),
          zoom: await box(".zoom"),
          tools: await box(".tools"),
          helper: await box(".helper"),
        };
        const names = Object.keys(all);
        for (const n of names) {
          const o = all[n];
          assert(o.l >= 0 && o.t >= 0 && o.r <= width && o.b <= height, n);
          for (const m of names.slice(names.indexOf(n) + 1)) {
            const q = all[m];
            assert(
              o.r <= q.l || q.r <= o.l || o.b <= q.t || q.b <= o.t,
              `${n} covers ${m} at ${width}`,
            );
          }
        }
        const field = p.locator(".object .transfer");
        assert((await field.boundingBox()).width > 200);
        assert(await btn("Keep").isVisible());
      }
    });
    await check(
      "phone",
      async ({ p, rows, rail, metric, drag, undo, r, fit, set, click }) => {
        assert(await rail("Style").isVisible());
        const panel = await p.locator(".inspector").boundingBox();
        log("phone panel", panel);
        assert(
          panel.x >= 0 &&
            panel.x + panel.width <= 391 &&
            panel.y + panel.height <= 845,
        );
        await set("Corner radius", 29);
        assert.deepEqual(await r(), [29]);
        await click(rows.first());
        await drag(".h-size", 20, async () => {
          const [a, b] = await metric("recent", "height");
          log("phone rows during drag", a, b);
          assert(Math.abs(a - 64) < 3 && a === b);
        });
        await click(undo);
        assert.deepEqual(await metric("recent", "height"), [44, 44]);
        await fit();
        await click(rows.last().locator(".recent-avatar"));
        await drag(".h-size", 8, async () => {
          const [a, b] = await metric("recent-avatar", "width");
          log("phone avatars during drag", a, b);
          assert(Math.abs(a - 40) < 3 && a === b);
        });
        await fit();
      },
      true,
    );
  } finally {
    await browser.close();
  }
  if (failures) process.exitCode = 1;
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
