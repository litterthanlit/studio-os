import type { Browser } from "puppeteer-core";

async function resolveExecutablePath(): Promise<string | null> {
  const fromEnv = process.env.PUPPETEER_EXECUTABLE_PATH?.trim();
  if (fromEnv) return fromEnv;

  const { access } = await import("node:fs/promises");
  for (const candidate of ["/usr/local/bin/google-chrome", "/usr/bin/google-chrome", "/usr/bin/chromium-browser", "/usr/bin/chromium"]) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // try next
    }
  }

  serverlessChromium ??= unpackServerlessChromium();
  const path = await serverlessChromium;
  if (!path) serverlessChromium = null;
  return path;
}

/**
 * One unpack per process. `executablePath()` reports `/tmp/chromium` as soon as that file
 * exists, but the file appears when unpacking starts, before the AL2023 libraries
 * (libnss3.so) are extracted. Concurrent renders on a cold instance would launch a
 * half-written browser, so every caller awaits the same unpack.
 */
let serverlessChromium: Promise<string | null> | null = null;

async function unpackServerlessChromium(): Promise<string | null> {
  try {
    const chromium = await import("@sparticuz/chromium");
    return await chromium.default.executablePath();
  } catch {
    return null;
  }
}

function proxyLaunchArgs(): string[] {
  const proxy = process.env.HTTPS_PROXY?.trim() || process.env.https_proxy?.trim();
  return proxy ? [`--proxy-server=${proxy}`] : [];
}

/** Launches headless Chromium (system, PUPPETEER_EXECUTABLE_PATH, or the serverless build). Throws when none exists. */
export async function launchRenderBrowser(): Promise<Browser> {
  const executablePath = await resolveExecutablePath();
  if (!executablePath) throw new Error("No Chromium executable found");

  const puppeteer = await import("puppeteer-core");
  const args = [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--font-render-hinting=none",
    "--lang=en-US",
    ...proxyLaunchArgs(),
  ];
  if (executablePath.startsWith("/tmp/")) {
    const chromium = await import("@sparticuz/chromium");
    args.unshift(...chromium.default.args);
  }
  return puppeteer.default.launch({
    executablePath,
    headless: true,
    // DevTools over stdio, not a localhost WebSocket: proxy settings in the environment cannot intercept it.
    pipe: true,
    args,
  });
}
