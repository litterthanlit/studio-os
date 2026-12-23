/**
 * Ideas in the Mac app's own window. A real Electron window, the real server and key, and the agent's real command.
 * Root type checks run without Electron installed, so this file names what it uses of it, and `page.ts` comes in through the bundle.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type RequestListener, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { createRequire } from "node:module";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AppPage, AppWindow } from "../packages/connect/src/ideas";
import { agentFiles, ideas, serveWindow, type Helper } from "../packages/connect/src/look";
import { helperPort } from "../packages/connect/src/protocol";

const root = process.cwd();
const requireHere = createRequire(path.join(root, "package.json"));

// ---- What this uses of Electron ----------------------------------------------------------------------------------------------

type Contents = {
  loadURL(url: string): Promise<void>;
  getURL(): string;
  isDestroyed(): boolean;
  isLoading(): boolean;
  close(): void;
  reload(): void;
  executeJavaScript(code: string): Promise<unknown>;
  openDevTools(options: { mode: "detach" }): void;
  closeDevTools(): void;
  isDevToolsOpened(): boolean;
  forcefullyCrashRenderer(): void;
  listenerCount(event: string): number;
  setWindowOpenHandler(handler: () => { action: "allow" }): void;
  on(event: "did-create-window", listener: (window: { webContents: Contents; close(): void }) => void): void;
  session: { cookies: { set(cookie: object): Promise<void> } };
  debugger: { isAttached(): boolean; listenerCount(event: string): number; sendCommand(method: string, params?: object): Promise<Record<string, never>> };
};
type View = { webContents: Contents; setBounds(bounds: object): void; setVisible(visible: boolean): void };
type BaseWindowLike = { contentView: { addChildView(view: View): void; removeChildView(view: View): void }; destroy(): void; minimize(): void; restore(): void };
type Electron = {
  app: { whenReady(): Promise<void>; exit(code: number): void; on(event: "window-all-closed", listener: () => void): void; commandLine: { appendSwitch(name: string, value?: string): void } };
  BaseWindow: new (options: object) => BaseWindowLike;
  WebContentsView: new (options: object) => View;
  appWindow: (options: { first: Contents }) => AppWindow & { add(contents: Contents): void; end(): void };
};

// ---- The builder's repo and its dev server -----------------------------------------------------------------------------------

const APP: Record<string, string> = {
  "src/app.jsx": `import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "./button";
function App() {
  const [orders, order] = useState(0);
  return <main><h1>Coffee</h1><Button onClick={() => order(orders + 1)}>Order now</Button> <Button>Save it</Button><p id="count">{orders} ordered</p></main>;
}
createRoot(document.querySelector("#root")).render(<App />);
`,
  "src/button.jsx": `export function Button(props) {
  return <button className="button" {...props} />;
}
`,
  // Bytes that have to come back exactly: Windows line ends, an accent and no last line end.
  "src/app.css": `body { margin: 40px; font: 16px sans-serif }\r\n/* café ✓ */\r\n.button { height: 40px; padding: 0 20px; border: 0; background: #222; color: #fff }`,
};

function repo() {
  const at = execFileSync("realpath", [mkdtempSync(path.join(tmpdir(), "studio-mac-proof-"))], { encoding: "utf8" }).trim();
  const write = (file: string, text: string) => { mkdirSync(path.dirname(path.join(at, file)), { recursive: true }); writeFileSync(path.join(at, file), text); };
  const read = (file: string) => (existsSync(path.join(at, file)) ? readFileSync(path.join(at, file), "utf8") : null);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Proof", "-c", "user.email=proof@example.test", ...args], { cwd: at, encoding: "utf8" }).trim();
  Object.entries(APP).forEach(([file, text]) => write(file, text));
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("commit", "-qm", "start");
  return { at, write, read, git, remove: () => rmSync(at, { recursive: true, force: true }) };
}

