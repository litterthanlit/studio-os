/** One open folder: starts the app, serves the engine, starts the agent, and ends all three. Also opens the lid. */
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { appAddress } from "../../connect/src/args";
import type { AppWindow } from "../../connect/src/ideas";
import type { agentFiles, Helper, recoverFolder, serveWindow } from "../../connect/src/look";
import { Problem } from "../../connect/src/problem";
import type { agentCommand, AGENTS, agentStep, findAgents } from "./agents";
import type { installCommand } from "./command";
import type { answers, localAddresses, startApp } from "./dev-server";
import type { findApps } from "./apps";
import { FirstRun } from "./first-run";
import { whyNot, type Folder, type Plan, type readFolder } from "./folder";
import type { AgentId, AgentStep, AppStep, Asks, PanelTab, Shown } from "./shared";
import type { Store } from "./store";
import type { Terminal } from "./terminal";

export type Running = Pick<Terminal, "text" | "running" | "quietFor" | "onText" | "onEnd" | "write" | "resize" | "stop">;

/** The view that holds the person's app. */
export type Screen = {
  engine: AppWindow & { end(): void };
  ready(): Promise<void>;
  /** Loads the app's own address, which also decides what its pages may do. Rejects when nothing loads. */
  show(address: string): Promise<void>;
  reload(): void;
  closeWindows(): void;
  listen(events: { unloaded(): void; crashed(): void }): void;
  destroy(): void;
};

export type Ports = {
  home: string;
  studio: string;
  /** The command's source, which is written to the home folder for the agent to run. */
  cli: string;
  store: Pick<Store, "kept" | "change">;
  agents: typeof AGENTS;
  readFolder: typeof readFolder;
  findApps: typeof findApps;
  exists(folder: string): boolean;
  startApp(folder: Folder): { terminal: Running; address: ReturnType<typeof startApp>["address"] };
  answers: typeof answers;
  createTerminal(options: ConstructorParameters<typeof Terminal>[0]): Running;
  findAgents: typeof findAgents;
  agentCommand: typeof agentCommand;
  agentStep: typeof agentStep;
  installCommand: typeof installCommand;
  agentFiles: typeof agentFiles;
  serveWindow: typeof serveWindow;
  recoverFolder: typeof recoverFolder;
  localAddresses: typeof localAddresses;
  openScreen(project: string): Screen;
  output(tab: PanelTab, text: string | null): void;
  changed(): void;
};

/** How long each part of ending may take. A terminal ends by force after a second, which has to fit here. */
export const ENDING = { starting: 1500, files: 2000, terminals: 2000 };
const LOOK_EVERY = 500;
const NEEDS_GIT = "Ideas need Git, so nothing of yours can get lost. Run git init in this folder, then open it again.";
/** Printed between installing and starting, which is the only sign that works for every package manager. */
const INSTALLED = "Installed. Starting your app.";
const NOT_LOADED = "Check that your app is running, then try again.";

async function within<T>(ms: number, work: Promise<T> | undefined): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); });
  return Promise.race([work?.catch(() => undefined), late]).finally(() => clearTimeout(timer));
}

const covers = (agreed: Plan, plan: Plan) => agreed.run === plan.run && (!plan.install || agreed.install === plan.install);

const lastLines = (output: string) =>
  // Stack frames would push the error itself out of the last lines.
  stripVTControlCharacters(output).split(/[\r\n]+/).map((line) => line.trimEnd()).filter((line) => line && !/^\s+at /.test(line)).slice(-8).join("\n").slice(-1000);

/** Nothing goes on until the person does something in the panel. */
const waits = (agent: AgentStep) => agent.step === "needs-you" || agent.step === "choose" || (agent.step === "stopped" && agent.unfinished);

