/** The production Workshop bundle with a local transport. Only the fixture and the Studio mark may load. */
import assert from "node:assert/strict";
import type { Locator, Page } from "playwright";
import { selectInArtboard } from "./browser";
import type { ownerPage } from "./owner-page";

export const origin = "https://studio.invalid";

export async function serveOwner(page: Page, { html, scripts }: Awaited<ReturnType<typeof ownerPage>>, post: (body: object) => Promise<unknown>) {
  page.setDefaultTimeout(12_000);
  const errors: string[] = [];
  const loaded = new Set<string>();
  page.on("pageerror", e => {
    // Safari refuses a request that starts while the page is closing, and reports that as an error of the page.
    if (!e.message.endsWith("/api/cloud/editor due to access control checks.")) errors.push(e.stack || e.message);
  });
  await page.route("**/*", route => {
    const url = route.request().url();
    if (url === origin + "/studio-os-mark.svg") return route.fulfill({ path: "public/studio-os-mark.svg" });
    const script = url.slice(origin.length);
    if (url.startsWith(origin + "/") && scripts.has(script)) {
      loaded.add(script);
      return route.fulfill({ contentType: "text/javascript", body: scripts.get(script) });
    }
    if (url.startsWith(origin + "/cloud/editor?")) return route.fulfill({ contentType: "text/html",
      headers: { "Content-Security-Policy": "frame-src 'none'" }, body: html + '<script type="module" src="/stdin.js"></script>' });
    errors.push("Unexpected request outside the fixture");
    return route.abort();
  });
  await page.exposeFunction("post", post);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const title = page.frameLocator(".object iframe").locator("h1");
  const field = page.getByLabel("Type size value", { exact: true });
  const select = async () => {
    // Let the frame finish fitting before mapping its first line to the outer canvas.
    await page.waitForTimeout(500);
    await selectInArtboard(page, title);
    await field.waitFor();
  };
  return { button, title, field, select, loaded, check: () => assert.deepEqual(errors, []) };
}

export async function expectSize(element: Locator, size: number) {
  await element.evaluate(async (el, px) => {
    for (let i = 0; i < 180; i++) {
      if (getComputedStyle(el).fontSize === px) return;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error("Expected " + px + ", saw " + getComputedStyle(el).fontSize);
  }, size + "px");
}