const address = (server: Server) => (server.address() as AddressInfo).port;
const listen = <T extends Server>(server: T, host = "127.0.0.1") => new Promise<T>((resolve) => server.listen(0, host, () => resolve(server)));

/** Styles swap in place and code loads the page again, which are the two things real dev servers do. */
async function devServer(app: ReturnType<typeof repo>) {
  const { buildSync } = requireHere("esbuild") as typeof import("esbuild");
  const open = new Set<ServerResponse>();
  const client = `const link = document.querySelector("link");
    new EventSource("/changes").onmessage = ({ data }) => { if (data === "css") link.href = "/app.css?" + Date.now(); else location.reload(); };`;
  const bundle = () => {
    try {
      return buildSync({
        stdin: { contents: `import "./src/app.jsx";\n${client}`, resolveDir: app.at }, nodePaths: [path.join(root, "node_modules")], bundle: true, write: false,
        jsx: "automatic", jsxDev: true, sourcemap: "inline", outfile: path.join(app.at, "dist/bundle.js"), logLevel: "silent", define: { "process.env.NODE_ENV": '"development"' },
      }).outputFiles[0]!.text;
    } catch (error) {
      return `const shown = document.body.appendChild(document.createElement("vite-error-overlay")).attachShadow({ mode: "open" }).appendChild(document.createElement("p"));
        shown.className = "message"; shown.textContent = ${JSON.stringify(String(error).split("\n")[1] ?? "broken")}; ${client}`;
    }
  };
  let timer: NodeJS.Timeout | undefined;
  let code = false;
  const watcher = watch(path.join(app.at, "src"), { recursive: true }, (_, file) => {
    code ||= !String(file).endsWith(".css");
    clearTimeout(timer);
    timer = setTimeout(() => { open.forEach((res) => res.write(`data: ${code ? "code" : "css"}\n\n`)); code = false; }, 25);
  });
  const server = await listen(createServer((req, res) => {
    if (req.url === "/changes") {
      res.writeHead(200, { "Content-Type": "text/event-stream" }).write("\n");
      open.add(res);
      return res.on("close", () => open.delete(res));
    }
    if (req.url === "/bundle.js") return res.setHeader("Content-Type", "text/javascript").end(bundle());
    if (req.url?.startsWith("/app.css")) return res.setHeader("Content-Type", "text/css").end(app.read("src/app.css"));
    if (new URL(req.url ?? "/", "http://localhost").pathname !== "/") return res.writeHead(404).end();
    res.setHeader("Content-Type", "text/html; charset=utf-8").end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/bundle.js"></script>');
  }));
  return { url: `http://localhost:${address(server)}/`, close: () => { watcher.close(); server.close(); server.closeAllConnections(); } };
}

// ---- Someone at the window ---------------------------------------------------------------------------------------------------

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const within = async (look: () => unknown, what: string, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (await Promise.resolve().then(look).catch(() => false)) return;
  assert.fail(what);
};

type Node = { ignored?: boolean; role?: { value: string }; name?: { value: string }; value?: { value: unknown }; backendDOMNodeId?: number };

