/** Studio's Mac app as a person has it: their own home folder, repo, shell files and agent, and the real window. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright";
import { ownScreen } from "./screen";

const mac = path.join(__dirname, "..", "..", "packages", "mac");
/** Pictures of each step, for looking at. */
const shots = process.env.STUDIO_OS_MAC_SHOTS;

export const SHOP = {
  "package.json": JSON.stringify({ name: "shop", scripts: { dev: "node server.mjs" } }),
  "package-lock.json": "{}",
  "index.html": '<!doctype html><title>Shop</title><link rel="stylesheet" href="/app.css"><h1>Coffee</h1><button class="order">Order now</button> <input aria-label="Note"><p><a href="/" target="_blank">Second window</a></p><script src="/app.js"></script>',
  "app.css": "body { margin: 0; padding: 60px; font: 16px system-ui }\n.order { height: 44px; padding: 0 20px; border: 0; border-radius: 4px; background: #222; color: #fff }\n",
  "app.js": 'new EventSource("/changes").onmessage = () => location.reload();\n',
  // Prints its address the way Vite does, with the port in bold.
  "server.mjs": `import { createServer } from "node:http";
import { readFileSync, watch, writeFileSync } from "node:fs";
const open = new Set();
let timer;
watch(".", (_, file) => { if (!/^(index\\.html|app\\.)/.test(String(file))) return; clearTimeout(timer); timer = setTimeout(() => open.forEach((res) => res.write("data: x\\n\\n")), 25); });
const server = createServer((req, res) => {
  if (req.url === "/changes") { res.writeHead(200, { "content-type": "text/event-stream" }).write("\\n"); open.add(res); return res.on("close", () => open.delete(res)); }
  const file = req.url === "/" ? "index.html" : req.url.slice(1);
  if (!["index.html", "app.css", "app.js"].includes(file)) return res.writeHead(404).end();
  res.setHeader("content-type", file.endsWith("css") ? "text/css" : file.endsWith("js") ? "text/javascript" : "text/html").end(readFileSync(file));
}).listen(0, "127.0.0.1", () => {
  writeFileSync(process.env.HOME + "/server.pid", String(process.pid));
  console.log("Docs: https://example.com/guide");
  console.log("  \\u001b[32m➜\\u001b[39m  \\u001b[1mLocal\\u001b[22m:   \\u001b[36mhttp://localhost:\\u001b[1m" + server.address().port + "\\u001b[22m/\\u001b[39m");
});
`,
};

/** Plays the person's agent. It asks one question first, as a real one does in a new folder, then does what Studio's command prints. With a file named `shapes` in the home folder, its ideas can be shaped by hand. */
const AGENT = `#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const note = (line) => appendFileSync(process.env.HOME + "/agent.log", JSON.stringify(line) + "\\n");
note({ started: process.argv.slice(2), cwd: process.cwd(), pid: process.pid, electron: Object.keys(process.env).filter((name) => /^ELECTRON|^NODE_OPTIONS/.test(name)) });
const message = process.argv.slice(2).find((arg) => arg.includes(" ideas --project "));
const [, command] = /\`([^\`]+)\`/.exec(message);
const ask = () => process.stdout.write("\\u001b[2J\\u001b[H\\u001b[1mStand-in agent\\u001b[0m\\r\\nDo you trust this folder? (y) ");
ask();
process.stdout.on("resize", ask);
process.stdin.setRawMode(true);
process.stdin.once("data", (key) => { note({ answered: String(key) }); process.stdout.write("\\r\\n"); process.stdout.off("resize", ask); process.stdin.pause(); work(); });
let rounds = -1;
const shapes = existsSync(process.env.HOME + "/shapes");
function work() {
  for (;;) {
    process.stdout.write("Listening\\r\\n");
    const said = execFileSync("/bin/sh", ["-c", command + " --wait 20"], { encoding: "utf8" });
    note({ said });
    const folder = /Look at it first: (\\S+)\\/now\\.png/.exec(said)?.[1];
    if (folder) rounds++;
    if (folder) for (const [at, id] of ["a", "b", "c"].entries()) {
      mkdirSync(path.join(folder, id), { recursive: true });
      writeFileSync(path.join(folder, id, "app.css"), readFileSync("app.css", "utf8").replace(/border-radius: \\d+px/, "border-radius: " + (shapes ? "var(--tune-corner, " + ((at + 1) * 7 + rounds) + "px)" : ((at + 1) * 7 + rounds) + "px")));
      writeFileSync(path.join(folder, id, "idea.json"), JSON.stringify({ title: "Round " + (at + 1), summary: "Rounder by " + (at + 1) + ".",
        controls: shapes ? [{ id: "corner", name: "Corners", unit: "px", min: 0, max: 60, step: 1, start: (at + 1) * 7 + rounds, more: "rounder", less: "sharper" }] : [] }));
    }
    if (/window is closed\\. Stop/.test(said)) return;
  }
}
`;

