/** Browser regressions for a signed-in owner. Every successful save and
 * reopen goes through the running app. */
import assert from "node:assert/strict";
import type { Page, Request, Route } from "playwright";
import { selectInArtboard } from "./browser";
import { HAND_CHANGED } from "../../lib/editor/host";

export type SignIn = (tab: Page, as: "owner" | "visitor") => Promise<void>;

export function recoveryChecks(page: Page, picker: string, saved: string, signIn: SignIn, pendingKey: string) {
  const origin = new URL(picker).origin;
  const endpoint = origin + "/api/cloud/editor";
  const components = page.getByRole("link", { name: "Components", exact: true });
  const recent = page.getByRole("link", { name: /Checkout.*Reopen/ });
  const frame = page.locator(".object iframe");
  const title = page.frameLocator(".object iframe").locator("h1");
  const size = page.getByLabel("Type size value", { exact: true });
  const reconnect = "Studio can’t access this project on GitHub. Reconnect GitHub in Settings, then open the project again.";
  const login = page.getByRole("link", { name: "Sign in", exact: true });

  async function oneFailure(message: string) {
    // Next also mounts an empty route-announcement live region with role=alert.
    const messages = (await page.getByRole("alert").allInnerTexts()).filter(text => text.trim());
    assert.equal(messages.length, 1, JSON.stringify(messages));
    assert(messages[0].includes(message), messages[0]);
  }

  async function signBackIn(as: "owner" | "visitor") {
    const popup = page.context().waitForEvent("page");
    await login.click();
    const tab = await popup;
    try { await signIn(tab, as); } finally { await tab.close(); await page.bringToFront(); }
  }

  async function edit(px: number) {
    await title.waitFor();
    await page.locator('.object iframe:not([style*="height: 700px"])').waitFor();
    await selectInArtboard(page, title);
    await size.fill(String(px));
    await size.press("Enter");
  }
  async function checkSize(px: number) {
    await title.evaluate(async (el, px) => {
      for (let i = 0; i < 120; i++) {
        if (getComputedStyle(el).fontSize === px + "px") return;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      throw new Error("Missing " + px + "px edit");
    }, px);
  }
  async function intercept(handler: (route: Route) => Promise<void>, run: () => Promise<void>) {
    await page.route(endpoint, handler);
    try { await run(); } finally { await page.unroute(endpoint, handler); }
  }
  async function suspend(during: () => Promise<void>) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
    try { await during(); } finally {
      await cdp.send("Page.setWebLifecycleState", { state: "active" });
      await cdp.detach();
      await page.bringToFront();
    }
  }
  const refused = (route: Route, status: number, error: string) => route.fulfill({ status, json: { error } });
  const sameFrame = async () => {
    const original = await frame.elementHandle();
    return async () => assert(await original.evaluate(el => el.isConnected), "The editor was unmounted");
  };
  // The host can back off for 30 seconds after repeated failures.
  const savedEdit = () => page.waitForResponse(r => r.url() === endpoint && r.ok() &&
    r.request().postDataJSON().steps?.length > 0, { timeout: 45_000 });

  async function conflictAfterDenial(durable: boolean) {
    await page.goto(saved);
    const mounted = await sameFrame();
    await page.evaluate(durable => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("studio:pending:") || (!durable && key.startsWith("studio:unsaved:")))
          throw new DOMException("Full", "QuotaExceededError");
        set.call(this, key, value);
      };
    }, durable);
    const px = durable ? 40 : 41;
    const review = page.getByRole("button", { name: "Reload to review" });
    let conflict = false;
    await intercept(async route => {
      const { action, steps } = route.request().postDataJSON();
      if (action !== "sync" || !steps?.length) return route.fallback();
      return conflict ? refused(route, 409, HAND_CHANGED) : refused(route, 403, "Project unavailable");
    }, async () => {
      await edit(px);
      const retry = page.getByRole("button", { name: "Try again" });
      await retry.waitFor();
      await checkSize(px);
      conflict = true;
      await retry.click();
      await page.getByText(/Another tab saved|Studio couldn’t save this edit/).first().waitFor();
      await mounted();
      await checkSize(px);
      if (durable) {
        assert(await review.isVisible());
        await oneFailure("Another tab saved");
      } else {
        assert.equal(await review.count(), 0);
        await oneFailure("Copy your changes before leaving this tab.");
      }
    });
    if (durable) {
      // The simulated 409 never reached the server. Review must recover
      // this tab’s edit from its durable copy and let the next save land.
      await Promise.all([savedEdit(), review.click()]);
      await checkSize(px);
      await page.reload();
      await checkSize(px);
    }
  }

  return {
    async "401 then 403 on the same pending edit, automatic retry and reopen"() {
      await page.goto(saved);
      const mounted = await sameFrame();
      let attempts = 0, refreshed = false;
      const observe = (req: Request) => {
        if (attempts === 1 && req.url().endsWith("/api/action") && req.postDataJSON().path === "auth:signIn")
          refreshed = true;
      };
      page.on("request", observe);
      try {
        await intercept(async route => {
          const { action, steps } = route.request().postDataJSON();
          if (action === "sync" && steps?.length) {
            if (++attempts === 1) return refused(route, 401, "Invalid auth token");
            if (attempts === 2) return refused(route, 403, "Project not found or access denied");
          }
          await route.fallback();
        }, async () => {
          await edit(31);
          const retry = page.getByRole("button", { name: "Try again" });
          await retry.or(page.getByRole("heading", { name: /Sign in|Project unavailable/ })).first().waitFor();
          await mounted();
          assert(refreshed, "401 must request a fresh token before resending");
          assert.equal(attempts, 2);
          await oneFailure("Studio couldn’t confirm access.");
          await Promise.all([savedEdit(), checkSize(31)]);
          await retry.waitFor({ state: "hidden" });
          await mounted();
        });
      } finally { page.off("request", observe); }
      await page.reload();
      await checkSize(31);
    },

    async "GitHub 403 stays in All components, retry and reopen from Recent"() {
      let offline = true, recentFailed = true;
      await intercept(async route => {
        const { action } = route.request().postDataJSON();
        if (offline && action === "catalog") return refused(route, 403, "Reconnect this repository.");
        if (recentFailed && action === "recent") return refused(route, 503, "Connection lost.");
        await route.fallback();
      }, async () => {
        await page.goto(picker);
        await page.getByText(reconnect, { exact: true }).waitFor();
        const all = page.getByRole("region", { name: "All components" });
        assert(await all.getByText(reconnect).isVisible());
        const retryRecent = page.getByRole("button", { name: "Retry recent components" });
        await retryRecent.waitFor();
        await oneFailure(reconnect);
        recentFailed = false;
        await retryRecent.click();
        await recent.waitFor();
        offline = false;
        await all.getByRole("button", { name: /Try again/ }).click();
        await all.getByRole("button", { name: /Checkout/ }).waitFor();
        offline = true;
        await page.reload();
        await all.getByText(reconnect).waitFor();
        await recent.click();
        await page.waitForURL(saved);
        await title.waitFor();
      });
    },

    async "GitHub 403 during Keep leaves the design open and editable"() {
      await page.goto(saved);
      const mounted = await sameFrame();
      await edit(32);
      await intercept(async route => {
        if (route.request().postDataJSON().action === "keep") return refused(route, 403, "Reconnect this repository.");
        await route.fallback();
      }, async () => {
        await page.getByRole("button", { name: "Keep", exact: true }).click();
        await page.getByText(reconnect, { exact: true }).waitFor();
        await mounted();
        await checkSize(32);
        await oneFailure(reconnect);
        await page.getByRole("button", { name: "Keep editing" }).click();
      });
      await size.fill("33");
      await size.press("Enter");
      await components.click();
      await recent.click();
      await checkSize(33);
    },

    async "Geist Sans in the picker and editor bar"() {
      await page.goto(picker);
      await recent.waitFor();
      const pickerFont = await recent.evaluate(el => getComputedStyle(el).fontFamily);
      await recent.click();
      await title.waitFor();
      const barFont = await components.evaluate(el => getComputedStyle(el).fontFamily);
      for (const font of [pickerFont, barFont]) assert.match(font, /^["']?GeistSans\b/);
      assert(await page.evaluate(async () => (await document.fonts.load("14px GeistSans")).length > 0));
    },

    async "two edited designs of one component both reopen"() {
      await page.goto(saved);
      await edit(34);
      await components.click();
      await recent.waitFor();
      // Anyone can send a link, so one that starts a new design waits for the owner's press.
      await page.goto(picker + "&fresh=1&words=checkout");
      await page.getByText("This link starts a new design.").waitFor();
      await page.getByRole("button", { name: "Open", exact: true }).click();
      await edit(36);
      const second = page.url();
      assert.notEqual(second, saved);
      await components.click();
      await recent.first().waitFor();
      const rows = await recent.evaluateAll(links => links.map(link => ({
        url: (link as HTMLAnchorElement).href, label: (link as HTMLElement).innerText,
      })));
      assert.deepEqual(rows.map(row => row.url), [second, saved]);
      assert.notEqual(rows[0].label, rows[1].label, "Show distinct edit times even in the same hour");
      for (const [index, px] of [36, 34].entries()) {
        await recent.nth(index).click();
        await page.waitForURL(rows[index].url);
        await checkSize(px);
        await components.click();
      }
      // Two tabs can save the same component within the same displayed second.
      await recent.nth(1).waitFor();
      await intercept(async route => {
        if (route.request().postDataJSON().action !== "recent") return route.fallback();
        const response = await route.fetch();
        const data = await response.json();
        data.recent[1].updatedAt = data.recent[0].updatedAt;
        await route.fulfill({ response, json: data });
      }, async () => {
        await page.reload();
        await recent.nth(1).waitFor();
        const labels = await recent.allInnerTexts();
        assert.notEqual(labels[0], labels[1], "Distinguish designs with identical edit times");
      });
    },

    async "expired token on the first sync after waking refreshes without a sign-in prompt"() {
      await page.goto(saved);
      const mounted = await sameFrame();
      await title.waitFor();
      let expired = false, rejected = false;
      await intercept(async route => {
        if (expired && !rejected && route.request().postDataJSON().action === "sync") {
          rejected = true;
          return refused(route, 401, "Token expired");
        }
        await route.fallback();
      }, async () => {
        const retry = page.waitForResponse(r => rejected && r.url() === endpoint && r.ok() &&
          r.request().postDataJSON().action === "sync");
        await suspend(async () => { expired = true; });
        await Promise.race([retry, login.waitFor()]);
        await mounted();
        assert(rejected && !await login.isVisible());
      });
    },

    async "Unsaved values stay private when another account signs in"() {
      // Reuse the key from the failed save, with a value from an older checkout.
      const marker = "A private caption from the earlier version";
      await page.evaluate(({ pendingKey, marker }) => sessionStorage.setItem(pendingKey, JSON.stringify([
        { commit: "b".repeat(40), steps: [{ path: ["variants", "a", "name"], value: marker }] },
      ])), { pendingKey, marker });
      await page.goto(saved);
      const mounted = await sameFrame();
      const values = page.getByText("Unsaved values", { exact: true });
      await values.click();
      const caption = page.getByText(marker, { exact: false });
      await caption.waitFor();
      // The subscription can still report the owner while a replacement
      // token is being checked. No draft values should be visible then.
      const release = Promise.withResolvers<void>();
      const lookup = "**/api/query";
      const hold = async (route: Route) => { await release.promise; await route.continue(); };
      await page.route(lookup, hold);
      const checking = page.waitForRequest(lookup);
      const tab = await page.context().newPage();
      try {
        await tab.goto(origin + "/auth/login?next=/home");
        await signIn(tab, "visitor");
        await checking;
        assert.equal(await caption.count(), 0, "Hide values while the new token is being checked");
      } finally {
        release.resolve();
        await page.unroute(lookup, hold);
        await tab.close();
        await page.bringToFront();
      }
      await page.getByText("Use the account that opened this design.").waitFor();
      await mounted();
      assert.equal(await values.count(), 0);
      assert.equal(await caption.count(), 0, "Remove the previous owner's values from the page");
      await signBackIn("owner");
      await values.click({ timeout: 45_000 });
      await caption.waitFor();
      await mounted();
      await page.evaluate(key => sessionStorage.removeItem(key), pendingKey);
    },

    async "a different sign-in hides the pending edit until its owner returns"() {
      await page.goto(saved);
      const mounted = await sameFrame();
      await intercept(async route => {
        const { action, steps } = route.request().postDataJSON();
        if (action === "sync" && steps?.length) return refused(route, 401, "Token expired");
        await route.fallback();
      }, async () => {
        await edit(39);
        await login.waitFor();
        await mounted();
        await signBackIn("visitor");
      });
      await page.getByText("Use the account that opened this design.").waitFor();
      await frame.waitFor({ state: "hidden" });
      await mounted();
      await Promise.all([savedEdit(), signBackIn("owner")]);
      await mounted();
      await frame.waitFor();
      await page.reload();
      await checkSize(39);
    },

    async "session ends while suspended, sign back in without losing the pending edit"() {
      await page.goto(saved);
      const mounted = await sameFrame();
      const settings = await page.context().newPage();
      try {
        await settings.goto(origin + "/settings");
        const signOut = settings.getByRole("button", { name: "Sign out", exact: true });
        await signOut.waitFor();
        await page.bringToFront();
        await intercept(async route => {
          if (route.request().postDataJSON().action === "sync") return route.abort("internetdisconnected");
          await route.fallback();
        }, async () => {
          await edit(38);
          await checkSize(38);
          await suspend(async () => {
            await signOut.click();
            await settings.getByRole("dialog", { name: /sign out/i })
              .getByRole("button", { name: "Erase and sign out" }).click();
            await signOut.waitFor({ state: "hidden" });
            // The button label changes before the provider finishes.
            await settings.getByText("Not signed in", { exact: true }).waitFor();
          });
        });
      } finally { await settings.close(); }
      await page.bringToFront();
      await login.waitFor();
      await mounted();
      await frame.waitFor({ state: "hidden" });
      await login.focus();
      await page.keyboard.press("Control+z");
      await checkSize(38);
      await Promise.all([savedEdit(), signBackIn("owner")]);
      await mounted();
      await login.waitFor({ state: "hidden" });
      await page.reload();
      await checkSize(38);
    },

    "a conflict after denied access can reload the durable copy with a full session store": () => conflictAfterDenial(true),
    "a conflict after denied access never asks to reload the only copy": () => conflictAfterDenial(false),
  };
}