/** Finds Studio's controls by role and name, as a screen reader does, and has a mouse and a keyboard. */
function person(contents: Contents) {
  const send = async <T>(method: string, params?: object) => await contents.debugger.sendCommand(method, params) as unknown as T;
  const all = async () => (await send<{ nodes: Node[] }>("Accessibility.getFullAXTree")).nodes.filter(({ ignored }) => !ignored)
    .map(({ role, name, value, backendDOMNodeId: id }) => ({ role: String(role?.value), name: String(name?.value ?? ""), value: value?.value, id }));
  const until = async <T>(look: () => Promise<T | undefined>, what: string): Promise<T> => {
    for (const end = Date.now() + 12_000; Date.now() < end; await sleep(60)) {
      const found = await look().catch(() => undefined);
      if (found) return found;
    }
    throw new Error(`${what} is not on screen. There is: ${(await all()).filter(({ name, role }) => name && role !== "InlineTextBox").map(({ role, name }) => `${role} “${name}”`).join(", ")}`);
  };
  const find = (role: string, name: RegExp) => until(async () => {
    const node = (await all()).find((each) => each.role === role && name.test(each.name));
    if (!node?.id) return undefined;
    await send("DOM.enable");
    const [left, top, right, , , bottom] = (await send<{ quads: number[][] }>("DOM.getContentQuads", { backendNodeId: node.id })).quads[0]!;
    return { ...node, x: (left! + right!) / 2, y: (top! + bottom!) / 2 };
  }, `${role} ${name}`);
  const mouse = (type: string, x: number, y: number) => send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
  const clickAt = async (x: number, y: number) => { await mouse("mouseMoved", x, y); await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y); };
  const key = async (name: string, code: number, text?: string) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name, windowsVirtualKeyCode: code, ...(text ? { text } : {}) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code });
  };
  const page = <T>(code: string) => contents.executeJavaScript(code) as Promise<T>;
  return {
    find, clickAt, page,
    hears: (what: RegExp) => until(async () => (await all()).find(({ role, name }) => role === "StaticText" && what.test(name))?.name, `text ${what}`),
    click: async (role: string, name: RegExp) => { const { x, y } = await find(role, name); await clickAt(x, y); },
    has: async (role: string, name: RegExp) => (await all()).some((each) => each.role === role && name.test(each.name)),
    type: async (text: string) => { for (const each of text) await key(each, 0, each); },
    enter: () => key("Enter", 13, "\r"),
    press: (name: "End" | "Escape") => key(name, name === "End" ? 35 : 27),
    /** The middle of the app's button with these words, once the app has drawn it. */
    button: (words: string) => until(async () => await page<{ x: number; y: number } | null>(`{ const box = [...document.querySelectorAll("button")].find((each) => each.textContent === ${JSON.stringify(words)})?.getBoundingClientRect(); box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null }`) ?? undefined, `the app’s button ${words}`),
  };
}

// ---- The proof ---------------------------------------------------------------------------------------------------------------

