/** Someone opens Studio's Mac app, chooses their folder, asks for ideas and keeps one. Their own agent starts by itself, and nothing is left behind. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright";

const mac = path.join(__dirname, "..", "packages", "mac");
/** Pictures of each step, for looking at. */
const shots = process.env.STUDIO_OS_MAC_SHOTS;

const SHOP = {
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

/** Plays the person's agent. It asks one question first, as a real one does in a new folder, then does what Studio's command prints. */
const AGENT = `#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const note = (line) => appendFileSync(process.env.HOME + "/agent.log", JSON.stringify(line) + "\\n");
note({ started: process.argv.slice(2), cwd: process.cwd(), pid: process.pid, electron: Object.keys(process.env).filter((name) => /^ELECTRON|^NODE_OPTIONS/.test(name)) });
const message = process.argv.slice(2).find((arg) => arg.includes(" ideas --project "));
const [, command] = /\`([^\`]+)\`/.exec(message);
process.stdout.write("\\u001b[1mStand-in agent\\u001b[0m\\r\\nDo you trust this folder? (y) ");
process.stdin.setRawMode(true);
process.stdin.once("data", (key) => { note({ answered: String(key) }); process.stdout.write("\\r\\n"); process.stdin.pause(); work(); });
let rounds = -1;
function work() {
  for (;;) {
    process.stdout.write("Listening\\r\\n");
    const said = execFileSync("/bin/sh", ["-c", command + " --wait 20"], { encoding: "utf8" });
    note({ said });
    const folder = /Look at it first: (\\S+)\\/now\\.png/.exec(said)?.[1];
    if (folder) rounds++;
    if (folder) for (const [at, id] of ["a", "b", "c"].entries()) {
      mkdirSync(path.join(folder, id), { recursive: true });
      writeFileSync(path.join(folder, id, "app.css"), readFileSync("app.css", "utf8").replace(/border-radius: \\d+px/, "border-radius: " + ((at + 1) * 7 + rounds) + "px"));
      writeFileSync(path.join(folder, id, "idea.json"), JSON.stringify({ title: "Round " + (at + 1), summary: "Rounder by " + (at + 1) + ".", controls: [] }));
    }
    if (/window is closed/.test(said)) return;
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
const press = async (...combos: string[]) => {
  execFileSync("python3", ["-I", "-c", PRESS, ...combos]);
  await sleep(250);
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function within<T>(look: () => Promise<T | false | undefined | null> | T | false | undefined | null, what: string, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) {
    const found = await Promise.resolve().then(look).catch(() => undefined);
    if (found) return found;
  }
  return assert.fail(what);
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

type Node = { ignored?: boolean; role?: { value: string }; name?: { value: string }; backendDOMNodeId?: number };

/** Studio's part of the page is out of reach of its scripts, so this finds it by role and name, as a screen reader does. */
async function inPage(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  const all = async () => ((await cdp.send("Accessibility.getFullAXTree")).nodes as Node[]).filter(({ ignored }) => !ignored);
  const find = (role: string, name: RegExp) => within(async () => {
    const node = (await all()).find((each) => each.role?.value === role && name.test(String(each.name?.value ?? "")));
    if (!node?.backendDOMNodeId) return null;
    const [left, top, right, , , bottom] = (await cdp.send("DOM.getContentQuads", { backendNodeId: node.backendDOMNodeId })).quads[0]!;
    return { x: (left! + right!) / 2, y: (top! + bottom!) / 2 };
  }, `The page never showed the ${role} ${name}.`);
  return { find, click: async (role: string, name: RegExp) => { const { x, y } = await find(role, name); await page.mouse.click(x, y); } };
}

async function main() {
  if (!existsSync(path.join(mac, "node_modules", "electron", "dist"))) {
    return console.log("Mac app proof skipped (Electron isn’t installed in packages/mac).");
  }
  if (process.platform === "linux" && !process.env.DISPLAY) return console.log("Mac app proof skipped (no display, run under xvfb-run).");
  execFileSync(process.execPath, [path.join(mac, "build.mjs")], { stdio: "inherit" });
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
  let app: ElectronApplication | undefined;
  const launch = async () => {
    app = await _electron.launch({
      executablePath: path.join(mac, "node_modules", "electron", "dist", process.platform === "darwin" ? "Electron.app/Contents/MacOS/Electron" : "electron"),
      args: [path.join(mac, "dist"), "--no-sandbox", `--user-data-dir=${path.join(home, "studio")}`],
      env: { ...process.env, HOME: home, SHELL: "/bin/bash", PATH: "/usr/bin:/bin" } as Record<string, string>,
    });
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, shop);
    const view = (start: string) => within(() => app!.context().pages().find((page) => page.url().startsWith(start)), `No view for ${start}.`, 20_000);
    const ui = await view("studio-app://");
    let step = 0;
    return {
      ui,
      /** The person's app, once it shows. */
      theirs: () => view("http://localhost:"),
      see: async (what: RegExp | string) => { await ui.getByText(what).first().waitFor({ timeout: 20_000 }); },
      shot: async (name: string) => {
        if (!shots) return;
        mkdirSync(shots, { recursive: true });
        await sleep(350);
        execFileSync("import", ["-window", "root", path.join(shots, `${String(++step).padStart(2, "0")}-${name}.png`)]);
      },
      quit: async () => {
        const gone = app!.waitForEvent("close");
        await app!.evaluate(({ app: electron }) => { setImmediate(() => electron.quit()); });
        await gone;
        app = undefined;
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

  try {
    const first = await launch();
    const { ui } = first;
    await first.see("Open your app");
    await first.shot("open");
    await ui.getByRole("button", { name: /Choose/ }).click();
    await first.see("Run shop?");
    await first.see("npm run dev");
    assert.ok(!existsSync(path.join(home, "server.pid")), "Nothing of theirs runs before they say so.");
    await first.shot("run");
    await ui.getByRole("button", { name: /^Run/ }).click();
    const page = await first.theirs();
    const theirs = await inPage(page);
    await theirs.find("button", /^Change something$/);
    running.add(serverPid());
    assert.deepEqual(notes(), [], "No agent starts before there is something to do.");
    await first.shot("app");
    console.log("  a folder becomes a running app, with nothing to set up");

    await page.getByRole("link", { name: "Second window" }).click();
    const popup = await within(() => app!.context().pages().find((each) => each !== page && each.url() === page.url()), "The app's own second window never opened.");
    await (await inPage(popup)).find("button", /^Change something$/);
    await popup.close();

    await askFor(page, "Make it rounder");
    await first.see("Who makes your ideas?");
    await within(async () => await ui.getByRole("button", { name: /Claude Code/ }).isEnabled(), "Their agent was never found.");
    await theirs.find("StaticText", /^Choose who makes your ideas first\.$/);
    await first.shot("choose");
    await ui.getByRole("button", { name: /Claude Code/ }).first().click();
    const { started, cwd, pid, electron } = await within(() => notes()[0], "The agent never started.");
    running.add(Number(pid));
    assert.equal(cwd, shop);
    assert.deepEqual(electron, [], "Nothing of Studio's own reaches the agent.");
    assert.deepEqual((started as string[]).slice(1, 2), ["--allowedTools"]);
    assert.doesNotMatch(String(started), /skip-permissions|bypass/);
    await first.see(/needs you/i);
    assert.equal(notes().length, 1, "Studio never answers for the person.");
    await first.shot("needs-you");

    await theirs.find("StaticText", /^Claude Code is waiting for you\.$/);
    // Real keys, to see where they land. Only X can be told to press them.
    const keyboard = process.platform === "linux";
    if (!keyboard) console.log("  real keys skipped (they need an X display)");
    const note = page.getByRole("textbox", { name: "Note" });
    // Every view's document says it has the focus. Only the app knows which view the keys go to.
    const keysGoTo = () => app!.evaluate((modules) => (modules as { webContents: { getFocusedWebContents(): { getURL(): string } | null } }).webContents.getFocusedWebContents()?.getURL() ?? "");
    const inTerminal = async () => (await keysGoTo()).startsWith("studio-app:")
      && await ui.evaluate(() => document.activeElement?.closest("#view-agent") !== null && document.activeElement?.tagName === "TEXTAREA");
    if (keyboard) {
      // Choosing an agent took the chooser away, so the keyboard went to their page.
      await note.focus();
      await press("q");
      assert.equal(await note.inputValue(), "q", "The drawer that Studio opens takes no keys.");
      await press("Control_L+j");
      await within(inTerminal, "The shortcut never moved the keyboard into the open drawer.");
    } else await ui.locator("#view-agent .xterm-helper-textarea").focus();
    // They answer it in Studio's own terminal, with the keyboard.
    if (keyboard) await press("y");
    else await ui.keyboard.press("y");
    await within(() => notes().find(({ answered }) => answered === "y"), "What they typed never reached the agent.");
    const { said } = await within(() => notes().find(({ said: text }) => /Make it rounder/.test(String(text))), "The agent never heard what they want.", 30_000);
    assert.match(String(said), /“Order now”/);
    await within(async () => !(await ui.locator("#panel").isVisible()), "The terminal stayed after the agent had what it needs.");
    if (keyboard) {
      // The drawer closed itself with the keyboard in it. Their page reloads as ideas arrive, so ask where keys go.
      await within(async () => (await keysGoTo()) === page.url(), "The drawer closed itself, and the keyboard did not come back.");
    }
    for (const name of [/Round 1/, /Round 2/, /Round 3/]) await theirs.find("radio", name);
    await first.shot("ideas");
    assert.match(css(), /border-radius: 4px/, "Trying the ideas out leaves the code as it was.");
    await theirs.click("radio", /Round 2/);
    await within(() => /border-radius: 14px/.test(css()), "The idea never showed.");
    await within(async () => await page.getByRole("button", { name: "Order now" }).evaluate((button) => getComputedStyle(button).borderRadius) === "14px", "The page never drew the idea.");
    await first.shot("trying");
    await theirs.click("button", /^Keep B$/);
    await theirs.click("button", /^Done$/);
    await within(() => notes().some(({ said: text }) => /kept B · Round 2/.test(String(text))), "The agent never heard what was kept.", 30_000);
    assert.match(css(), /border-radius: 14px/);
    assert.equal(git("status", "--short").trim(), "M app.css", "Only what they kept is in their repo.");
    await first.shot("kept");
    if (keyboard) {
      const drawer = () => ui.locator("#panel").isVisible();
      // Nothing reloads their page now.
      await note.fill("");
      await note.focus();
      await press("Control_L+j");
      await within(inTerminal, "The shortcut never opened the drawer with the keyboard in it.");
      await press("k");
      assert.equal(await note.inputValue(), "");
      await press("Control_L+j");
      await within(async () => !(await drawer()), "The shortcut never closed the drawer.");
      await press("w");
      assert.equal(await note.inputValue(), "w", "Closing the drawer did not return to the page.");

      // Switching places takes the keyboard along, both ways.
      await press("Control_L+2");
      await within(async () => (await keysGoTo()).startsWith("https://studio-os.io"), "The keyboard did not go to the canvas.");
      await press("Control_L+1");
      await within(async () => (await keysGoTo()) === page.url(), "The keyboard did not come back from the canvas.");
      await press("r");
      await within(async () => await note.inputValue() === "wr", "Back in the app, the keyboard was nowhere.");

      // Zoom goes where the keyboard is.
      type Zoomed = { getURL(): string; getZoomFactor(): number };
      // Theirs first, then the interface.
      const zooms = () => app!.evaluate((modules) => (modules as { webContents: { getAllWebContents(): Zoomed[] } }).webContents.getAllWebContents()
        .filter((each) => /^(studio-app:|http:\/\/localhost:)/.test(each.getURL())).sort((a, b) => a.getURL().localeCompare(b.getURL())).map((each: { getZoomFactor(): number }) => each.getZoomFactor().toFixed(2)));
      await press("Control_L+Shift_L+equal");
      await within(async () => (await zooms())[0] !== "1.00", "Their page never zoomed.");
      assert.equal((await zooms())[1], "1.00");
      await press("Control_L+0", "Control_L+j");
      await within(inTerminal, "No terminal to zoom from.");
      await press("Control_L+Shift_L+equal", "Control_L+Shift_L+equal", "Control_L+Shift_L+equal", "Control_L+Shift_L+equal", "Control_L+Shift_L+equal");
      await within(async () => (await zooms())[1] === "2.00", "The interface never reached 200%.");
      assert.equal((await zooms())[0], "1.00");
      await within(() => JSON.parse(readFileSync(path.join(home, "studio", "studio-os.json"), "utf8")).zoom === 2, "The size was not kept.");
      await first.shot("interface-200");
      await press("Control_L+minus", "Control_L+0");
      await within(async () => (await zooms())[1] === "1.00", "The interface never came back to its own size.");
      await press("Control_L+j");
      await within(async () => !(await drawer()), "The drawer stayed.");
      console.log("  real keys land where the person is, through the drawer, the canvas and zoom");
    }
    console.log("  their own agent starts by itself, asks them once, and one idea is kept");

    const kept = css();
    await askFor(page, "Rounder still");
    await theirs.find("radio", /Round 3/);
    await theirs.click("radio", /Round 3/);
    await sleep(600);
    await first.quit();
    assert.equal(css(), kept, "Quitting while an idea shows puts their code back.");
    await within(() => [...running].every((each) => !alive(each)), "Something they never started themselves is still running.", 3000);
    console.log("  quitting in the middle puts everything back and leaves nothing running");

    const second = await launch();
    await second.ui.getByRole("button", { name: /shop/ }).first().click();
    await (await inPage(await second.theirs())).find("button", /^Change something$/);
    running.add(serverPid());
    console.log("  the next time is one click");

    const again = await askFor(await second.theirs(), "Rounder again");
    const { pid: next } = await within(() => notes().filter(({ started: each }) => each)[1], "Their agent never started again.", 30_000);
    running.add(Number(next));
    await second.see(/needs you/i);
    await second.ui.locator("#view-agent .xterm-helper-textarea").focus();
    await second.ui.keyboard.press("y");
    await again.click("radio", /Round 1/);
    await within(() => css() !== kept, "The idea never showed.");
    const gone = app!.waitForEvent("close");
    app!.process().kill("SIGKILL");
    await gone;
    app = undefined;
    assert.notEqual(css(), kept);
    write("code/shop/server.mjs", "throw new Error('No database.');\n");
    const third = await launch();
    await third.ui.getByRole("button", { name: /shop/ }).first().click();
    await third.see("Your app stopped");
    await third.see(/Your files are back as they were/);
    await third.shot("after a crash");
    assert.equal(css(), kept, "Their code comes back after a crash, even when their app doesn’t start.");
    await third.quit();
    write("code/shop/server.mjs", SHOP["server.mjs"]);
    await within(() => [...running].every((each) => !alive(each)), "The crash left something running.", 3000);
    assert.equal(git("status", "--short").trim(), "M app.css");
    console.log("  after a crash their code is back before their app has to start");

    // A folder without Git, and then the same folder after doing what Studio says.
    const loose = path.join(home, "code", "loose");
    for (const [file, text] of Object.entries(SHOP)) write(`code/loose/${file}`, text);
    const fourth = await launch();
    await fourth.ui.evaluate(() => void (window as unknown as { studio: { ask: { closeApp(): void } } }).studio.ask.closeApp());
    await app!.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, loose);
    await fourth.ui.getByRole("button", { name: "Choose folder" }).click();
    await fourth.ui.getByRole("button", { name: /^Run/ }).click();
    await fourth.see(/Run git init in this folder, then open it again\./);
    await (await fourth.theirs()).getByRole("button", { name: "Order now" }).waitFor();
    running.add(serverPid());
    await fourth.shot("no-git");
    execFileSync("git", ["init", "-q"], { cwd: loose });
    await fourth.ui.evaluate((folder) => void (window as unknown as { studio: { ask: { openRecent(folder: string): void } } }).studio.ask.openRecent(folder), loose);
    // The app starts again from the beginning, on a new port.
    await within(() => serverPid() && !running.has(serverPid()), "The folder never opened again.", 20_000);
    running.add(serverPid());
    const back = await within(async () => {
      const page = app!.context().pages().find((each) => each.url().startsWith("http://localhost:"));
      return page && (await page.getByRole("button", { name: "Order now" }).count()) ? page : null;
    }, "The app never came back.", 20_000);
    const asked = await askFor(back, "Make it bolder");
    await fourth.see(/Answer below\./);
    await fourth.ui.locator("#view-agent .xterm-helper-textarea").focus();
    await fourth.ui.keyboard.press("y");
    await asked.find("radio", /Round 1/);
    assert.equal(await fourth.ui.getByText(/Run git init/).count(), 0);
    await fourth.quit();
    await within(() => [...running].every((each) => !alive(each)), "The fourth time left something running.", 3000);
    console.log("  after git init, opening the folder again gives ideas");
    console.log("Mac app proof passed.");
  } catch (error) {
    console.error("The agent’s side:", notes());
    throw error;
  } finally {
    await app?.close().catch(() => undefined);
    for (const pid of running) if (alive(pid)) process.kill(pid, "SIGKILL");
    rmSync(home, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