class Opened {
  closed = false;
  url?: string;
  /** What its output called Local when it was to show. A new one since means that the app has moved. */
  known: string[] = [];
  /** Counts attempts to show the app, so a late one can't undo what happened since. */
  attempt = 0;
  screen?: Screen;
  helper?: Helper;
  serving?: Promise<Helper>;
  terminals: Partial<Record<PanelTab, Running>> = {};
  /** Every terminal there was. One that ended may have left something running. */
  all: Running[] = [];
  /** Who runs in the agent's terminal. */
  agent: AgentId | null = null;
  choosing = false;
  owed: "nothing" | "asked" | "working" = "nothing";
  /** The agent has asked the person something, and they haven't answered. */
  waiting = false;
  /** When they last typed something to it. */
  typed = -Infinity;
  timer?: ReturnType<typeof setInterval>;

  /** `agreed` is the plan the person said yes to here. It holds for trying again, too. */
  constructor(public folder: Folder, public agreed?: Plan) {}

  /** The app's files go back first. Only then does anything that could be writing them end. */
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    let { helper } = this;
    if (helper) {
      try { helper.stop(); } catch { /* What didn't go back does when the folder opens again. What Studio started still has to end. */ }
      this.screen?.engine.end();
    } else {
      helper = await within(ENDING.starting, this.serving);
      // One that starts late releases itself.
    }
    await within(ENDING.files, helper?.closed);
    await within(ENDING.terminals, Promise.all(this.all.map((terminal) => terminal.stop())));
    this.screen?.destroy();
  }
}

export class Session implements Omit<Asks, "chooseFolder" | "getAgent" | "toPage"> {
  private place: Shown["place"] = "app";
  private app: AppStep | { step: "none" } = { step: "none" };
  private agent: AgentStep = { step: "none" };
  private notice: string | null = null;
  private open = false;
  private tab: PanelTab = "agent";
  /** Studio opened the panel, so Studio may close it again. */
  private opened = false;
  private current?: Opened;
  private turn = 0;
  private ending: Promise<unknown> = Promise.resolve();
  private found?: AgentId[];
  private finding?: Promise<AgentId[]>;
  private sizes: Partial<Record<PanelTab, [number, number]>> = {};
  private readonly first: FirstRun;

  constructor(private readonly ports: Ports) {
    this.first = new FirstRun(ports, {
      agents: () => this.found,
      findAgents: () => this.find(),
      open: (folder) => void this.openFolder(folder.path, folder.run?.plan),
      close: () => this.drop(),
      meet: (agent) => this.meet(agent),
      goWithout: () => this.goWithout(),
      arrived: () => this.app.step === "open",
    });
  }

  /** What Studio does when it starts: the first run, or back to where the person was. */
  wake() {
    const { store } = this.ports;
    const { welcomed, last } = store.kept;
    if (!welcomed) return this.first.show();
    if (!last) return;
    if (!this.ports.exists(last)) return store.change({ last: undefined });
    // One that would run something the person never agreed to asks first, as it always does.
    void this.openFolder(last);
  }

  shown(): Omit<Shown, "inset" | "zoom"> {
    const app: AppStep = this.app.step === "none" ? { step: "none", recent: this.ports.store.kept.recent } : this.app;
    const panel = { open: this.open, tab: this.tab, height: this.ports.store.kept.panel };
    return { setup: this.first.shown(), place: this.place, app, agent: this.agent, panel, notice: this.notice };
  }

  /** What the terminals hold, for an interface that has just loaded. */
  held(): Array<{ tab: PanelTab; text: string }> {
    return (["agent", "app"] as const).map((tab) => ({ tab, text: this.current?.terminals[tab]?.text ?? "" }));
  }

  private live(opened: Opened) {
    return this.current === opened && !opened.closed;
  }

  private step(app: Session["app"]) {
    this.app = app;
    const { store } = this.ports;
    if (app.step === "open" && store.kept.last !== app.folder) store.change({ last: app.folder });
    this.ports.changed();
    this.first.advance();
  }

  private say(notice: string) {
    this.notice = notice;
    this.ports.changed();
  }

  private names({ name, path: folder }: Folder) {
    return { name, folder };
  }

