import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
const baseUrl = `http://127.0.0.1:${Number(process.env.PORT || 3172)}/`;
(async () => {
  let engine = process.argv[2] || "chrome",
    mobile = engine !== "chrome";
  let browser = await (engine === "webkit"
    ? webkit.launch({ executablePath: webkit.executablePath() })
    : chromium.launch());
  let errors = [],
    requests = [];
  try {
    let ctx = await browser.newContext({
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 900 },
      isMobile: mobile,
      hasTouch: mobile,
      deviceScaleFactor: 1,
    });
    let p = await ctx.newPage();
    p.setDefaultTimeout(18000);
    p.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    p.on(
      "console",
      (e) => e.type() === "error" && console.log(e.text().slice(0, 200)),
    );
    p.on("request", (req) => {
      if (!req.url().startsWith("data:") && !req.url().startsWith(baseUrl))
        requests.push(req.url());
    });
    const step = async (text) => {
      console.log(text);
      await p.waitForTimeout(70);
    };
    const shot = (name) => p.screenshot({ path: engine + "-" + name + ".png" });
    const act = (l) => (mobile ? l.first().tap() : l.first().click());
    const txt = (x) => p.getByText(x, { exact: true });
    const btn = (x) => p.getByRole("button", { name: x, exact: true });
    const click = (x) => act(txt(x)),
      push = (x) => act(btn(x));
    const radius = () =>
      p.locator(".object .amount").evaluate((e) => e.style.borderRadius);
    const input = p.locator(".object input");
    const num = p.getByLabel("Radius value", { exact: true });
    const fill = async (v) => {
      await num.fill(String(v));
      await num.press("Enter");
    };
    await p.goto(baseUrl);
    await p.waitForSelector(".outline");
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(260);
    await shot("start");
    await step("edit does not submit");
    await act(p.locator(".object .send"));
    assert.equal(await p.locator(".dialog").count(), 0);
    await act(p.locator(".object .amount"));
    await step("type, theme persistence and simulate");
    await click("Interact");
    await input.fill("345.25");
    await push("Toggle theme (T)");
    assert.equal(await input.inputValue(), "345.25");
    await act(p.locator(".object .recipient"));
    await act(p.locator(".dialog .choice").filter({ hasText: "Luis Rivera" }));
    await act(p.locator(".object .send"));
    await click("Simulate");
    await p.locator(".object").getByText("Sent in demo").waitFor();
    await act(p.locator(".object .send"));
    await push("Toggle theme (T)");
    await click("Edit");
    await click("Tune");
    await click("Style");
    await step("direct manipulation, undo, redo");
    if (!mobile) {
      const r = await p.locator(".handle.west").boundingBox();
      await p.mouse.move(r.x + 18, r.y + 18);
      await p.mouse.down();
      await p.mouse.move(r.x + 31, r.y + 18, { steps: 10 });
      await p.mouse.up();
      assert.equal(await radius(), "29px");
      await push("Undo (⌘Z)");
      assert.equal(await radius(), "16px");
      await push("Redo (⇧⌘Z)");
      assert.equal(await radius(), "29px");
    }
    await fill(35);
    assert.equal(await radius(), "35px");
    await push("Fill #E3EBFF");
    await step("hold original");
    if (!mobile) {
      await p.keyboard.down("o");
      assert.equal(await radius(), "16px");
      await p.keyboard.up("o");
      assert.equal(await radius(), "35px");
    }
    await step("token, spring, capture");
    await click("This component");
    await click("Use shared token");
    await fill(27);
    assert.equal(
      await p.locator(".object .send").evaluate((e) => e.style.borderRadius),
      "27px",
    );
    await click("Motion");
    await act(p.getByText("Test press", { exact: false }));
    await p.waitForTimeout(680);
    await shot("motion");
    await push("Capture (C)");
    await p.getByLabel("Moment name").fill("Bloom");
    await act(p.locator(".dialog button[type=submit]"));
    await step("duplicate and compare independently");
    if (mobile) await click("Duplicate");
    else await push("Duplicate (⌘D)");
    await click("Style");
    await push("Fill #FFF0D9");
    await push(mobile ? "Compare" : "Compare versions");
    await p.waitForTimeout(150);
    assert.equal(await p.locator(".version").count(), 3);
    await p.locator(".version input").nth(1).fill("125");
    await p.locator(".version input").nth(2).fill("480");
    assert.equal(
      await p.locator(".version input").nth(1).inputValue(),
      "125.00",
    );
    await p.waitForTimeout(100);
    await shot("compare");
    await click("Edit variant B");
    await step("pin, restore, review");
    await push("Pin a note (L)");
    await act(p.locator(".object .amount"));
    await p.getByLabel("Your note").fill("A softer return");
    await click("Save pin");
    assert.equal(await p.locator(".pin").count(), 1);
    await act(p.locator(".pin"));
    await click("Done");
    if (mobile) {
      await push("Studio OS · Project menu");
      await click("Captures (1)");
    } else await push("Saved moments");
    await click("Restore");
    assert.equal(
      await p
        .locator(".object .amount")
        .evaluate((e) => e.style.backgroundColor),
      "rgb(227, 235, 255)",
    );
    await click("Keep");
    await p.waitForTimeout(180);
    await shot("review");
    await click("View CSS");
    assert.match(await p.locator("pre").innerText(), /--radius-control: 27px/);
    assert.equal(await txt("Open draft PR").count(), 0);
    await click("Approve");
    await click("Open draft PR");
    await txt("Draft PR preview").waitFor();
    await click("Done");
    await p.waitForTimeout(350);
    await p.reload();
    await p.waitForSelector(".outline");
    assert.equal(await radius(), "27px");
    await push("Studio OS · Project menu");
    await click("Restart prototype");
    await click("Restart");
    assert.equal(await radius(), "16px");
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
    console.log(engine, browser.version(), "passed");
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
    await browser
      .contexts()[0]
      ?.pages()[0]
      ?.screenshot({ path: engine + "-fail.png" });
  } finally {
    await browser.close();
  }
})();