async function inElectron({ app: electron, BaseWindow, WebContentsView, appWindow }: Electron) {
  electron.on("window-all-closed", () => undefined);
  // A name that leads here but is not one of this computer's own, on any system.
  electron.commandLine.appendSwitch("host-resolver-rules", "MAP other.test 127.0.0.1");
  electron.commandLine.appendSwitch("no-proxy-server");
  await electron.whenReady();
  const app = repo();
  const server = await devServer(app);
  const home = mkdtempSync(path.join(tmpdir(), "studio-mac-home-"));
  const project = `mac${process.pid}`;
  const studio = "http://localhost:3999";
  const env = (log: string[]) => ({ home, cwd: app.at, log: (text: string) => log.push(text), fetch, getEnv: () => undefined });
  /** The agent runs its command and reads what it prints. */
  const agent = async (wait = 30) => {
    const heard: string[] = [];
    await ideas(env(heard), { project, studio, wait });
    return heard.join("\n");
  };
  const made = () => Object.keys(APP).map((file) => readFileSync(path.join(app.at, file)).toString("base64"));
  const original = made();

  /** The Mac app opening a folder: its window, the engine, the key, then the app's address. */
  async function open(beforeLoad: (contents: Contents) => void = () => undefined) {
    const frame = new BaseWindow({ width: 1200, height: 900 });
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });
    frame.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 1200, height: 900 });
    const contents = view.webContents;
    const window = appWindow({ first: contents });
    const files = agentFiles(home, project);
    const helper: Helper = await serveWindow({ project, studio, key: files.key, farewell: files.farewell, root: app.at }, window);
    files.save();
    helper.appAt(server.url);
    beforeLoad(contents);
    await contents.loadURL(server.url);
    return { frame, view, contents, window, helper, me: person(contents) };
  }
  type Opened = Awaited<ReturnType<typeof open>>;

  const shut = async ({ frame, window, contents, helper }: Opened) => {
    window.end();
    await helper.closed;
    frame.destroy();
    if (!contents.isDestroyed()) contents.close();
  };

  /** Points at the button, types and asks. */
  const ask = async ({ me }: Opened, words: string) => {
    await me.click("button", /^Change something$/);
    await me.hears(/Click anything/);
    const { x, y } = await me.button("Order now");
    await me.clickAt(x, y);
    await me.find("dialog", /^Change Button$/);
    await me.type(words);
    await me.enter();
  };
  const folderIn = (brief: string) => {
    const found = /Look at it first: (\S+)\/now\.png/.exec(brief);
    assert.ok(found, brief);
    return found[1]!;
  };
  const make = (folder: string, id: string, changed: Record<string, string>, json: object = {}) => {
    for (const [file, text] of Object.entries(changed)) app.write(`${folder}/${id}/${file}`, text);
    app.write(`${folder}/${id}/idea.json`, JSON.stringify({ title: `Idea ${id}`, summary: `This is ${id}.`, ...json }));
  };
  const depth = { id: "depth", name: "Depth", unit: "px", min: 1, max: 11, step: 0.5, start: 2, more: "deeper", less: "shallower" };
  const sunk = `${APP["src/app.css"]}\r\n.button:active { translate: 0 var(--tune-depth, 2px) }\r\n`;
  const round = `${APP["src/app.css"]}\r\n.button { border-radius: 99px }\r\n`;
  const radius = (me: Opened["me"]) => me.page<string>(`getComputedStyle(document.querySelector("button")).borderRadius`);

  try {
    const first = await open();
    const { me, helper, contents } = first;
    assert.equal(await helper.ideas, null);
    await me.find("button", /^Change something$/);
    assert.deepEqual([helper.agent(), helper.listening()], ["nothing", false], "the button is there before any agent runs");
    await assert.rejects(helper.open(server.url), /open in Studio’s Mac app/);
    console.log("  button before any agent");

    // Asked with no agent around.
    await ask(first, "Make it sink");
    await within(() => helper.agent() === "asked", "asked, while the first pictures are taken");
    assert.equal(helper.listening(), false);
    await within(async () => existsSync(path.join(app.at, ".studio-os/ideas")) && await me.has("button", /^Put everything back$/), "the round is on screen");
    await sleep(1000);
    assert.equal(helper.agent(), "asked", "nobody has heard yet");
    const brief = await agent();
    assert.match(brief, /pointed at “Order now” on “\/” and asked:\n {2}Make it sink/);
    assert.match(brief, /It is Button, in src\/button\.jsx\./, "the file comes from the dev server’s own source map");
    assert.match(brief, /used at src\/app\.jsx:6, in App/);
    assert.equal(helper.agent(), "working", "it heard, and owes three ideas");
    const folder = folderIn(brief);
    assert.ok(readFileSync(path.join(app.at, folder, "now.png")).length > 500);
    assert.ok(readFileSync(path.join(app.at, folder, "page.png")).length > 1000);

    // Three ideas, one of which breaks the app.
    make(folder, "a", { "src/app.css": sunk }, { title: "Sinks in", state: "pressed", controls: [depth] });
    await me.hears(/1 of 3 ready/);
    assert.deepEqual(made(), original, "the app is the builder’s own again as soon as the idea was tried");
    make(folder, "b", { "src/app.css": round });
    make(folder, "c", { "src/button.jsx": "export const Button = <" });
    const wrong = await agent();
    assert.match(wrong, /\/c: Idea c breaks the app/);
    assert.equal(helper.agent(), "working");
    make(folder, "c", { "src/button.jsx": APP["src/button.jsx"]!.replace("className", "title=\"c\" className") });
    await me.find("radio", /^C · Idea c$/);
    await within(() => helper.agent() === "nothing", "nothing is owed");
    assert.ok(!readFileSync(path.join(app.at, folder, "a.png")).equals(readFileSync(path.join(app.at, folder, "now.png"))), "the pressed state shows in the picture");
    console.log("  asked, working, nothing, with a broken idea on the way");

    // Words to a waiting agent.
    const sinks = () => me.page<string>(`getComputedStyle(document.querySelector("button")).translate`);
    await me.click("radio", /^A · Sinks in$/);
    await within(() => app.read("src/app.css") === sunk, "the idea is in the app");
    await within(async () => await sinks() === "0px 2px", "it presses the button once by itself");
    await within(async () => await sinks() === "none", "and lets go of it");
    const waiting = agent();
    await within(() => helper.listening(), "an agent is waiting");
    assert.equal(helper.agent(), "nothing");
    await me.click("textbox", /Say what to change/);
    await me.type("a bit deeper");
    await me.enter();
    assert.match(await waiting, /said:\n {2}a bit deeper/);
    assert.deepEqual([helper.agent(), helper.listening()], ["working", false]);
    app.write(`${folder}/answer.json`, JSON.stringify({ to: 1, say: "Deeper, 9 px.", values: { depth: 9 } }));
    await me.hears(/^Deeper, 9 px\.$/);
    await within(() => helper.agent() === "nothing", "answered");

    // The developer tools open and close while an idea is in the app.
    contents.openDevTools({ mode: "detach" });
    await within(() => contents.isDevToolsOpened(), "developer tools open");
    await sleep(500);
    assert.ok(contents.debugger.isAttached(), "the developer tools leave the engine attached");
    await me.click("radio", /^B · Idea b$/);
    await within(async () => app.read("src/app.css") === round && await radius(me) === "99px", "ideas still change with the developer tools open");
    contents.closeDevTools();
    await within(() => !contents.isDevToolsOpened(), "developer tools closed");
    await sleep(500);
    assert.ok(contents.debugger.isAttached(), "and so does closing them");
    await me.click("radio", /^A · Sinks in/);
    await within(() => app.read("src/app.css")!.includes("tune-depth") || app.read("src/app.css")!.includes("9px"), "and after they closed");

    // The page loads again in the middle.
    contents.reload();
    await sleep(300);
    await within(async () => (await me.find("slider", /^Depth$/)).value === 9, "nothing is lost");
    console.log("  words, developer tools and a reload");

    // Shape by hand, keep, take back, keep again.
    const slider = await me.find("slider", /^Depth$/);
    await me.clickAt(slider.x, slider.y);
    await me.press("End");
    await within(async () => (await me.find("slider", /^Depth$/)).value === 11, "the keyboard shapes it");
    // A number typed with the keyboard counts once the keys rest.
    await sleep(700);
    await me.click("button", /^Keep A$/);
    await me.hears(/^Kept A · Sinks in/);
    assert.equal(app.read("src/app.css"), sunk.replace("var(--tune-depth, 2px)", "11px"));
    await me.click("button", /^Undo$/);
    await me.click("button", /^Keep A$/);
    const end = agent();
    await within(() => helper.listening(), "the agent waits");
    await me.click("button", /^Done$/);
    assert.match(await end, /kept A · Sinks in, with Depth 11px\. It is in the app now: src\/app\.css\./);
    assert.equal(helper.agent(), "nothing", "news alone asks nothing");
    app.git("commit", "-qam", "kept");
    const kept = made();
    console.log("  shaped and kept");

    // Put back, byte for byte.
    await ask(first, "Make it round");
    let next = folderIn(await agent());
    const roundNow = `${app.read("src/app.css")}\r\n.button { border-radius: 99px }\r\n`;
    make(next, "a", { "src/app.css": roundNow });
    await me.click("radio", /^A · Idea a$/);
    await within(() => app.read("src/app.css") === roundNow, "the idea is in the app");
    // Studio can't take a picture here, and says what to do.
    const self = `http://127.0.0.1:${helperPort(project)}`;
    const picture = await new Promise<string>((resolve, reject) => {
      httpRequest(`${self}/picture`, { method: "POST", headers: { Origin: self } }, (res) => {
        let text = `${res.statusCode} `;
        res.on("data", (part) => { text += part; }).on("end", () => resolve(text));
      }).on("error", reject).end(JSON.stringify({ project, width: 800, height: 600, scrollX: 0, scrollY: 0, stateKey: "11111111-1111-4111-8111-111111111111" }));
    });
    assert.equal(picture, "409 Studio’s Mac app can’t take this picture yet. Close your app there, then copy the command from Studio and run it.");
    await me.click("button", /^Put everything back$/);
    await me.hears(/^Everything is back as it was/);
    assert.deepEqual(made(), kept);
    assert.equal(helper.agent(), "nothing");
    console.log("  put back");

    // The app's view can be out of sight, as when the builder looks at Studio's canvas. One that is only hidden still draws.
    for (const [words, hide, unhide, pictured] of [
      ["Make it sink", () => first.view.setVisible(false), () => first.view.setVisible(true), true],
      ["Make it sink more", () => first.frame.contentView.removeChildView(first.view), () => first.frame.contentView.addChildView(first.view), false],
    ] as const) {
      await ask(first, words);
      await within(() => helper.agent() === "asked", "asked");
      await sleep(1000);
      let text = await agent();
      if (/kept none/.test(text)) text = await agent();
      const at = folderIn(text);
      hide();
      make(at, "a", { "src/app.css": sunk }, { title: "Sinks in", state: "pressed", controls: [depth] });
      await within(() => app.read("src/app.css") === sunk, "the idea is tried");
      await within(() => JSON.stringify(made()) === JSON.stringify(kept), "and doesn’t stay in the app, drawn or not", 25_000);
      assert.equal(existsSync(path.join(app.at, at, "a.png")), pictured);
      unhide();
      await me.click("button", /^Put everything back$/);
      await me.hears(/^Everything is back as it was/);
    }
    console.log("  out of sight");

    // Somewhere else is not the app. Back again, Studio is there.
    const elsewhere = await listen(createServer((_, res) => res.setHeader("Content-Type", "text/html").end("<!doctype html><button>Sign in</button>")));
    await contents.loadURL(`http://other.test:${address(elsewhere)}/`);
    await sleep(500);
    assert.equal(await me.page(`document.querySelectorAll("[data-studio-os]").length`), 0, "Studio adds nothing to other websites");
    await contents.loadURL(server.url);
    await me.find("button", /^Change something$/);
    elsewhere.close();
    elsewhere.closeAllConnections();
    const [page] = first.window.pages() as [AppPage];
    /** What the engine waits for while the app takes in a change. */
    const requests = async (when: string) => {
      const seen: string[] = [];
      const loaded = (request: { resourceType(): string }) => seen.push(request.resourceType());
      page.on("requestfinished", loaded);
      contents.reload();
      await within(() => ["document", "script", "stylesheet"].every((type) => seen.includes(type)), `requests are named as Playwright names them ${when}. Saw ${seen}`)
        .catch((error) => { console.log(seen); throw error; });
      page.off("requestfinished", loaded);
      await me.find("button", /^Change something$/);
    };
    await requests("after another website");

    // The page's process dies. Commands fail instead of hanging, and loading it again brings Studio back.
    contents.forcefullyCrashRenderer();
    await sleep(500);
    await assert.rejects(page.evaluate(() => 1), /stopped working/);
    contents.reload();
    await me.find("button", /^Change something$/);
    assert.equal(await page.evaluate(() => 1), 1);
    await requests("after a crash");
    console.log("  another website, and a crash");

    // A command that is running when the page goes elsewhere is answered with an error.
    const cdp = await first.window.newCDPSession(page);
    const hanging = cdp.send("Runtime.evaluate", { expression: "new Promise(() => {})", awaitPromise: true });
    const refused = assert.rejects(hanging);
    await sleep(100);
    await contents.loadURL(`${server.url}?again`);
    await refused;
    await me.find("button", /^Change something$/);

    // A window the app opens by itself.
    contents.setWindowOpenHandler(() => ({ action: "allow" }));
    const opened = new Promise<{ webContents: Contents; close(): void }>((resolve) => contents.on("did-create-window", resolve));
    await contents.executeJavaScript(`void window.open(${JSON.stringify(server.url)}, "_blank", "width=800,height=600")`);
    const popup = await opened;
    first.window.add(popup.webContents);
    assert.equal(first.window.pages().length, 2);
    await person(popup.webContents).find("button", /^Change something$/);
    popup.close();
    await within(() => first.window.pages().length === 1, "a closed window is gone");

    // Errors of the page, and reading files from its server.
    const thrown: string[] = [];
    const note = (error: Error) => thrown.push(error.message);
    page.on("pageerror", note);
    await contents.executeJavaScript(`setTimeout(() => { throw new TypeError("no such part"); }); Promise.reject(new Error("never came")); 0`);
    await within(() => thrown.length === 2, "both errors are heard");
    assert.deepEqual(thrown.sort(), ["never came", "no such part"]);
    page.off("pageerror", note);

    const files: RequestListener = (req, res) => {
      if (req.url === "/moved") return res.writeHead(302, { Location: "/file" }).end();
      res.writeHead(req.url === "/missing" ? 404 : 200).end(`cookie=${req.headers.cookie ?? ""}`);
    };
    const keys = path.join(home, "tls");
    mkdirSync(keys);
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-keyout", `${keys}/key.pem`, "-out", `${keys}/cert.pem`], { stdio: "ignore" });
    const tls = { key: readFileSync(`${keys}/key.pem`), cert: readFileSync(`${keys}/cert.pem`) };
    const plain = await listen(createServer(files));
    const own = await listen(createTlsServer(tls, files));
    const other = await listen(createTlsServer(tls, files));
    const get = (url: string) => page.request.get(url, { ignoreHTTPSErrors: true, timeout: 5000, maxRedirects: 0 });
    for (const base of [`http://localhost:${address(plain)}`, `https://localhost:${address(own)}`]) {
      await contents.session.cookies.set({ url: base, name: "auth", value: "yes", httpOnly: true, sameSite: "strict", secure: base.startsWith("https") });
      const file = await get(`${base}/file`);
      assert.deepEqual([file.ok(), await file.text()], [true, "cookie=auth=yes"], `${base} is read with the page’s own cookies`);
      assert.equal((await get(`${base}/missing`)).ok(), false);
      assert.equal(await get(`${base}/moved`).then((moved) => moved.ok(), () => false), false, "no redirect is followed");
    }
    assert.equal((await get(`http://other.test:${address(plain)}/file`)).ok(), true, "the other name leads here");
    await assert.rejects(get(`https://other.test:${address(other)}/file`), /CERT/, "a bad certificate is only taken from this computer’s own addresses");
    for (const each of [plain, own, other]) { each.close(); each.closeAllConnections(); }
    console.log("  its own window, errors, requests and files");

    // The window goes while an idea is in the app. First the agent hears of the ideas put back before, which asks nothing of it.
    await ask(first, "Make it round");
    await within(() => existsSync(path.join(app.at, ".studio-os/ideas")) && helper.agent() === "asked", "asked again");
    await sleep(1000);
    assert.match(await agent(), /^The builder kept none of the ideas/);
    assert.equal(helper.agent(), "asked", "news alone is not the request");
    next = folderIn(await agent());
    make(next, "a", { "src/app.css": roundNow });
    await me.click("radio", /^A · Idea a$/);
    await within(() => app.read("src/app.css") === roundNow, "the idea is in the app");
    await shut(first);
    assert.deepEqual(made(), kept, "closing the window puts everything back");
    assert.equal(contents.isDestroyed() || (!contents.debugger.isAttached() && contents.debugger.listenerCount("message") === 0), true, "nothing stays attached");
    assert.match(await agent(1), /closed the window and kept none of the ideas/);
    assert.match(await agent(1), /window is closed\. Stop here/);
    assert.equal(statSync(path.join(home, ".studio-os/browser", `${project}.key`)).mode & 0o777, 0o600);
    console.log("  closed in the middle");

    // The same when only the view's contents are closed, and when the program is told to stop.
    for (const how of ["close", "stop"] as const) {
      const again = await open();
      await ask(again, "Make it round");
      next = folderIn(await agent());
      make(next, "a", { "src/app.css": roundNow });
      await again.me.click("radio", /^A · Idea a$/);
      await within(() => app.read("src/app.css") === roundNow, "the idea is in the app");
      if (how === "close") {
        again.contents.close();
        await again.helper.closed;
        again.frame.destroy();
        assert.deepEqual(made(), kept, "a closed view puts everything back");
      } else {
        again.helper.stop();
        assert.deepEqual(made(), kept, "stop puts everything back at once");
        await shut(again);
      }
      await agent(1);
    }
    console.log("  closed view, and stop");

    // An agent whose commands are kept off the network hears why.
    for (const code of ["EPERM", "EACCES"]) {
      const heard: string[] = [];
      const refused = async () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) }); };
      assert.equal(await ideas({ ...env(heard), fetch: refused }, { project, studio, wait: 1 }), false);
      assert.equal(heard.join(), "This command isn’t allowed to reach Studio’s window on this computer. Ask the builder to let it use the network, then run it again.");
    }

    // A folder that can't hold ideas is said in words.
    rmSync(path.join(app.at, ".studio-os"), { recursive: true, force: true });
    app.write(".studio-os", "in the way");
    const broken = await open();
    assert.equal(await broken.helper.ideas, "Studio couldn’t set up ideas in your app’s folder. Check that you can save files there.");
    await shut(broken);

    console.log("Mac engine proof passed. Ideas work in Studio’s own window, and nothing of the builder’s was lost.");
  } finally {
    server.close();
    app.remove();
    rmSync(home, { recursive: true, force: true });
  }
}

