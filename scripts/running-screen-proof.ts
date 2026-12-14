/** Offline CLI proof. All app traffic stays on a loopback fixture. */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { parseArgs } from "../packages/connect/src/args";
import { captureSession } from "../packages/connect/src/capture";
import type { CaptureManifest } from "../packages/connect/src/types";

const canary = "never-export-this-secret";
const digest = (png: Buffer) => createHash("sha256").update(png).digest("hex");

async function proof(browser: Browser, appUrl: string, home: string) {
  const logs: string[] = [];
  const exports: string[] = [];
  const env = {
    home,
    log(line: string) {
      logs.push(line);
      const folder = line.match(/^Saved screen.png and screen.json in (.*)\. Keep/)?.[1];
      if (folder) exports.push(folder);
    },
  };
  const requests: string[] = [];
  async function signIn(page: Page) {
    await page.context().route("**/*", (route) => {
      const url = route.request().url();
      requests.push(url);
      return url.startsWith(appUrl + "/") ? route.continue() : route.abort();
    });
    await page.goto(appUrl + "/login");
    await page.getByText("Sign in").click();
    await page.waitForURL(appUrl + "/dashboard?private=" + canary);
    await page.evaluate(() => { localStorage.token = "never-export-this-secret"; });
  }
  async function stage(page: Page) {
    await page.selectOption("select", "overdue");
    await page.getByText("Inspect").click();
    await page.waitForSelector("dialog[open]");
    await page.evaluate(() => scrollTo(0, 240));
  }

  const command = parseArgs(["capture", "--viewport", "800x600"]);
  const planned = [
    "cancel", "first", "wrong-route", "reload", "restage",
    "cancel-ready", "navigate", "cancel-export", "same", "regression",
  ];
  let action: string | undefined;
  const previews: string[] = [];
  const reloads: string[] = [];
  await captureSession(browser, env, command.capture!, async (prompt) => {
    const page = browser.contexts()[0]!.pages()[0]!;
    if (prompt.startsWith("Type preview")) {
      assert.equal(prompt.includes("recapture"), exports.length > 0, "only an in-session export enables recapture");
      action = planned.shift();
      if (!action) return "";
      if (action === "cancel") {
        await signIn(page);
        await stage(page);
      } else if (action === "first") {
        assert.deepEqual(await readdir(home), [], "discarding preview writes nothing");
      } else if (action === "wrong-route") {
        await page.evaluate(() => history.pushState(null, "", "/other"));
        return "recapture";
      } else if (action === "reload") {
        assert.ok(!requests.includes(appUrl + "/other"), "a different route must never be reloaded");
        await page.evaluate(() => history.back());
        await page.waitForURL(appUrl + "/dashboard?private=" + canary);
        return "reload";
      } else if (action === "restage") {
        assert.equal(await page.locator("dialog").isVisible(), false);
      } else {
        if (action === "cancel-export") {
          await page.evaluate(() => history.back());
          await page.waitForURL(appUrl + "/dashboard?private=" + canary);
        }
        if (action === "same") {
          assert.equal(exports.length, 1, "canceled recaptures write nothing");
          assert.equal((await readdir(path.join(home, ".studio-os", "captures"))).length, 1);
        }
        if (action === "regression") await page.setExtraHTTPHeaders({ "X-Fixture-Revision": "changed" });
        await page.setViewportSize({ width: 900, height: 500 });
        return "recapture";
      }
      return "preview";
    }
    if (prompt.startsWith("Type ready")) {
      reloads.push(action!);
      assert.equal(await page.evaluate(() => performance.getEntriesByType("navigation")[0]?.toJSON().type), "reload");
      assert.deepEqual(page.viewportSize(), { width: 800, height: 600 });
      assert.equal(await page.locator("dialog").isVisible(), false);
      assert.equal(browser.contexts()[1]!.pages().length, 0, "wait for restaging before preview");
      if (action === "cancel-ready") return "";
      await stage(page);
      await page.evaluate(() => scrollTo(0, 0));
      if (action === "navigate") await page.evaluate(() => history.pushState(null, "", "/other"));
      return "ready";
    }
    assert.ok(!["wrong-route", "navigate", "cancel-ready"].includes(action!), "changed or canceled state cannot reach preview");
    const preview = browser.contexts()[1]!.pages()[0]!;
    const src = await preview.locator("img").getAttribute("src");
    assert.ok(src?.startsWith("data:image/png;base64,"));
    assert.deepEqual(await preview.context().cookies(), [], "preview has no app cookies");
    if (prompt.startsWith("Type same")) return action === "restage" ? "" : "same";
    assert.ok(prompt.startsWith("Type export"));
    if (action === "cancel" || action === "cancel-export") return "";
    previews.push(digest(Buffer.from(src!.split(",")[1]!, "base64")));
    return "export";
  });
  assert.equal(browser.contexts().length, 0, "discard session on exit");
  assert.deepEqual(reloads, ["cancel-ready", "navigate", "cancel-export", "same", "regression"]);
  assert.ok(logs.some((line) => line.includes("original app route")));
  assert.equal(exports.length, 3);
  assert.equal(previews[0], previews[1], "reloading + restoring the same state matches exactly");
  assert.notEqual(previews[1], previews[2], "a real CSS regression changes the captured pixels");
  const manifests: CaptureManifest[] = [];
  for (const [i, folder] of exports.entries()) {
    assert.deepEqual((await readdir(folder)).sort(), ["screen.json", "screen.png"]);
    const file = path.join(folder, "screen.json");
    const png = await readFile(path.join(folder, "screen.png"));
    const json = await readFile(file, "utf8");
    const m: CaptureManifest = JSON.parse(json);
    manifests.push(m);
    assert.equal(png.includes(canary) || json.includes(canary), false);
    assert.equal(digest(png), previews[i], "reviewed and written bytes are identical");
    assert.match(m.stateKey, /^[a-f0-9-]{36}$/);
    assert.deepEqual(m, {
      version: 1, sha256: digest(png), stateKey: manifests[0]!.stateKey, scope: "viewport",
      width: 800, height: 600, dpr: 1, scrollX: 0, scrollY: 240, pixelWidth: 800, pixelHeight: 600,
    });
    if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o077, 0);
  }

  const key = randomUUID();
  for (const [args, expected] of [
    [["--resume", path.join(exports[0]!, "screen.json")], manifests[0]!.stateKey],
    [["--state-key", key, "--viewport", "800x600"], key],
  ] as const) {
    let count = 0;
    await captureSession(browser, env, parseArgs(["capture", ...args]).capture!, async (prompt) => {
      if (prompt.startsWith("Type same")) return count === 1 ? "" : "same";
      if (prompt.startsWith("Type export")) {
        assert.equal(count, 2, "must confirm staged state before reusing a key");
        return "export";
      }
      if (++count === 1) {
        const page = browser.contexts()[0]!.pages()[0]!;
        await signIn(page);
        await stage(page);
      }
      return count < 3 ? "preview" : "";
    });
    const m = JSON.parse(await readFile(path.join(exports.at(-1)!, "screen.json"), "utf8"));
    assert.equal(m.stateKey, expected);
    assert.equal(m.sha256, previews[0]);
  }
  assert.equal(exports.length, 5);
  assert.equal(logs.join("").includes(canary), false);
  assert.ok(requests.every((url) => url.startsWith(appUrl + "/")), "no external application requests");
}

