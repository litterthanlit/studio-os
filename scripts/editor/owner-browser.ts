/** The production Workshop bundle with a local transport. Only the fixture and the Studio mark may load. */
import assert from "node:assert/strict";
import type { Locator, Page } from "playwright";
import type { ownerPage } from "./owner-page";

export const origin = "https://studio.invalid";

export async function serveOwner(page: Page, { html, scripts }: Awaited<ReturnType<typeof ownerPage>>, post: (body: object) => Promise<unknown>) {
  page.setDefaultTimeout(12_000);
  const errors: string[] = [];
  const loaded = new Set<string>();
  page.on("pageerror", e => errors.push(e.message));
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
    // The frame is 700 tall until the page says how tall it is, which can take a slow browser a while. Then it glides into place.
    // A page that fills its window stays at 700.
    const frame = page.locator(".object iframe");
    await page.locator('.object iframe:not([style*="height: 700px"])').waitFor({ timeout: 3000 }).catch(() => {});
    for (let was = ""; ;) {
      const now = JSON.stringify(await frame.boundingBox());
      if (now === was) break;
      was = now;
      await page.waitForTimeout(500);
    }
    const box = (await frame.boundingBox())!;
    const point = await title.evaluate(el => {
      const r = el.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(el).lineHeight) || r.height;
      return [(r.left + Math.min(r.width / 2, 20)) / innerWidth, (r.top + Math.min(line, r.height) / 2) / innerHeight];
    });
    const at = [box.x + point[0] * box.width, box.y + point[1] * box.height] as const;
    const scene = () => page.evaluate(([x, y]) => ({
      time: Math.round(performance.now()),
      box: (({ x, y, width, height }) => [x, y, width, height].map(Math.round))(document.querySelector(".object iframe")!.getBoundingClientRect()),
      root: (({ x, y, width, height }) => [x, y, width, height].map(Math.round))(document.querySelector("[data-component-editor]")!.getBoundingClientRect()),
      over: document.elementsFromPoint(x, y).slice(0, 4).map(it => it.tagName + "." + it.className),
      inert: !!document.querySelector("[inert]"),
    }), at);
    const before = await scene();
    await page.mouse.click(...at);
    const after = await scene();
    // The panel around the heading has a type size too, so a click beside the heading has to show as one.
    const size = await title.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    await field.waitFor().then(async () => assert.equal(parseFloat(await field.inputValue()), size)).catch(async error => {
      const inside = await title.evaluate(el => ({ window: [innerWidth, innerHeight], title: JSON.stringify(el.getBoundingClientRect()), scroll: [scrollX, scrollY] }));
      console.error("The click chose something else", JSON.stringify({ at, measured: box, point, before, after, later: await scene(), inside }));
      throw error;
    });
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
