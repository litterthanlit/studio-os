import assert from "node:assert/strict";
import type { Browser } from "playwright";
import type { CloudFrame, CloudRequest, CloudSession } from "../../../lib/cloud/types";

// A rejected slider release must survive in this editor only. Signing in
// checks access to the same session and must never implicitly replay a tune.
export async function sliderRecovery(browser: Browser, html: string, session: CloudSession, frame: CloudFrame) {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const control = session.options.find(o => o.id === session.activeId)!.controls[0];
  const writes: CloudRequest[] = [];
  let expired = false;
  let rejectNextTune: Promise<void> | undefined;
  let allowRenewal = false;
  await page.route("**/*", async r => {
    const req = r.request();
    if (req.url() === "http://localhost/cloud") return r.fulfill({ contentType: "text/html", body: html });
    if (req.url() !== "http://localhost/api/cloud") return r.abort();
    const body: CloudRequest = req.postDataJSON();
    assert.equal(body.projectId, session.projectId);
    assert.equal(body.sessionId, session.sessionId);
    if (!["resume", "status"].includes(body.action)) writes.push(body);
    if (req.headers().authorization === "Bearer other") return r.fulfill({ status: 403, json: { error: "Access revoked." } });
    if (body.action === "tune" && rejectNextTune) {
      expired = true;
      await rejectNextTune;
      rejectNextTune = undefined;
    }
    // Passive polling with the expired credential cannot race "Try again",
    // which always requests the full session without a cached revision.
    if (body.action === "status" && (body.revision === undefined ||
        (allowRenewal && req.headers().authorization === "Bearer renewed"))) {
      expired = false;
      allowRenewal = false;
    }
    if (expired) return r.fulfill({ status: 401, json: { error: "Sign in again." } });
    if (body.action === "status" && body.revision === session.revision) return r.fulfill({ status: 204 });
    if (body.action === "tune") {
      assert.equal(body.revision, session.revision);
      control.value = body.value;
      session.revision++;
    }
    return r.fulfill({ json: { session, frame: { ...frame, pressedScale: control.value }, sessionUrl: "http://localhost/cloud" } });
  });

  await page.goto("http://localhost/cloud");
  const slider = page.getByTestId("cloud-control-depth");
  const reconnect = page.getByRole("button", { name: "Try again" });
  const retry = page.getByRole("button", { name: "Retry change" });
  const discard = page.getByRole("button", { name: "Discard change" });
  async function expire() {
    await slider.waitFor();
    rejectNextTune = Promise.resolve();
    await slider.press("ArrowLeft");
    await reconnect.waitFor();
    assert.ok(!await slider.isVisible());
  }
  await expire();
  assert.equal(writes.length, 1);
  assert.equal(control.value, 0.97);
  await reconnect.click();
  await slider.waitFor();
  assert.equal(await slider.inputValue(), "0.96", "reconnect lost the rejected slider value");
  await retry.waitFor();
  assert.ok(await page.getByTestId("cloud-keep").isDisabled());
  await slider.dispatchEvent("focusout");
  await slider.dispatchEvent("pointerup");
  await slider.dispatchEvent("keyup", { key: "ArrowLeft" });
  await slider.dispatchEvent("pointercancel");
  assert.equal(await slider.inputValue(), "0.96");
  assert.equal(writes.length, 1, "gesture handlers must not replay a failed release");
  await retry.click();
  await page.locator('[data-revision="2"][aria-busy=false]').waitFor();
  assert.deepEqual(writes[1], writes[0], "only an explicit retry can send the same change again");
  assert.equal(control.value, 0.96);
  assert.equal(await retry.count(), 0);

  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * .7, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .3, y);
  const held = await slider.inputValue();
  assert.notEqual(held, "0.96");
  assert.equal(writes.length, 2);
  let release!: () => void;
  rejectNextTune = new Promise<void>(resolve => { release = resolve; });
  await page.mouse.up();
  await page.locator('[data-testid="cloud-control-depth"]:disabled').waitFor();
  await slider.dispatchEvent("focusout");
  await slider.dispatchEvent("pointercancel");
  release();
  await reconnect.waitFor();
  const checked = page.waitForResponse(r => r.url().endsWith("/api/cloud") &&
    r.request().headers().authorization === "Bearer renewed" && r.request().postDataJSON().action === "status");
  allowRenewal = true;
  await page.evaluate("window.rotateToken('renewed')");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  assert.equal((await checked).status(), 204);
  await discard.waitFor();
  assert.equal(await slider.inputValue(), held);
  await discard.click();
  assert.equal(await slider.inputValue(), "0.96");
  assert.equal(writes.length, 3);

  // The same control can now refer to a newer edit in another tab.
  await expire();
  control.value = 0.99;
  session.revision++;
  await reconnect.click();
  await slider.waitFor();
  assert.equal(await slider.inputValue(), "0.99");
  assert.equal(await retry.count(), 0);
  assert.equal(writes.length, 4);
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();

  await expire();
  await page.evaluate("window.rotateToken('other')");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByText("Access revoked.").waitFor();
  assert.equal(await slider.count(), 0);
  assert.equal(await retry.count(), 0);
  assert.equal(writes.length, 5);
  await page.close();
}
