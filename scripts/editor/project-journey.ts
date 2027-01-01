/** Runs only in the local app smoke test. Use real auth, Convex, the owner
 * controller and the built app. Supply a fixture for GitHub and sandbox execution. */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ConvexHttpClient } from "convex/browser";
import { NextRequest } from "next/server";
import type { Page } from "playwright";
import { api } from "../../convex/_generated/api";
import { hostedEditorEnabled } from "../../lib/editor/cloud/enabled";
import { editorRoute } from "../../lib/editor/http";
import { openComponent } from "../../lib/editor/source/open";
import { evidence, selectInArtboard } from "./browser";
import { expectSize } from "./owner-browser";
import { recoveryChecks, type SignIn } from "./project-recovery";

const commit = "a".repeat(40);
const edit = (page: Page) => page.getByRole("link", { name: /^Edit in Studio/ });

export async function connectProject(page: Page, base: string, convexUrl: string) {
  const auth = await page.evaluate(() =>
    Object.entries(localStorage).find(([key]) => key.startsWith("__convexAuthJWT"))?.[1]);
  const db = new ConvexHttpClient(convexUrl, { auth });
  const user = await db.query(api.users.current, {});
  assert(user);
  await db.mutation(api.githubRepos.upsertInstallationForServer, {
    serviceSecret: process.env.CONVEX_INTERNAL_API_SECRET!, userId: user._id,
    installationId: 17, accountLogin: "flora", accountType: "User", ownAccount: true,
    permissionsSnapshot: { contents: "read", metadata: "read" }, repositorySelection: "selected",
  });
  const projectId = await db.mutation(api.projects.upsertBySlug, {
    slug: "tea-shop", name: "Flora Tea", linkedRepo: {
      source: "github", fullName: "flora/tea-shop", githubRepoId: 20, installationId: 17,
      defaultBranch: "main", lastSyncedRef: commit, rootPath: "",
    },
  });
  await page.goto(base + "/home");
  await page.getByText("flora/tea-shop", { exact: true }).waitFor();
  if (!hostedEditorEnabled()) assert.equal(await edit(page).count(), 0, "Hidden with the editor off");
  return projectId;
}

type SignUp = (page: Page, base: string, next: string) => Promise<void>;