/** Presses real keys on the X display, which land wherever the keyboard is. The names are X's own. */
const PRESS = `
import ctypes, sys, time
x = ctypes.CDLL("libX11.so.6"); t = ctypes.CDLL("libXtst.so.6")
x.XOpenDisplay.restype = ctypes.c_void_p; x.XStringToKeysym.restype = ctypes.c_ulong
x.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]; x.XFlush.argtypes = [ctypes.c_void_p]
t.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
d = x.XOpenDisplay(None)
for combo in sys.argv[1:]:
    keys = [x.XKeysymToKeycode(d, x.XStringToKeysym(k.encode())) for k in combo.split("+")]
    for code, down in [(k, 1) for k in keys] + [(k, 0) for k in reversed(keys)]:
        t.XTestFakeKeyEvent(d, code, down, 0)
    x.XFlush(d); time.sleep(0.15)
`;
export const press = async (...combos: string[]) => {
  execFileSync("python3", ["-I", "-c", PRESS, ...combos]);
  await sleep(250);
};

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export async function within<T>(look: () => Promise<T | false | undefined | null> | T | false | undefined | null, what: string, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) {
    const found = await Promise.resolve().then(look).catch(() => undefined);
    if (found) return found;
  }
  return assert.fail(what);
}
/** Still running. One that has ended keeps its number until its parent asks about it, and in a container that can be never. */
export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return !/^Z/.test(execFileSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim());
  } catch { return false; }
};

/** Shows that `alive` still catches a program that was left running. */
async function provesAlive() {
  // The shell becomes the second program, which never asks about the first.
  const parent = spawn("/bin/sh", ["-c", "sleep 0.1 & echo $!; exec sleep 60"], { stdio: ["ignore", "pipe", "ignore"] });
  try {
    const ended = Number(await new Promise((resolve) => parent.stdout.once("data", resolve)));
    assert.ok(alive(parent.pid!), "A program that runs counts as running.");
    await within(() => !alive(ended), "One that has ended does not.");
    process.kill(ended, 0);
    assert.ok(alive(parent.pid!));
  } finally {
    parent.kill("SIGKILL");
  }
}

type Node = { ignored?: boolean; role?: { value: string }; name?: { value: string }; backendDOMNodeId?: number };

/** Studio's part of the page is out of reach of its scripts, so this finds it by role and name, as a screen reader does. `framed` is for a page in the only frame of another. */
export async function inPage(page: Page, framed = false) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  const frame = async () => {
    const { frameTree } = await cdp.send("Page.getFrameTree");
    return (framed ? frameTree.childFrames![0]! : frameTree).frame.id;
  };
  const all = async () => ((await cdp.send("Accessibility.getFullAXTree", { frameId: await frame() })).nodes as Node[]).filter(({ ignored }) => !ignored);
  const find = (role: string, name: RegExp) => within(async () => {
    const node = (await all()).find((each) => each.role?.value === role && name.test(String(each.name?.value ?? "")));
    if (!node?.backendDOMNodeId) return null;
    const [left, top, right, , , bottom] = (await cdp.send("DOM.getContentQuads", { backendNodeId: node.backendDOMNodeId })).quads[0]!;
    return { x: (left! + right!) / 2, y: (top! + bottom!) / 2 };
  }, `The page never showed the ${role} ${name}.`);
  return { find, click: async (role: string, name: RegExp) => { const { x, y } = await find(role, name); await page.mouse.click(x, y); } };
}

