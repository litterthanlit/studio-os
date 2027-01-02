/**
 * Opens the built app in a real browser, backed by a throwaway Convex deployment on this machine:
 * sign up, save a canvas, then edit and reopen a component from a connected project.
 * It catches a page that builds and typechecks but does not start.
 *
 * Run both, in two terminals:
 *   CONVEX_AGENT_MODE=anonymous npx convex dev
 *   npm run smoke:app
 *
 * Needs Chrome. Set PUPPETEER_EXECUTABLE_PATH, or run `npx playwright install chromium` once.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { ConvexHttpClient } from "convex/browser";
import { chromium, type Page } from "playwright";
import sharp from "sharp";
import { api } from "../convex/_generated/api";
import { withDecodedCanvasState } from "../lib/canvas/canvas-state-codec";
import { connectProject, projectJourney } from "./editor/project-journey";
import { firstRun } from "./first-testers/first-run";
import { emptyCanvasJourney, screensJourney } from "./editor/screens-journey";

const FAILURE_SCREENSHOT = ".next/app-smoke-failure.png";
const NOTE = "Saved by the app smoke test";

async function until<T>(what: string, seconds: number, probe: () => Promise<T | null | undefined | false>): Promise<T> {
  let lastError: unknown;
  for (const deadline = Date.now() + seconds * 1000; Date.now() < deadline; await sleep(500)) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`${what} did not happen within ${seconds}s`, { cause: lastError });
}

async function localConvexUrl(): Promise<string> {
  for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
  const { NEXT_PUBLIC_CONVEX_URL: url = "", CONVEX_DEPLOYMENT = "", CONVEX_DEPLOY_KEY, CONVEX_SELF_HOSTED_URL } = process.env;
  // This test creates an account and sets deployment secrets. The app and the Convex CLI choose their
  // deployment from different variables, so both must point at this machine.
  const appIsLocal = URL.canParse(url) && ["127.0.0.1", "localhost"].includes(new URL(url).hostname);
  const cliIsLocal = !CONVEX_DEPLOY_KEY
    && (CONVEX_SELF_HOSTED_URL ? CONVEX_SELF_HOSTED_URL === url : /^(anonymous|local):/.test(CONVEX_DEPLOYMENT));
  assert.ok(
    appIsLocal && cliIsLocal,
    "app-smoke needs a local Convex deployment. Start one with: CONVEX_AGENT_MODE=anonymous npx convex dev",
  );
  await until(`An answer from Convex at ${url}`, 60, async () => (await fetch(`${url}/version`)).ok);
  return url;
}

/** Gives the deployment what sign-in needs, without replacing anything it already has. */
function configureDeployment(): void {
  const convexEnv = (args: string[], input?: string) =>
    execFileSync("npx", ["convex", "env", ...args], { encoding: "utf8", input });
  // The CLI can default to either names or dotenv lines. Reuse this local
  // deployment on repeat runs without reading its signing keys.
  const present = new Set(convexEnv(["list", "--names-only"]).trim().split(/\r?\n/));
  if (!present.has("JWKS")) convexEnv(["set"], execFileSync("node", ["scripts/generate-convex-auth-keys.mjs"], { encoding: "utf8" }));
  const secret = "CONVEX_INTERNAL_API_SECRET";
  if (present.has(secret)) process.env[secret] = convexEnv(["get", secret]).trim();
  else {
    process.env[secret] = randomBytes(24).toString("hex");
    convexEnv(["set"], `${secret}=${process.env[secret]}\n`);
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const account = () => ({ email: `smoke-${Date.now()}@example.test`, password: randomBytes(12).toString("hex") });

async function signUp(page: Page, base: string, next = "/home", who = account()) {
  await page.goto(`${base}/auth/login?next=${encodeURIComponent(next)}`);
  const password = page.getByPlaceholder("Password (8+ characters)");
  const create = page.getByRole("button", { name: "Create account" });
  // The password form replaces the magic-link form once the page learns that email is not set up,
  // and hydration clears text typed before it.
  await password.waitFor();
  await until("An enabled Create account button", 15, async () => {
    await page.getByPlaceholder("you@example.com").fill(who.email);
    await password.fill(who.password);
    return create.isEnabled();
  });
  await create.click();
  await page.waitForURL(base + next);
}

async function walkThrough(page: Page, base: string, convexUrl: string) {
  const step = async (name: string, action: () => Promise<unknown>) => {
    const started = Date.now();
    try {
      await action();
    } catch (error) {
      await page.screenshot({ path: FAILURE_SCREENSHOT }).catch(() => {});
      throw new Error(`"${name}" failed at ${page.url()}`, { cause: error });
    }
    console.log(`ok  ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  };

  const owner = account();
  await step("sign up", () => signUp(page, base, "/home", owner));

  await step("explore the sample privately at 390 px", () => firstRun(page, base, signUp));

  await step("create a blank project", async () => {
    await page.getByRole("button", { name: /^Start from a repo/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Start blank" }).click();
    await dialog.locator("#new-project-name").fill("App smoke");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await page.waitForURL(/\/canvas\?project=/);
  });

  await step("let an agent in without signing in again", async () => {
    const redirect_uri = "http://localhost:9/callback";
    const { client_id } = await (await fetch(`${base}/api/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude Code", redirect_uris: [redirect_uri], token_endpoint_auth_method: "none" }),
    })).json() as { client_id: string };
    const query = new URLSearchParams({
      client_id, redirect_uri, response_type: "code", state: "smoke", scope: "studio-os", resource: `${base}/api/mcp`,
      code_challenge: createHash("sha256").update("smoke").digest("base64url"), code_challenge_method: "S256",
    });
    // The page once decided before the saved sign-in had loaded, about one time in eight.
    for (let visit = 0; visit < 8; visit++) {
      const consent = await page.context().newPage();
      await consent.goto(`${base}/oauth/authorize?${query}`);
      await consent.getByRole("button", { name: "Allow" }).waitFor();
      await consent.close();
    }
  });

  const editor = page.locator(".editor-shell");
  const slug = new URL(page.url()).searchParams.get("project")!;
  await step("write a note and save it", async () => {
    await editor.getByText("Drop references or connect a coding agent").waitFor();
    await page.keyboard.press("t");
    await page.mouse.click(700, 420);
    await editor.locator("[contenteditable]:focus").waitFor();
    await page.keyboard.type(NOTE);
    await page.keyboard.press("Enter");
    const note = editor.getByText(NOTE).last();
    await note.waitFor();
    const token = await page.evaluate(() =>
      Object.entries(localStorage).find(([key]) => key.startsWith("__convexAuthJWT"))?.[1]);
    const convex = new ConvexHttpClient(convexUrl, { auth: token });
    const project = await convex.query(api.projects.getBySlug, { slug });
    await until("A save on the server", 30, async () => {
      const saved = withDecodedCanvasState(await convex.query(api.projects.loadCanvas, { projectId: project!._id }));
      return JSON.stringify(saved).includes(NOTE);
    });
    // Playwright counts a transparent element as visible, so check that the note's pixels differ from each other.
    const { entropy } = await sharp(await note.screenshot()).stats();
    assert.ok(entropy > 0.5, "the note is on the page but nobody can see it");
  });

  await step("find the note from a second browser", async () => {
    const { cookies, origins } = await page.context().storageState();
    const signInOnly = origins.map((origin) => ({
      ...origin,
      localStorage: origin.localStorage.filter(({ name }) => name.startsWith("__convexAuth")),
    }));
    const second = await page.context().browser()!.newContext({ storageState: { cookies, origins: signInOnly } });
    const secondPage = await second.newPage();
    await secondPage.goto(page.url());
    // A trial click fails while anything, such as a dialog, covers the note.
    await secondPage.locator(".editor-shell").getByText(NOTE).last().click({ trial: true });
    await second.close();
  });

  await step("say what is wrong when the password is", async () => {
    const email = `wrong-password-${Date.now()}@example.test`;
    await new ConvexHttpClient(convexUrl).action(api.auth.signIn, {
      provider: "password", params: { flow: "signUp", email, password: randomBytes(12).toString("hex") },
    });
    const visitor = await page.context().browser()!.newContext();
    const login = await visitor.newPage();
    await login.goto(`${base}/auth/login`);
    const password = login.getByPlaceholder("Password (8+ characters)");
    const create = login.getByRole("button", { name: "Create account" });
    await password.waitFor();
    await until("An enabled Create account button", 15, async () => {
      await login.getByPlaceholder("you@example.com").fill(email);
      await password.fill("not the password");
      return create.isEnabled();
    });
    await create.click();
    await login.getByText("Wrong password. This email already has an account.").waitFor();
    await login.getByRole("button", { name: "Sign in", exact: true }).click();
    await login.getByText("That email and password don’t match.").waitFor();
    await visitor.close();
  });

  await step("show nothing to a signed-out visitor", async () => {
    const visitor = await page.context().browser()!.newContext();
    const visitorPage = await visitor.newPage();
    await visitorPage.goto(page.url());
    await visitorPage.locator(".editor-shell").waitFor({ timeout: 20_000 });
    await assert.rejects(visitorPage.getByText(NOTE).first().waitFor({ timeout: 5_000 }), /Timeout/, "the note leaked");
    await visitor.close();
  });
  return owner;
}

