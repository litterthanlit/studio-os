import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

export type QaSession = {
  baseUrl: string;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  shotsDir: string;
  shot: (name: string, target?: Page) => Promise<string>;
  /** Same-origin fetch from inside the signed-in page, so the Convex Auth JWT rides along. */
  apiFetch: <T = unknown>(pathname: string, init?: { method?: string; body?: unknown }) => Promise<{ status: number; body: T }>;
  close: () => Promise<void>;
};

function bypassSecret(): string {
  const secret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();
  if (!secret) throw new Error("VERCEL_AUTOMATION_BYPASS_SECRET is not set");
  return secret;
}

/**
 * Opens a Vercel test copy behind deployment protection. The bypass header is added only to
 * requests for the preview's own origin, so the secret never reaches fonts, Convex or other hosts.
 */
export async function openPreview(baseUrl: string, shotsDir: string): Promise<QaSession> {
  const origin = new URL(baseUrl).origin;
  const secret = bypassSecret();
  mkdirSync(shotsDir, { recursive: true });

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (new URL(request.url()).origin !== origin) return route.continue();
    return route.continue({
      headers: { ...request.headers(), "x-vercel-protection-bypass": secret, "x-vercel-set-bypass-cookie": "true" },
    });
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log(`  [pageerror] ${error.message}`));

  let counter = 0;
  const shot = async (name: string, target: Page = page) => {
    counter += 1;
    const file = path.join(shotsDir, `${String(counter).padStart(2, "0")}-${name}.png`);
    await target.screenshot({ path: file });
    return file;
  };

  const apiFetch: QaSession["apiFetch"] = async (pathname, init) => {
    return page.evaluate(
      async ({ pathname, method, body }) => {
        const response = await fetch(pathname, {
          method: method ?? (body === undefined ? "GET" : "POST"),
          headers: body === undefined ? undefined : { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        let parsed: unknown = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          // non-JSON body stays text
        }
        return { status: response.status, body: parsed };
      },
      { pathname, method: init?.method, body: init?.body },
    ) as Promise<{ status: number; body: never }>;
  };

  return {
    baseUrl: origin,
    browser,
    context,
    page,
    shotsDir,
    shot,
    apiFetch,
    close: () => browser.close(),
  };
}

/** Signs in through the login page's "Continue as a local user" button (test copies only). */
export async function signInAsLocalUser(session: QaSession, next = "/projects"): Promise<void> {
  const { page, baseUrl } = session;
  await page.goto(`${baseUrl}/auth/login?next=${encodeURIComponent(next)}`, { waitUntil: "domcontentloaded" });
  const button = page.getByRole("button", { name: "Continue as a local user" });
  await button.waitFor({ state: "visible", timeout: 30_000 });
  await button.click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth"), { timeout: 45_000 });
  await page.waitForLoadState("networkidle").catch(() => undefined);
}

/**
 * Signs in with email and password (an existing account). Admin-only routes such as the
 * benchmark routes need an admin account; a local (anonymous) user is never an admin.
 */
export async function signInWithPassword(session: QaSession, email: string, password: string, next = "/projects"): Promise<void> {
  const { page, baseUrl } = session;
  await page.goto(`${baseUrl}/auth/login?next=${encodeURIComponent(next)}`, { waitUntil: "domcontentloaded" });
  const input = page.getByPlaceholder("Password (8+ characters)");
  const toggle = page.getByRole("button", { name: "Use a password instead" });
  // Password-only deployments display the input as soon as provider discovery completes.
  await input.or(toggle).first().waitFor({ state: "visible" });
  if (!(await input.isVisible())) {
    try {
      await toggle.click({ timeout: 2000 });
    } catch (error) {
      // Provider discovery can replace the toggle during the click.
      if (!(await input.isVisible())) throw error;
    }
  }
  await input.waitFor({ state: "visible" });
  await page.getByPlaceholder("you@example.com").fill(email);
  await input.fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth"), { timeout: 45_000 });
  await page.waitForLoadState("networkidle").catch(() => undefined);
}