/** Says why the real window can't be tried here, or builds it. */
export async function ready(proof: string): Promise<boolean> {
  await provesAlive();
  const why = !existsSync(path.join(mac, "node_modules", "electron", "dist")) ? "Electron isn’t installed in packages/mac" : await ownScreen();
  if (why) console.log(`${proof} skipped (${why}).`);
  else execFileSync(process.execPath, [path.join(mac, "build.mjs")], { stdio: "inherit" });
  return !why;
}

export async function stage() {
  // Stands in for Studio's website, so no proof depends on the real one or reaches it.
  const site = createServer((_request, response) => { response.setHeader("content-type", "text/html").end("<!doctype html><title>Canvas</title><h1>Canvas</h1>"); });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const studio = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "studio-mac-app-")));
  const shop = path.join(home, "code", "shop");
  const write = (file: string, text: string, mode?: number) => {
    mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
    writeFileSync(path.join(home, file), text, { mode });
  };
  for (const [file, text] of Object.entries(SHOP)) write(`code/shop/${file}`, text);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Proof", "-c", "user.email=proof@example.test", ...args], { cwd: shop, encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "start");
  // Like a Mac: the person's own programs are only on the path their shell files set.
  write("tools/claude", AGENT, 0o755);
  for (const file of [".bash_profile", ".bashrc"]) write(file, `export PATH="$HOME/tools:${path.dirname(process.execPath)}:$PATH"\n`);
  const css = () => readFileSync(path.join(shop, "app.css"), "utf8");
  const notes = () => (existsSync(path.join(home, "agent.log")) ? readFileSync(path.join(home, "agent.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>) : []);
  const serverPid = () => Number(readFileSync(path.join(home, "server.pid"), "utf8"));

  const running = new Set<number>();
  const now: { app?: ElectronApplication } = {};
  const launch = async () => {
    now.app = await _electron.launch({
      executablePath: path.join(mac, "node_modules", "electron", "dist", process.platform === "darwin" ? "Electron.app/Contents/MacOS/Electron" : "electron"),
      args: [path.join(mac, "dist"), "--no-sandbox", `--user-data-dir=${path.join(home, "studio")}`],
      env: { ...process.env, HOME: home, SHELL: "/bin/bash", PATH: "/usr/bin:/bin", STUDIO_OS_ORIGIN: studio } as Record<string, string>,
    });
    await now.app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, shop);
    const view = (start: string) => within(() => now.app!.context().pages().find((page) => page.url().startsWith(start)), `No view for ${start}.`, 20_000);
    const ui = await view("studio-app://");
    let step = 0;
    return {
      ui,
      /** The person's app, once it shows. */
      theirs: () => view("http://localhost:").catch(async (error: Error) => { throw new Error(`${error.message} Studio says: ${(await ui.locator("body").innerText()).replace(/\s+/g, " ")}`); }),
      see: async (what: RegExp | string) => { await ui.getByText(what).first().waitFor({ timeout: 20_000 }); },
      shot: async (name: string) => {
        if (!shots) return;
        mkdirSync(shots, { recursive: true });
        await sleep(350);
        execFileSync("import", ["-window", "root", path.join(shots, `${String(++step).padStart(2, "0")}-${name}.png`)]);
      },
      quit: async () => {
        const gone = now.app!.waitForEvent("close");
        await now.app!.evaluate(({ app: electron }) => { setImmediate(() => electron.quit()); });
        await gone;
        now.app = undefined;
      },
    };
  };

  /** Points at the button and asks for something. */
  const askFor = async (page: Page, words: string) => {
    const theirs = await inPage(page);
    await theirs.click("button", /^Change something$/);
    await theirs.find("StaticText", /Click anything/);
    await page.getByRole("button", { name: "Order now" }).click();
    await theirs.find("dialog", /^Change/);
    await page.keyboard.type(words);
    await page.keyboard.press("Enter");
    return theirs;
  };

  /** Whatever happened, nothing of it stays. */
  const clear = async () => {
    await now.app?.close().catch(() => undefined);
    site.closeAllConnections();
    site.close();
    for (const pid of running) if (alive(pid)) process.kill(pid, "SIGKILL");
    rmSync(home, { recursive: true, force: true });
  };
  return { home, shop, studio, write, git, css, notes, serverPid, running, now, launch, askFor, clear };
}