async function main() {
  const convexUrl = await localConvexUrl();
  configureDeployment();
  execFileSync("npm", ["run", "build"], { stdio: "inherit" });

  const base = `http://localhost:${await freePort()}`;
  const start = () => spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", new URL(base).port], { stdio: "inherit" });
  let server = start();
  const browser = await chromium.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined });
  try {
    await until("An answer from the app", 30, async () => (await fetch(base)).ok);
    if (process.env.STUDIO_CLOUD_ENABLED !== "1") {
      for (const path of ["/cloud?project=app-smoke", "/oauth/pair?request=0123456789abcdef",
        "/cloud/editor?projectId=app-smoke", "/api/cloud/editor", "/api/cloud", "/api/agent/cloud", "/api/oauth/pair"]) {
        const method = path.startsWith("/api/") ? "POST" : "GET";
        const response = await fetch(base + path, { method, redirect: "manual" });
        assert.equal(response.status, 404, `${method} ${path} should be unavailable with cloud off`);
      }
    }
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    page.setDefaultTimeout(20_000);
    const owner = await walkThrough(page, base, convexUrl);
    const projectId = await connectProject(page, base, convexUrl);
    // Keep the same origin and sign-in while turning on the editor for this local process.
    const stopped = once(server, "exit");
    server.kill();
    // A browser connects before it knows what to ask. The server would wait for such a connection for good.
    const late = setTimeout(() => server.kill("SIGKILL"), 5_000);
    await stopped;
    clearTimeout(late);
    process.env.STUDIO_EDITOR_ENABLED = process.env.STUDIO_CLOUD_ENABLED = "1";
    process.env.STUDIO_CLOUD_RUNNER = "vercel";
    server = start();
    await until("The editor-enabled app", 30, async () => (await fetch(base)).ok);
    const visitor = account();
    const createVisitor = (tab: Page, origin: string, next: string) => signUp(tab, origin, next, visitor);
    const signBackIn = async (tab: Page, as: "owner" | "visitor") => {
      const { email, password } = as === "owner" ? owner : visitor;
      await tab.getByPlaceholder("Password (8+ characters)").waitFor();
      await tab.getByPlaceholder("you@example.com").fill(email);
      await tab.getByPlaceholder("Password (8+ characters)").fill(password);
      await tab.getByRole("button", { name: "Sign in", exact: true }).click();
      await tab.waitForURL(base + "/home");
    };
    await projectJourney(page, base, projectId, createVisitor, signBackIn)
      .then(() => screensJourney(page, base, projectId, convexUrl))
      .then(() => emptyCanvasJourney(page, base, convexUrl)).catch(async error => {
      await page.screenshot({ path: FAILURE_SCREENSHOT }).catch(() => {});
      throw error;
    });
    if (process.env.STUDIO_EDITOR_TIMINGS === "1") {
      const { screenTiming } = await import("./editor/measure-screen");
      await screenTiming(page, base, convexUrl);
    }
    console.log("app smoke passed");
  } finally {
    await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