  private problem(named: { name: string; folder: string }, title: string, detail: string) {
    this.step({ step: "problem", ...named, ran: this.current?.folder.run?.command ?? null, title, detail });
  }

  // ---- The folder -----------------------------------------------------------------------------------------------------------

  /** A folder from the dialog or the menu. */
  choose(folderPath: string) {
    if (this.first.active) return this.first.choose(folderPath);
    this.first.meeting = false;
    void this.openFolder(folderPath);
  }

  /** `agreed` is what the person has just said yes to, if they were asked already. */
  async openFolder(folderPath: string, agreed?: Plan) {
    const turn = ++this.turn;
    this.place = "app";
    await this.end();
    if (turn !== this.turn) return;
    let folder: Folder;
    try {
      folder = this.ports.readFolder(folderPath);
    } catch (error) {
      if (!this.ports.exists(folderPath) && this.ports.store.kept.last === folderPath) this.ports.store.change({ last: undefined });
      return this.problem({ name: path.basename(folderPath), folder: folderPath }, "Studio couldn’t open this folder", whyNot(error));
    }
    const { store } = this.ports;
    // Opening another app closes the one that was open.
    if (store.kept.last !== folder.path) store.change({ last: undefined });
    const others = store.kept.recent.filter((each) => each.folder !== folder.path);
    store.change({ recent: [{ folder: folder.path, name: folder.name }, ...others].slice(0, 10) });
    const back = await this.recover(folder);
    if (turn !== this.turn) return;
    if (back) this.say(back);
    await this.start(this.current = new Opened(folder, agreed));
  }

  /** The app may not even start with half an idea in it, so this comes before anything else. Returns what to tell the person. */
  private async recover({ root, project }: Folder): Promise<string> {
    try {
      const back = root && await this.ports.recoverFolder(root);
      if (!back) return "";
      this.ports.agentFiles(this.ports.home, project).farewell(back.agent);
      return back.builder;
    } catch (error) {
      return error instanceof Problem ? error.message : "";
    }
  }

  run() {
    const opened = this.current;
    if (!opened || this.app.step !== "ask") return;
    opened.agreed = opened.folder.run?.plan;
    void this.start(opened);
  }

  /**
   * Whether what the folder would run now is what the person agreed to. An install is agreed to each time, because it
   * brings in code that wasn't there before.
   */
  private mayRun({ folder, agreed }: Opened): boolean {
    const { store } = this.ports;
    const { plan } = folder.run!;
    const kept = store.kept.trusted[folder.path];
    if (!(agreed && covers(agreed, plan)) && !(kept && !plan.unsure && covers({ run: kept }, plan))) return false;
    if (kept !== plan.run && !plan.unsure) store.change({ trusted: { ...store.kept.trusted, [folder.path]: plan.run } });
    return true;
  }

  /** The only way to a launch. It reads the folder again, whatever was on the screen a moment ago. */
  private async start(opened: Opened) {
    try {
      opened.folder = { ...opened.folder, run: this.ports.readFolder(opened.folder.path).run };
    } catch (error) {
      return this.problem(this.names(opened.folder), "Studio couldn’t open this folder", whyNot(error));
    }
    const { folder } = opened;
    if (!folder.run) return this.findAddress(opened);
    if (!this.mayRun(opened)) {
      if (this.first.active) return this.first.changed();
      const { command, scripts, plan } = folder.run;
      const kept = opened.agreed?.run ?? this.ports.store.kept.trusted[folder.path];
      return this.step({ step: "ask", ...this.names(folder), command, scripts, ...(kept && kept !== plan.run && { changed: true }), ...(plan.unsure && { unsure: true }) });
    }
    const attempt = ++opened.attempt;
    const { command, shell } = folder.run;
    const installs = command.includes(" install, then ");
    const starting = { step: "starting" as const, ...this.names(folder), command };
    this.step({ ...starting, ...(installs && { installing: true }) });
    const latest = () => this.live(opened) && opened.attempt === attempt;
    let started: ReturnType<Ports["startApp"]>;
    try {
      const marked = installs ? { ...folder, run: { ...folder.run, shell: shell.map((part) => part.replace(" && ", ` && echo '${INSTALLED}' && `)) } } : folder;
      started = this.ports.startApp(marked);
    } catch (error) {
      return this.problem(this.names(folder), "Your app didn’t start", error instanceof Problem ? error.message : "Try again.");
    }
    const { terminal, address } = started;
    this.attach(opened, "app", terminal);
    if (installs) terminal.onText(() => {
      if (latest() && this.app.step === "starting" && this.app.installing && terminal.text.includes(INSTALLED)) this.step(starting);
    });
    let looking = true;
    terminal.onEnd(() => { if (!looking && this.live(opened) && opened.terminals.app === terminal) this.died(opened); });
    // One that ends right away can still have named the app: some refuse to run twice and say where the first one is.
    const url = await address.catch(() => null);
    looking = false;
    if (!latest()) return;
    if (url) return this.show(opened, url);
    if (!terminal.running) return this.died(opened);
    await this.findAddress(opened);
  }