/** Runs in the bundle, inside Electron. */
export function start(electron: Electron) {
  inElectron(electron).then(() => electron.app.exit(0), (error) => { console.error(error); electron.app.exit(1); });
}

function outside() {
  const installed = path.join(root, "packages/mac/node_modules/electron");
  if (!existsSync(installed)) {
    console.log("Mac engine proof skipped (Electron isn’t installed in packages/mac).");
    return;
  }
  const binary = createRequire(path.join(installed, "package.json"))(installed) as string;
  const out = mkdtempSync(path.join(tmpdir(), "studio-mac-bundle-"));
  try {
    const { buildSync } = requireHere("esbuild") as typeof import("esbuild");
    buildSync({
      stdin: {
        contents: `import { app, BaseWindow, WebContentsView } from "electron";
          import { appWindow } from "./packages/mac/src/page";
          import { start } from "./scripts/mac-engine-proof";
          start({ app, BaseWindow, WebContentsView, appWindow });`,
        resolveDir: root, loader: "ts",
      },
      bundle: true, platform: "node", format: "cjs", outfile: path.join(out, "main.cjs"), external: ["electron", "playwright-core", "esbuild"], logLevel: "warning",
    });
    const linux = process.platform === "linux";
    const electron = [binary, ...(linux ? ["--no-sandbox"] : []), path.join(out, "main.cjs")];
    const [command, ...args] = linux ? ["xvfb-run", "-a", ...electron] : electron;
    const { status } = spawnSync(command!, args, { cwd: root, stdio: "inherit", timeout: 240_000 });
    process.exitCode = status ?? 1;
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

if (!process.versions.electron) outside();