export async function projectJourney(page: Page, base: string, projectId: string, signUp: SignUp, signBackIn: SignIn) {
  const folder = resolve("scripts/cloud/runner/vite");
  const file = "src/Checkout.jsx";
  const manifest = {
    "package.json": readFileSync("scripts/editor/fresh-next/package.json"),
    "package-lock.json": readFileSync("scripts/editor/fresh-next/package-lock.json"),
  };
  const files = {
    ...manifest,
    [file]: readFileSync(join(folder, file)),
    "src/Orders.tsx": Buffer.from("export default async function Orders() { return <p>Server data</p> }"),
    "src/shop/tiles.tsx": Buffer.from("export default function ProductCard() { return <article>Tea</article> }"),
  };
  let builds = 0;
  let mode: "normal" | "error" | "empty" | "expired" | "offline" = "normal";
  const catalog = Promise.withResolvers<void>();
  const endpoint = base + "/api/cloud/editor";
  await page.route(endpoint, async route => {
    const req = route.request();
    const { action } = req.postDataJSON();
    if (action === "catalog") await catalog.promise;
    if (mode === "expired") return route.fulfill({ status: 401, json: { error: "Token expired" } });
    if (action === "sync" && mode === "offline") return route.abort("internetdisconnected");
    // Keep storage on the running Next server. Every request for the private
    // checkout, including the shared-part check, must use this fixture.
    if (!["catalog", "build", "reach"].includes(action)) return route.continue();
    if (mode === "error") return route.fulfill({ status: 503, json: { error: "Repository unavailable" } });
    const response = await editorRoute(new NextRequest(req.url(), {
      method: "POST", headers: await req.allHeaders(), body: req.postData(),
    }), {
      head: async () => commit,
      source: async () => mode === "empty" ? manifest : files,
      build: async ({ wanted, repo, commit }) => {
        assert.equal(wanted.file, file);
        builds++;
        return openComponent({ folder, ...wanted, repo, commit });
      },
    });
    await route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
  });

  const phone = { width: 390, height: 844 };
  const desktop = { width: 1440, height: 900 };
  const shot = async (name: string) => {
    if (!evidence) return;
    mkdirSync(evidence, { recursive: true });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.screenshot({ path: join(evidence, name + ".png") });
  };
  const enter = async () => {
    await edit(page).waitFor();
    assert.equal(await edit(page).count(), 1, "The blank project has no editor link");
    await edit(page).focus();
    const picker = base + "/cloud/editor?projectId=" + projectId;
    const response = page.waitForResponse(r => r.url() === picker && r.request().resourceType() === "document");
    await page.keyboard.press("Enter");
    assert.match((await response).headers()["content-security-policy"], /frame-src 'none'/);
    await page.waitForURL(picker);
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(base + "/home");
  await edit(page).waitFor();
  await shot("projects-desktop");
  await page.setViewportSize(phone);
  await shot("projects-phone");
  await enter();
  const picker = page.url();
  await page.getByText("Finding components…").waitFor();
  catalog.resolve();
  const checkout = page.getByRole("button", { name: /Checkout.*src\/Checkout.jsx/ });
  const orders = page.getByRole("button", { name: /Orders.*src\/Orders.tsx/ });
  await checkout.waitFor();
  assert.equal(await orders.getAttribute("aria-disabled"), "true");
  assert.match(await orders.innerText(), /server/);
  await orders.press("Enter");
  assert.equal(await page.getByRole("button", { name: "Run and open" }).count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByText("Looking for saved work…").waitFor({ state: "hidden" });
  await shot("picker-phone");
  const search = page.getByRole("textbox", { name: /Find a component/ });
  await search.fill("shop/tiles");
  assert.equal(await checkout.count(), 0);
  const product = page.getByRole("button", { name: /ProductCard.*tiles.tsx/ });
  await product.waitFor();
  await search.fill("productcard");
  await search.press("Enter");
  await page.getByRole("button", { name: "Find", exact: true }).click({ trial: true });
  await product.waitFor();
  await product.press("Enter");
  await page.getByRole("button", { name: "Components", exact: true }).click();
  assert(await product.evaluate(el => el === document.activeElement));
  await search.fill("");
  await checkout.waitFor();
  await search.fill("missing");
  await page.getByText("No matching components.", { exact: false }).waitFor();
  await search.fill("product");
  await product.waitFor();
  assert(await search.evaluate(el => el === document.activeElement), "Filtering must not steal focus");
  await search.fill("checkout");
  await search.press("Enter");
  await page.getByRole("button", { name: "Find", exact: true }).click({ trial: true });
  await checkout.focus();
  await page.keyboard.press("Enter");
  const consent = page.getByRole("button", { name: "Run and open" });
  await consent.waitFor();
  assert.equal(builds, 0, "Only confirmation runs a build");
  await page.getByRole("button", { name: "Components", exact: true }).click();
  assert(await checkout.evaluate(el => el === document.activeElement));
  await page.keyboard.press("Enter");
  await consent.waitFor();
  await shot("confirm-phone");
  await page.setViewportSize(desktop);
  await consent.press("Enter");
  const title = page.frameLocator(".object iframe").locator("h1");
  await title.waitFor();
  const saved = page.url();
  assert(new URL(saved).searchParams.has("designId"));
  await page.locator('.object iframe:not([style*="height: 700px"])').waitFor();
  const usageCheck = () => page.waitForResponse(response => response.url() === endpoint &&
    response.request().method() === "POST" && response.request().postDataJSON().action === "reach");
  const firstUsage = usageCheck();
  await selectInArtboard(page, title);
  const size = page.getByLabel("Type size value", { exact: true });
  mode = "offline";
  await size.fill("30");
  await size.press("Enter");
  const back = page.getByRole("link", { name: "Back to project" });
  await back.click();
  await page.getByText(/Your edits haven’t saved/).waitFor();
  assert.equal(page.url(), saved);
  assert.equal((await firstUsage).status(), 200, "The project fixture must supply the imported source for usage checks");
  const pendingKey = await page.evaluate(() => Object.keys(sessionStorage).find(key => key.startsWith("studio:pending:")));
  assert(pendingKey, "The owner's unsaved change has a backup in this tab");
  mode = "normal";
  await back.click();
  await edit(page).waitFor();
  assert(await edit(page).evaluate(el => el === document.activeElement));
  await enter();
  const reopen = page.getByRole("link", { name: /Checkout.*Reopen/ });
  await reopen.waitFor();
  await checkout.waitFor();
  assert.equal(await reopen.getAttribute("href"), saved.slice(base.length));
  await shot("recent-desktop");
  await page.setViewportSize(phone);
  await shot("recent-phone");
  const reach = usageCheck();
  await reopen.press("Enter");
  await page.waitForURL(saved);
  await title.waitFor();
  await title.evaluate(async el => {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (getComputedStyle(el).fontSize === "30px") return;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw new Error("Missing heading edit after returning from the project");
  });
  await shot("reopened-phone");
  assert.equal(builds, 1, "Reopening an edit never rebuilds");
  await page.setViewportSize(desktop);
  await page.waitForFunction(() => (document.querySelector(".object iframe")?.clientWidth ?? 0) > 600);
  await selectInArtboard(page, title);
  assert.equal(await size.inputValue(), "30");
  assert.equal((await reach).status(), 200, "The reopened change must be checked against the imported code");
  await shot("edit-desktop");
  console.log("ok  connected project → picker → edit → failed save → retry → project → reopen saved edit on phone");

  mode = "error";
  await page.getByRole("link", { name: "Components", exact: true }).click();
  await page.getByText("Repository unavailable").waitFor();
  await reopen.waitFor();
  mode = "empty";
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByText(/No components found/).waitFor();
  assert.match(await page.getByText(/No components found/).innerText(), /choose another app|check the app folder/i);
  mode = "expired";
  await reopen.click();
  const login = page.getByRole("link", { name: "Sign in", exact: true });
  await login.waitFor();
  assert.equal(new URL((await login.getAttribute("href"))!, base).searchParams.get("next"), saved.slice(base.length));
  console.log("ok  failed repository, retry, empty results, expired session with a return path");

  // A separate real account, no Playwright routes at all. The running server
  // must refuse both a copied project ID and a direct saved-design URL.
  const other = await page.context().browser()!.newContext();
  try {
    const visitor = await other.newPage();
    await visitor.goto(picker);
    const signIn = visitor.getByRole("link", { name: "Sign in", exact: true });
    const next = new URL((await signIn.getAttribute("href"))!, base).searchParams.get("next")!;
    assert.equal(next, picker.slice(base.length));
    for (const address of [picker, saved]) {
      const refusal = visitor.waitForResponse(r => r.url() === endpoint && r.status() === 403);
      if (address === picker) {
        const document = visitor.waitForResponse(r => r.url() === picker && r.request().resourceType() === "document");
        await signUp(visitor, base, next);
        assert.match((await document).headers()["content-security-policy"], /frame-src 'none'/);
      } else await visitor.goto(address);
      await refusal;
      await visitor.getByRole("heading", { name: "Project unavailable" }).waitFor();
      assert.equal(await visitor.locator("iframe").count(), 0);
      assert.doesNotMatch(await visitor.locator("body").innerText(), /flora|Checkout|Spring sencha/i);
    }
    console.log("ok  another signed-in user is refused by the server for project and design URLs");
  } finally { await other.close(); }

  mode = "normal";
  // Sign-out in another tab tears down the canvas. An embedded editor can
  // still hold the only copy when both forms of browser storage are full.
  const design = new URL(saved);
  design.searchParams.set("canvas", "tea-shop");
  await page.goto(base + "/canvas?" + new URLSearchParams({ project: "tea-shop", edit: design.searchParams.toString() }));
  const layer = page.locator('iframe[title="Screen editor"]');
  const editor = layer.contentFrame();
  const heading = editor.frameLocator(".object iframe").locator("h1");
  await expectSize(heading, 30);
  const original = await layer.elementHandle();
  await editor.locator('.object iframe:not([style*="height: 700px"])').waitFor();
  await selectInArtboard(page, heading, 1, editor);
  const field = editor.getByLabel("Type size value", { exact: true });
  await field.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("studio:pending:") || key.startsWith("studio:unsaved:"))
        throw new DOMException("Full", "QuotaExceededError");
      set.call(this, key, value);
    };
  });
  mode = "offline";
  await field.fill("37");
  await field.press("Enter");
  await expectSize(heading, 37);
  await editor.getByText(/This tab can’t back up edits/).first().waitFor();
  await editor.getByRole("button", { name: "Retry saving" }).waitFor();
  const settings = await page.context().newPage();
  try {
    await settings.goto(base + "/settings");
    await settings.getByRole("button", { name: "Sign out", exact: true }).click();
    await settings.getByRole("dialog", { name: /sign out/i })
      .getByRole("button", { name: "Erase and sign out" }).click();
    await settings.getByText("Not signed in", { exact: true }).waitFor();
  } finally { await settings.close(); await page.bringToFront(); }
  await page.getByText("This canvas is closed").waitFor({ state: "attached" });
  assert(await original.evaluate(el => el.isConnected), "Signing out removed an unprotected edit");
  const returnToDraft = editor.getByRole("link", { name: "Sign in", exact: true });
  await returnToDraft.waitFor();
  await editor.locator(".object iframe").waitFor({ state: "hidden" });
  const popup = page.context().waitForEvent("page");
  await returnToDraft.click();
  const tab = await popup;
  mode = "normal";
  try {
    const savedEdit = page.waitForResponse(r => r.url() === endpoint && r.ok() &&
      r.request().postDataJSON().steps?.length > 0, { timeout: 45_000 });
    await Promise.all([savedEdit, signBackIn(tab, "owner")]);
  } finally { await tab.close(); await page.bringToFront(); }
  assert(await original.evaluate(el => el.isConnected), "Recover in the same editor");
  await heading.waitFor();
  await expectSize(heading, 37);
  await editor.getByRole("link", { name: "Back to canvas" }).click();
  await page.waitForURL(base + "/canvas?project=tea-shop");
  await layer.waitFor({ state: "detached" });
  await page.locator(".editor-shell").waitFor();
  assert.equal(await page.getByText("This canvas is closed").count(), 0, "Back reopened the verified owner's canvas");
  await page.goto(saved);
  await expectSize(title, 37);
  console.log("ok  an unprotected edit stays private over a closed canvas and saves when its owner returns");

  for (const [name, run] of Object.entries(recoveryChecks(page, picker, saved, signBackIn, pendingKey))) {
    await run();
    console.log("ok  " + name);
  }
}