  private died(opened: Opened) {
    opened.attempt++;
    this.problem(this.names(opened.folder), "Your app stopped", lastLines(opened.terminals.app?.text ?? ""));
  }

  private async findAddress(opened: Opened) {
    const attempt = ++opened.attempt;
    const kept = this.ports.store.kept.addresses[opened.folder.path];
    const answered = kept ? await this.ports.answers(kept) : false;
    if (!this.live(opened) || opened.attempt !== attempt) return;
    if (kept && answered) return this.show(opened, kept);
    this.step({ step: "address", ...this.names(opened.folder), ran: opened.folder.run?.command ?? null });
  }

  async useAddress(typed: string) {
    const opened = this.current;
    if (!opened || this.app.step !== "address") return;
    const attempt = ++opened.attempt;
    const wrong = (why: string) => this.step({ step: "address", ...this.names(opened.folder), ran: opened.folder.run?.command ?? null, wrong: why });
    let url: string;
    try {
      url = appAddress(typed.trim());
    } catch {
      return wrong("That doesn’t look like an address. Try something like localhost:3000.");
    }
    const answered = await this.ports.answers(url);
    if (!this.live(opened) || opened.attempt !== attempt) return;
    if (!answered) return wrong("Nothing answered there. Is your app running?");
    const { store } = this.ports;
    store.change({ addresses: { ...store.kept.addresses, [opened.folder.path]: url } });
    await this.show(opened, url);
  }

  /** The engine is served once per folder. After that only the page loads again. */
  private serve(opened: Opened): Promise<Helper> {
    opened.serving ??= (async () => {
      const { folder } = opened;
      const screen = opened.screen = this.ports.openScreen(folder.project);
      screen.listen({ unloaded: () => this.unloaded(opened), crashed: () => this.crashed(opened) });
      await screen.ready();
      const files = this.ports.agentFiles(this.ports.home, folder.project);
      const helper = await this.ports.serveWindow(
        { project: folder.project, studio: this.ports.studio, key: files.key, farewell: files.farewell, stuck: () => this.stuck(), ...(folder.root && { root: folder.root }) },
        screen.engine,
      );
      if (opened.closed) {
        helper.stop();
        screen.engine.end();
        return helper;
      }
      files.save();
      opened.helper = helper;
      if (this.first.meeting && folder.root) void this.engage(opened);
      // Without a repo there is nothing to try ideas in safely.
      void helper.ideas.then((why) => {
        const said = folder.root ? why : NEEDS_GIT;
        if (said && this.live(opened)) this.say(said);
      });
      opened.timer = setInterval(() => this.look(opened), LOOK_EVERY);
      return helper;
    })().catch((error) => {
      opened.serving = undefined;
      opened.screen?.destroy();
      opened.screen = undefined;
      throw error;
    });
    return opened.serving;
  }