async function main() {
  assert.throws(() => parseArgs(["capture", "--token", canary]));
  assert.throws(() => parseArgs(["capture", "--state-key", canary]));
  assert.throws(() => parseArgs(["capture", "--resume", "x", "--viewport", "800x600"]));
  assert.throws(() => parseArgs(["connect", "--resume", "x"]));
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    console.log("CLI parsing passed. Running-screen browser proof disabled.");
    return;
  }
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html");
    if (req.url === "/login") return res.end('<a href="/auth">Sign in</a>');
    if (req.url === "/auth") {
      res.writeHead(302, { "Set-Cookie": "auth=" + canary + "; HttpOnly; Path=/", Location: "/dashboard?private=" + canary });
      return res.end();
    }
    if (req.headers.cookie !== "auth=" + canary) return res.writeHead(401).end();
    const color = req.headers["x-fixture-revision"] === "changed" ? "red" : "#ffe";
    res.end(`<!doctype html><body style="height:2000px;background:${color}">
      <select><option>all</option><option>overdue</option></select>
      <button onclick="if(document.querySelector('select').value==='overdue') document.querySelector('dialog').showModal()">Inspect</button>
      <dialog>Overdue invoices</dialog></body>`);
  });
  const home = await mkdtemp(path.join(tmpdir(), "studio-capture-proof-"));
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    const executablePath = [process.env.PUPPETEER_EXECUTABLE_PATH, "/usr/bin/chromium", "/usr/bin/google-chrome"]
      .find((candidate) => candidate && existsSync(candidate));
    const browser = await chromium.launch({ executablePath });
    try {
      await proof(browser, "http://127.0.0.1:" + addr.port, home);
    } finally {
      await browser.close();
    }
  } finally {
    server.close();
    await rm(home, { recursive: true, force: true });
  }
  console.log("Running-screen proof passed. Login, consent, recapture, resume and visual regression exercised.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
