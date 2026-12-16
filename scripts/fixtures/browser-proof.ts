import { existsSync } from "node:fs";
import puppeteer, { type Browser } from "puppeteer-core";

/** Prefer a local Chromium, with the project's serverless build for Linux CI. */
export async function launchProofBrowser(): Promise<Browser> {
  const local = [
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].find(existsSync);
  const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || local ||
    await (await import("@sparticuz/chromium")).default.executablePath();
  return puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
}
