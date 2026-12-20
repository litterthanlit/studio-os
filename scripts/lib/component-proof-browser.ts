import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

export function resolveChromiumExecutable(): string | undefined {
  // Prefer chrome-headless-shell when available (stable with srcdoc + route interception).
  const msRoot = "/opt/ms-playwright";
  const explicit = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    process.env.CHROMIUM_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
  ];
  for (const c of explicit) {
    if (c && existsSync(c)) return c;
  }
  if (existsSync(msRoot)) {
    const entries = readdirSync(msRoot);
    for (const dir of entries) {
      const headlessShell = path.join(msRoot, dir, "chrome-headless-shell-linux64/chrome-headless-shell");
      if (existsSync(headlessShell)) return headlessShell;
    }
    for (const dir of entries) {
      for (const rel of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
        const full = path.join(msRoot, dir, rel);
        if (existsSync(full)) return full;
      }
    }
  }
  for (const fallback of ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"]) {
    if (existsSync(fallback)) return fallback;
  }
  try {
    const p = chromium.executablePath();
    if (p && existsSync(p)) return p;
  } catch {
    // ignore
  }
  return undefined;
}