  private async show(opened: Opened, url: string) {
    const attempt = ++opened.attempt;
    const latest = () => this.live(opened) && opened.attempt === attempt;
    const { folder } = opened;
    opened.url = url;
    opened.known = this.addresses(opened);
    if (this.app.step !== "starting") this.step({ step: "starting", ...this.names(folder), command: folder.run?.command ?? "" });
    let helper: Helper;
    try {
      helper = await this.serve(opened);
    } catch (error) {
      if (latest()) this.problem(this.names(folder), "Studio couldn’t open your app", error instanceof Problem ? error.message : "Quit Studio OS, open it again and try once more.");
      return;
    }
    if (!latest()) return;
    const screen = opened.screen!;
    screen.closeWindows();
    helper.appAt(url);
    try {
      await screen.show(url);
    } catch {
      if (latest()) this.problem(this.names(folder), "That page didn’t load", NOT_LOADED);
      return;
    }
    if (latest()) this.step({ step: "open", ...this.names(folder), url });
  }

  private addresses({ terminals: { app } }: Opened) {
    return app?.running ? this.ports.localAddresses(app.text) : [];
  }

  private unloaded(opened: Opened) {
    if (this.live(opened) && this.app.step === "open") this.problem(this.names(opened.folder), "That page didn’t load", NOT_LOADED);
  }

  private crashed(opened: Opened) {
    if (!this.live(opened)) return;
    const { folder } = opened;
    void this.end();
    this.problem(this.names(folder), "Your app’s page stopped", "Try again to open it.");
  }

  tryAgain() {
    const opened = this.current;
    if (this.app.step !== "problem") return;
    if (!opened) return void this.openFolder(this.app.folder);
    const { terminals, url, screen, helper, folder } = opened;
    if (folder.run && !terminals.app?.running) return void this.start(opened);
    const moved = this.addresses(opened).filter((address) => !opened.known.includes(address)).at(-1);
    if (moved) return void this.show(opened, moved);
    // A page that failed after it was open is still the page to load.
    if (helper && screen && url && this.app.title === "That page didn’t load") {
      this.step({ step: "open", ...this.names(folder), url });
      return screen.reload();
    }
    void (url ? this.show(opened, url) : this.findAddress(opened));
  }

  reload() {
    if (this.app.step === "open") this.current?.screen?.reload();
  }

  /** Ends what is open, and whatever is still on its way to opening. */
  private drop(): Promise<unknown> {
    this.turn++;
    this.place = "app";
    this.app = { step: "none" };
    return this.end();
  }

  async closeApp() {
    if (this.first.active) return this.first.close();
    this.first.meeting = false;
    this.ports.store.change({ last: undefined });
    await this.drop();
    this.ports.changed();
  }

  /** For quitting. Unlike closing, the app opens again next time. */
  async quit() {
    this.first.stop();
    await this.drop();
  }

  openRecent(folder: string) {
    if (this.ports.store.kept.recent.some((each) => each.folder === folder)) this.choose(folder);
  }

  forgetRecent(folder: string) {
    const { store } = this.ports;
    store.change({ recent: store.kept.recent.filter((each) => each.folder !== folder) });
    this.ports.changed();
  }

  /** Puts files back before anything else happens, for a program that is being closed. */
  stopNow() {
    this.current?.helper?.stop();
  }

  end(): Promise<unknown> {
    const opened = this.current;
    this.current = undefined;
    if (!opened) return this.ending;
    this.app = { step: "none" };
    this.agent = { step: "none" };
    this.notice = null;
    this.open = this.opened = false;
    this.tab = "agent";
    this.ports.output("agent", null);
    this.ports.output("app", null);
    this.ports.changed();
    this.ending = Promise.all([this.ending, opened.close().catch(() => undefined)]);
    return this.ending;
  }

  // ---- The window -----------------------------------------------------------------------------------------------------------

  goTo(place: Shown["place"]) {
    if (this.first.active) return;
    this.place = place;
    this.ports.changed();
  }

