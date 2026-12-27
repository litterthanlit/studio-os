import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import assert from "node:assert/strict";
(async () => {
  const b = await chromium.launch();
  try {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await c.newPage();
    const errors = [];
    p.setDefaultTimeout(7500);
    p.on("pageerror", (e) => errors.push(e.message));
    await c.setOffline(true);
    await p.goto(
      pathToFileURL(process.cwd() + "/Studio-Full-Editor.html").href,
    );
    await p.waitForSelector(".object .chosen");
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(300);
    await p.screenshot({ path: "Studio-Full-Editor.png" });
    for (const [tab, k] of [
      ["Motion", "send"],
      ["Design", "wallet"],
      ["Layout", "person"],
    ]) {
      await p.getByRole("button", { name: "Studio OS · Project menu" }).click();
      await p.getByText("Try an agent request").click();
      await p.locator(".brief").filter({ hasText: tab }).first().click();
      assert.equal(
        await p.locator(".rail-tabs .current").innerText(),
        tab === "Motion" ? "Tune" : tab,
      );
      if (tab === "Motion")
        assert.equal(
          await p.locator(".inspectscroll .tabs .current").innerText(),
          tab,
        );
      assert.equal(
        await p.locator(".object .chosen").getAttribute("data-k"),
        k,
      );
    }
    await p.getByRole("button", { name: "Move earlier (Alt + ↑)" }).click();
    await p.getByRole("button", { name: "Phone · 390 px" }).click();
    await p.getByRole("button", { name: "Interact (I)" }).click();
    await p.locator(".object .recent").first().click();
    assert.equal(await p.locator(".object input").inputValue(), "120.00");
    await p.getByRole("button", { name: "Edit (E)" }).click();
    await p.getByRole("button", { name: "Keep", exact: true }).click();
    await p.waitForTimeout(400);
    await p.screenshot({ path: "Studio-Review.png" });
    assert.match(
      await p.locator(".dialog .orderdiff").innerText(),
      /Now[^]+Recipient → Amount field/,
    );
    assert.deepEqual(errors, []);
    console.log(
      "Offline package + all three handoffs, reordered phone transfer, review PASS",
    );
  } finally {
    await b.close();
  }
})();
