import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { NextRequest } from "next/server";
import { receiveReport } from "../../lib/feedback-server";
import { launchBrowser } from "../editor/browser";
import { feedbackStore } from "./feedback-store";

test("a 390 px feedback report is explicit, safe to retry and leaves focus on the opener", async t => {
  const script = await build({
    stdin: { contents: `
      import { createRoot } from "react-dom/client";
      import { SendFeedback } from "./components/modals/send-feedback";
      import { rememberResponse } from "./lib/feedback";
      import { setApiAuthToken } from "./lib/api-auth-fetch";
      setApiAuthToken("PRIVATE");
      rememberResponse("editor", new Response("PRIVATE body", {status:409,
        headers:{"x-studio-error-id":"err_11111111-1234-4123-9123-111111111111"}}));
      createRoot(document.querySelector("main")).render(<SendFeedback screen="editor" compact />);
    `, resolveDir: process.cwd(), loader: "tsx" }, platform: "browser", jsx: "automatic", bundle: true, write: false,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const origin = "https://studio.invalid";
  const { saved } = feedbackStore(t);
  process.env.SITE_URL = origin;
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(10_000);
    const reports: string[] = [];
    let normalRequestHasAccount = false;
    await page.clock.install();
    await page.context().addCookies([{ name: "identity", value: "PRIVATE", url: origin }]);
    await page.route("**/*", async route => {
      const request = route.request();
      if (request.isNavigationRequest()) return route.fulfill({
        contentType: "text/html", body: '<div role="alert">PRIVATE token in error text</div><main></main>',
      });
      if (request.url() === origin + "/api/projects") {
        normalRequestHasAccount = (await request.allHeaders()).authorization === "Bearer PRIVATE";
        return route.fulfill({ json: {} });
      }
      if (request.url() !== origin + "/api/feedback") return route.abort();
      reports.push(JSON.stringify({ headers: await request.allHeaders(), body: request.postDataJSON() }));
      if (reports.length === 1) return route.fulfill({ status: 503, body: "PRIVATE stack" });
      if (reports.length === 2) return;
      const answer = await receiveReport(new NextRequest(request.url(), {
        method: "POST", headers: await request.allHeaders(), body: request.postData(),
      }));
      return route.fulfill({ status: answer.status, contentType: "application/json", body: await answer.text() });
    });
    await page.goto(origin + "/cloud/editor?projectId=PRIVATE&token=PRIVATE");
    await page.addScriptTag({ content: script.outputFiles[0].text });
    await page.evaluate(async () => { await fetch("/api/projects"); });
    assert.equal(normalRequestHasAccount, true);
    const opener = page.getByRole("button", { name: "Send feedback", exact: true });
    const dialog = page.getByRole("dialog", { name: "Send feedback" });
    await opener.click();
    assert.match(await dialog.innerText(), /Page editor/);
    assert.match(await dialog.innerText(), /Newer changes/);
    assert.doesNotMatch(await dialog.innerText(), /PRIVATE/);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert(await opener.evaluate(el => el === document.activeElement));
    assert.equal(reports.length, 0);
    await opener.click();
    // A browser says one frame later that a dialog closed. Whoever asks again before that must not lose the new one.
    await dialog.evaluate(el => new Promise<void>(closed => {
      el.addEventListener("close", () => closed(), { once: true });
      (el as HTMLDialogElement).close();
      document.querySelector<HTMLElement>('[aria-label="Send feedback"]')!.click();
    }));
    assert(await dialog.isVisible(), "The dialog they just opened stays open");
    await dialog.getByRole("combobox").selectOption("wrong");
    const send = dialog.getByRole("button", { name: /Send report|Try again/ });
    await send.click();
    assert.match(await dialog.getByRole("alert").innerText(), /try again/i);
    assert.doesNotMatch(await dialog.innerText(), /PRIVATE/);
    const stalled = page.waitForRequest(origin + "/api/feedback");
    await send.click();
    await stalled;
    await page.clock.fastForward(16_000);
    await dialog.getByRole("alert").waitFor();
    assert.equal(await dialog.getByRole("combobox").inputValue(), "wrong");
    assert.deepEqual(await saved(), []);
    await send.click();
    const reportId = await dialog.getByRole("status").locator("code").innerText();
    assert.deepEqual(await saved(), [{ reportId, screen: "editor", reason: "wrong", error: "conflict",
      trace: "err_11111111-1234-4123-9123-111111111111" }]);
    await dialog.getByRole("button", { name: "Done" }).click();
    assert(await opener.evaluate(el => el === document.activeElement));
    assert.equal(reports.length, 3);
    for (const request of reports) {
      assert.doesNotMatch(request, /PRIVATE|authorization|cookie/i);
      const { headers, body } = JSON.parse(request);
      assert.equal(headers.origin, origin);
      assert.deepEqual(body, { screen: "editor", reason: "wrong", error: "conflict", trace: "err_11111111-1234-4123-9123-111111111111" });
    }
  } finally { await browser.close(); }
});