  panel(change: Partial<Shown["panel"]>) {
    // Of the setup, only its last step has the drawer.
    if (this.first.active && this.first.at !== "ready") return;
    if (change.height !== undefined) this.ports.store.change({ panel: change.height });
    this.open = change.open ?? this.open;
    this.tab = change.tab ?? this.tab;
    this.opened = false;
    this.ports.changed();
  }

  closeNotice() {
    this.notice = null;
    this.ports.changed();
  }

  type(tab: PanelTab, text: string) {
    const opened = this.current;
    const terminal = opened?.terminals[tab];
    if (!opened || !terminal?.running) return;
    terminal.write(text);
    // The terminal's own replies to a program start with an escape, and so do the arrows that only move through a list.
    if (tab !== "agent" || text.startsWith("\x1b")) return;
    opened.waiting = false;
    opened.typed = performance.now();
  }

  size(tab: PanelTab, columns: number, rows: number) {
    this.sizes[tab] = [columns, rows];
    const terminal = this.current?.terminals[tab];
    if (terminal?.running) terminal.resize(columns, rows);
  }

  private attach(opened: Opened, tab: PanelTab, terminal: Running) {
    opened.terminals[tab] = terminal;
    opened.all.push(terminal);
    const size = this.sizes[tab];
    if (size) terminal.resize(...size);
    this.ports.output(tab, null);
    if (terminal.text) this.ports.output(tab, terminal.text);
    terminal.onText((text) => { if (this.live(opened) && opened.terminals[tab] === terminal) this.ports.output(tab, text); });
  }

  // ---- The agent ------------------------------------------------------------------------------------------------------------

  /** What the page says instead of promising ideas that aren't coming. */
  private stuck(): string | null {
    if (this.agent.step === "choose") return "Choose who makes your ideas first.";
    if (this.agent.step === "needs-you") return `${this.ports.agents[this.agent.agent].name} is waiting for you.`;
    if (this.agent.step === "stopped" && this.agent.unfinished) return `${this.ports.agents[this.agent.agent].name} stopped. Start it again to get your ideas.`;
    return null;
  }

  private look(opened: Opened) {
    const { helper } = opened;
    if (!helper || !this.live(opened)) return;
    const owed = helper.agent();
    const before = opened.owed;
    opened.owed = owed;
    if (owed === "nothing" && before !== "nothing") opened.choosing = false;
    if (owed === "working" && before !== "working") opened.waiting = false;
    if (owed === "asked" && before !== "asked" && !opened.terminals.agent?.running) void this.engage(opened);
    this.tell(opened);
  }

  private tell(opened: Opened) {
    if (!this.live(opened)) return;
    const terminal = opened.terminals.agent;
    const listening = opened.helper?.listening() ?? false;
    if (this.first.meeting && listening && terminal?.running && opened.agent === this.ports.store.kept.agent) {
      this.first.meeting = false;
    }
    // Until it has reached Studio, an agent from the setup may be asking its first questions.
    const owed = this.first.meeting && opened.owed === "nothing" ? "asked" : opened.owed;
    const step: AgentStep = opened.choosing
      ? { step: "choose", found: this.found ?? [], looking: !this.found }
      : this.ports.agentStep({
        agent: opened.agent ?? this.ports.store.kept.agent,
        running: terminal?.running ?? false,
        started: Boolean(terminal),
        owed,
        listening,
        waiting: opened.waiting,
        quietFor: Math.min(terminal?.quietFor ?? 0, performance.now() - opened.typed),
      });
    opened.waiting = step.step === "needs-you";
    const next: AgentStep = step.step === "working" && this.first.meeting ? { ...step, starting: true } : step;
    // An agent that hasn't reached Studio yet may still have something to ask.
    if (this.opened && !waits(next) && (listening || owed !== "asked")) {
      this.open = this.opened = false;
      this.ports.changed();
    }
    if (JSON.stringify(next) === JSON.stringify(this.agent)) return;
    const became = next.step !== this.agent.step;
    this.agent = next;
    if (became && waits(next)) {
      if (!this.open) this.open = this.opened = true;
      this.tab = "agent";
    }
    this.ports.changed();
  }

