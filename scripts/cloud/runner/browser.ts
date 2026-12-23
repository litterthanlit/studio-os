import { existsSync } from "node:fs";
import { chromium } from "playwright";

export async function launchBrowser() {
  const executablePath =
    process.env.CHROMIUM_PATH || (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined);
  return chromium.launch({ executablePath });
}
