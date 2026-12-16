import { existsSync } from "node:fs";
import { chromium } from "playwright";
import puppeteer, { type Browser } from "puppeteer-core";

/** Mount editor fixtures in an isolated Chromium without starting a Next server. */
export async function launchProofBrowser(): Promise<Browser> {
  const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || [
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    chromium.executablePath(),
  ].find(existsSync);
  if (!executablePath) {
    console.log("SKIP browser proof (install Chromium or set PUPPETEER_EXECUTABLE_PATH)");
    process.exit(0);
  }
  return puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
}
