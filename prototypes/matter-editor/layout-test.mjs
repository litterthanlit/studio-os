import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
const baseUrl = `http://127.0.0.1:${Number(process.env.PORT || 3172)}/`;
const mode = process.argv[2] || "chrome",
  mobile = mode !== "chrome";
(async () => {
  let browser = await (mode === "webkit" ? webkit : chromium).launch({
    executablePath: (process.argv[2] === "webkit"
      ? webkit
      : chromium
    ).executablePath(),
  });
  let p;
  try {
    p = await browser.newPage({
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 900 },
      isMobile: mobile,
      hasTouch: mobile,
      deviceScaleFactor: 1,
    });
    const err = [];
    p.on("pageerror", (e) => {
      err.push(e.message);
      console.error(e.message);
    });
    p.on("request", (req) => {
      if (!req.url().startsWith("data:") && !req.url().startsWith(baseUrl))
        err.push(req.url());
    });
    p.setDefaultTimeout(7500);
    const q = (s) => p.locator(s);
    const act = (l) => (mobile ? l.first().tap() : l.first().click());
    const btn = (name) => act(p.getByRole("button", { name, exact: true })),
      click = (name) => act(p.getByText(name, { exact: true }));
    const order = () =>
      q(".object .flow .part").evaluateAll((xs) =>
        xs.map((el) => el.dataset.k).join(" "),
      );
    const centre = async (s) => {
      const r = await q(s).boundingBox();
      return {
        x: r.x + r.width * (s === ".object .recipient" ? 0.72 : 0.5),
        y: r.y + r.height / 2,
      };
    };
    const session =
      mobile && mode === "mobile" ? await p.context().newCDPSession(p) : null;
    async function drag(from, to, abort = false) {
      const a = await centre(from),
        b = typeof to === "string" ? await centre(to) : to;
      if (session) {
        const touch = (type, pos) =>
          session.send("Input.dispatchTouchEvent", {
            type,
            touchPoints: pos ? [pos] : [],
          });
        await touch("touchStart", a);
        await touch("touchMove", { x: a.x + 2, y: a.y - 10 });
        await touch("touchMove", b);
        await p.waitForTimeout(100);
        await touch(abort ? "touchCancel" : "touchEnd");
      } else {
        await p.mouse.move(a.x, a.y);
        await p.mouse.down();
        await p.mouse.move(b.x, b.y, { steps: 10 });
        await p.waitForTimeout(100);
        if (!abort && !mobile) await p.screenshot({ path: "drag.png" });
        if (abort) await p.keyboard.press("Escape");
        await p.mouse.up();
      }
      await p.waitForTimeout(180);
    }
    const original = "wallet activity amount person send",
      moved = "wallet activity person amount send";
    const input = q(".object .amount input");
    const url = baseUrl;
    await p.goto(url + "?intent=layout&focus=person");
    await q(".outline").waitFor();
    assert.equal(await order(), original);
    assert.equal(await q(".object .chosen").getAttribute("data-k"), "person");
    await click("Interact");
    await input.fill("888.88");
    await input.blur();
    await click("Edit");
    await btn("Pin a note (L)");
    await act(q(".object .recipient"));
    await p.getByLabel("Your note").fill("Keep this attached");
    await click("Save pin");
    await drag(".object .recipient", ".object .amount");
    assert.equal(await order(), moved);
    assert.equal(await input.inputValue(), "888.88");
    assert.equal(await q(".object .recipient .pin").count(), 1);
    await p.screenshot({ path: mode + "-moved.png" });
    console.log("Reorder on stage + form state + note OK");
    await btn("Undo (⌘Z)");
    assert.equal(await order(), original);
    await btn("Redo (⇧⌘Z)");
    assert.equal(await order(), moved);
    await drag(".object .recipient", ".object .amount", true);
    assert.equal(await order(), moved);
    await drag(".object .recipient", { x: 1, y: 1 });
    assert.equal(await order(), moved);
    await drag(".object .send", ".object .amount");
    assert.equal(await order(), moved);
    await p.waitForTimeout(120);
    await btn("Select Recipient");
    await btn("Move later (Alt + ↓)");
    assert.equal(await order(), original);
    if (!mobile) {
      await p.keyboard.press("Alt+ArrowUp");
      assert.equal(await order(), moved);
      await drag(
        '[data-layer="person"] .layername',
        '[data-layer="amount"] .layername',
      );
      assert.equal(await order(), original);
      await drag(".dragTab", ".object .amount");
    } else {
      await btn("Move earlier (Alt + ↑)");
    }
    assert.equal(await order(), moved);
    console.log(
      "Outside drop, Escape/Touch cancel, undo, redo, pinned Send, move buttons OK",
    );
    await btn("Phone · 390 px");
    assert.equal(await order(), moved);
    assert.ok(await q(".object .transfer.stacked").count());
    await btn("Desktop · 816 px");
    assert.ok(await q(".object .transfer.split").count());
    await click("Stack");
    assert.ok(await q(".object .transfer.stacked").count());
    await click("Columns");
    const gap = p.getByLabel("Gap value", { exact: true });
    await gap.fill("24");
    await gap.press("Enter");
    assert.equal(
      await q(".object .flow").evaluate((x) => getComputedStyle(x).rowGap),
      "24px",
    );
    await click("Keep");
    await q(".orderdiff").waitFor();
    await click("View code");
    assert.match(await q(".dialog pre").innerText(), /person[^]*amount/);
    await click("Keep playing");
    await btn("Select Recipient");
    await btn("Move later (Alt + ↓)");
    assert.equal(await order(), original);
    await p.getByRole("button", { name: "Keep", exact: true }).waitFor();
    await p.waitForTimeout(300);
    await p.reload();
    assert.equal(await input.inputValue(), "888.88");
    assert.equal(await order(), original);
    console.log("Phone + desktop + review + invalidation + reload OK");
    await p.goto(url + "?intent=motion&focus=send");
    await q(".inspectscroll .tabs .current").waitFor();
    assert.equal(
      await q(".inspectscroll .tabs .current").innerText(),
      "Motion",
    );
    assert.equal(await q(".object .chosen").getAttribute("data-k"), "send");
    await p.goto(url + "?intent=style&focus=amount");
    await q(".rail-tabs .current").waitFor();
    assert.equal(await q(".rail-tabs .current").innerText(), "Design");
    await btn("Tune");
    assert.equal(await q(".inspectscroll .tabs .current").innerText(), "Style");
    const set = async (name, v) => {
      const a = p.getByLabel(name + " value", { exact: true });
      await a.fill(String(v));
      await a.press("Enter");
    };
    await set("Type size", 52);
    await set("Padding", 32);
    await btn("Select part");
    await btn("Transfer screen");
    await set("Padding", 36);
    await click("Keep");
    await q(".checks.issue").waitFor();
    assert.equal(await q(".dialog").count(), 0);
    await btn("Undo (⌘Z)");
    await btn("Undo (⌘Z)");
    await btn("Undo (⌘Z)");
    assert.equal(await q(".checks.issue").count(), 0);
    assert.deepEqual(err, []);
    console.log("Intent handoff, overflow blocks Keep, recovery OK", mode);
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
    await p?.screenshot({ path: mode + "-fail-stage.png" }).catch(() => {});
  } finally {
    await browser.close();
  }
})();
