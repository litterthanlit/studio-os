import type { Browser, BrowserContext, BrowserType, LaunchOptions } from "playwright-core";

const missing = (error: unknown) => /is not found at|Executable doesn't exist/.test(String(error));

/** Use the browser this computer already has. Playwright's own Chromium is the last resort. */
async function firstInstalled<T>(launch: (chromium: BrowserType, options: LaunchOptions) => Promise<T>): Promise<T> {
  const { chromium } = await import("playwright-core");
  for (const channel of ["chrome", "msedge", undefined]) {
    try {
      return await launch(chromium, { channel, headless: false, chromiumSandbox: true });
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
  throw new Error("No supported browser.");
}

export const openBrowser = (): Promise<Browser> => firstInstalled((chromium, options) => chromium.launch(options));

/** An ordinary window that stays signed in between runs. It follows the person's own dark mode, motion and contrast settings. */
export const openWindow = (profile: string): Promise<BrowserContext> => firstInstalled((chromium, options) =>
  chromium.launchPersistentContext(profile, {
    ...options, viewport: null, acceptDownloads: false, args: ["--window-size=1440,980"],
    colorScheme: null, reducedMotion: null, forcedColors: null, contrast: null,
  }));
