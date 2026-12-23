/**
 * Proof for the Mac app's window: where things go, what one open folder does, and what each view may do.
 *
 * The other parts of the app are stand-ins here, so this checks only the window's own code. The last part runs the
 * real main.ts in Electron and is skipped when Electron isn't installed.
 *
 * Run: xvfb-run -a npx tsx scripts/mac-window-proof.ts
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { _electron } from "playwright";
import {
  appMayVisit, appOpens, appPermission, canvasMayVisit, canvasOpens, canvasPopupMayVisit, fromInterface,
  onThisComputer, opensOutside, question, readAsk, studioOrigins,
} from "../packages/mac/src/guard";
import { layout, onScreen, panelHeight } from "../packages/mac/src/layout";
import { localAddresses } from "../packages/mac/src/dev-server";
import { ENDING, Session, type Ports, type Running, type Screen } from "../packages/mac/src/session";
import { BAR, NOTICE, PANEL, type AgentId, type AgentStep, type Asks } from "../packages/mac/src/shared";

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
  const facts = { owed: "nothing" as "nothing" | "asked" | "working", listening: false, found: ["claude"] as AgentId[], answers: true, ideas: null as string | null, loadFails: false, left: null as { agent: string; builder: string } | null, stopFails: false };
  const terminals: Array<FakeTerminal & { command: string[]; cwd: string }> = [];
  const screens: Array<Screen & { crash(): void; fail(): void }> = [];
  let address: Promise<string | null> = Promise.resolve("http://localhost:3000/");
  let gate: Promise<unknown> = Promise.resolve();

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

  const kept: Ports["store"]["kept"] = { recent: [], agent: null, trusted: [], panel: PANEL.start, addresses: {} };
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
    readFolder: (folder) => ({
      path: folder, name: path.basename(folder), root: folder.endsWith("plain") ? null : path.dirname(folder), project: `mac${path.basename(folder)}`,
      run: folder.endsWith("static") ? null : { command: "npm run dev", shell: ["npm", "run", "dev"] },
    }),
    startApp: (folder) => ({ terminal: terminal(`app:${folder.name}`), address }),
    answers: async () => facts.answers,
    createTerminal: ({ command, cwd }) => terminal("agent", command, cwd),
    findAgents: async () => { log.push("find"); return facts.found; },
    agentCommand: (agent, { command, project }) => [agent, command, project],
    // A simple version of the real rules, enough to drive the session.
    agentStep: ({ agent, running, started, owed, quietFor }): AgentStep => {
      if (!agent || !started) return { step: "none" };
      if (!running) return { step: "stopped", agent, unfinished: owed !== "nothing" };
      if (owed === "nothing") return { step: "ready", agent };
      return quietFor > 1000 ? { step: "needs-you", agent } : { step: "working", agent };
    },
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
        show: async (url: string) => { if (facts.loadFails) throw new Error("ERR_CONNECTION_REFUSED"); log.push(`open ${url}`); },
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
    assert.deepEqual(fake.kept.trusted, ["/code/shop"]);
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
    fake.kept.trusted.push("/code/second");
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
    fake.ports.readFolder = (folder) => ({ ...read(folder), run: { command: "npm install, then npm run dev", shell: ["/bin/sh", "-c", "npm install && npm run dev"] } });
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

// ---- The real window ------------------------------------------------------------------------------------------------------------

/** The other parts, small enough to read what the window asked of them. */
const STAND_INS: Record<string, string> = {
  "./store": `globalThis.stand = { log: [], terminals: [] };
    export class Store {
    kept = { recent: [], agent: null, trusted: [], panel: 240, zoom: 1.5, addresses: {} };
    change(part) { Object.assign(this.kept, part); }
  }`,
  "./folder": `export const readFolder = (path) => ({ path, name: "shop", root: path, project: "macproof", run: { command: "npm run dev", shell: [] } });`,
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

async function electronChecks() {
  const pathFile = path.join(mac, "node_modules", "electron", "path.txt");
  const binary = existsSync(pathFile) ? path.join(mac, "node_modules", "electron", "dist", readFileSync(pathFile, "utf8").trim()) : "";
  if (!binary || !existsSync(binary)) return console.log("  --  the real window: skipped (Electron isn't installed)");
  if (process.platform === "linux" && !process.env.DISPLAY) return console.log("  --  the real window: skipped (no display, run under xvfb-run)");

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

  const electron = await _electron.launch({
    executablePath: binary,
    // There is no camera here, so Chromium makes one up.
    args: ["--no-sandbox", "--use-fake-device-for-media-stream", `--user-data-dir=${path.join(folder, "data")}`, out],
    env: { ...process.env as Record<string, string>, HOME: folder, PROOF_APP: appUrl, STUDIO_OS_ORIGIN: studioUrl },
  });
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
  await electronChecks();
  console.log("Passed.");
}

main().catch((error) => { console.error(error); process.exit(1); });