  private find(): Promise<AgentId[]> {
    this.finding ??= this.ports.findAgents().catch(() => []).then((found) => (this.found = found));
    return this.finding;
  }

  /** Starts the chosen agent, or asks who it is to be. */
  private async engage(opened: Opened) {
    if (!this.ports.store.kept.agent) opened.choosing = true;
    this.tell(opened);
    // It may change files in Studio's folder without asking, so that folder has to be Studio's own first.
    const [found, why] = await Promise.all([this.find(), opened.helper?.ideas]);
    if (!this.live(opened) || opened.terminals.agent?.running) return;
    if (why) {
      this.first.meeting = opened.choosing = false;
      this.say(why);
      return this.tell(opened);
    }
    // Someone who went back in the setup hasn't said yet who it is to be.
    if (this.first.active && this.first.at !== "ready") return;
    const chosen = this.ports.store.kept.agent;
    if (chosen && found.includes(chosen)) this.launch(opened, chosen);
    else if (this.first.active) this.first.missing();
    else opened.choosing = true;
    this.tell(opened);
  }

  private launch(opened: Opened, agent: AgentId) {
    const { ports } = this;
    opened.choosing = opened.waiting = false;
    try {
      const command = ports.agentCommand(agent, { command: ports.installCommand(ports.home, ports.cli), project: opened.folder.project });
      const size = this.sizes.agent;
      const terminal = ports.createTerminal({ command, cwd: opened.folder.root ?? opened.folder.path, ...(size && { columns: size[0], rows: size[1] }) });
      opened.agent = agent;
      this.attach(opened, "agent", terminal);
      terminal.onEnd(() => this.tell(opened));
    } catch (error) {
      this.say(error instanceof Problem ? error.message : `Studio couldn’t start ${ports.agents[agent].name}.`);
    }
  }

  useAgent(agent: AgentId) {
    if (this.first.active) return this.first.useAgent(agent);
    this.take(agent);
  }

  private take(agent: AgentId) {
    this.ports.store.change({ agent });
    const opened = this.current;
    if (!opened?.helper) return this.ports.changed();
    if (opened.terminals.agent?.running && opened.agent === agent) return this.tell(opened);
    const gone = this.dismiss(opened);
    opened.agent = agent;
    opened.choosing = false;
    this.tell(opened);
    void gone.then(() => this.engage(opened));
  }

  /** Takes the agent's terminal away, and ends what ran in it. */
  private dismiss(opened: Opened): Promise<unknown> {
    const terminal = opened.terminals.agent;
    if (!terminal) return Promise.resolve();
    delete opened.terminals.agent;
    this.ports.output("agent", null);
    return terminal.stop();
  }

  private meet(agent: AgentId) {
    // Without Git there are no ideas, so it is only remembered.
    if (this.current && !this.current.folder.root) return this.ports.store.change({ agent });
    this.take(agent);
  }

  private goWithout() {
    this.ports.store.change({ agent: null });
    const opened = this.current;
    if (!opened) return;
    opened.agent = null;
    opened.choosing = false;
    void this.dismiss(opened);
    this.tell(opened);
  }

  lookForAgents() {
    this.found = this.finding = undefined;
    const opened = this.current;
    if (opened) this.tell(opened);
    this.ports.changed();
    void this.find().then(() => {
      if (opened) this.tell(opened);
      this.ports.changed();
    });
  }

  startAgent() {
    // In the setup there is only the agent the person chose there to start again.
    if (this.first.active && (this.first.at !== "ready" || !this.ports.store.kept.agent)) return;
    const opened = this.current;
    if (opened?.helper && !opened.terminals.agent?.running) void this.engage(opened);
  }

  // ---- The first run --------------------------------------------------------------------------------------------------------

  chooseApp(folder: string) {
    this.first.chooseApp(folder);
  }

  startApp() {
    this.first.startApp();
  }

  skipAgent() {
    this.first.skipAgent();
  }

  back() {
    this.first.back();
  }
}
