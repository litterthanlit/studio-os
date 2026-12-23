/** The first time Studio runs: which step shows, and what the person has chosen on the way. */
import { whyNot, type Folder } from "./folder";
import type { Ports } from "./session";
import type { AgentId, Found, Setup } from "./shared";

/** What the steps need of the session, which does the running. */
export type House = {
  /** What is installed, once Studio knows. */
  agents(): AgentId[] | undefined;
  findAgents(): Promise<unknown>;
  /** What `folder` runs is what the person has just agreed to. */
  open(folder: Folder): void;
  /** Ends whatever was started, the files first. */
  close(): void;
  /** Starts the agent as soon as the app can be served. */
  meet(agent: AgentId): void;
  goWithout(): void;
  appOpen(): boolean;
  /** The app is in the window and nothing is still waited for. */
  arrived(): boolean;
};

const DONE_FOR = 500;
const CHANGED = "What this folder runs has changed. Check it, then run it again.";

const offered = ({ path: folder, name, run }: Folder): Found => ({ folder, name, command: run?.command ?? null });

export class FirstRun {
  private step: Setup["step"] | null = null;
  private apps: Found[] = [];
  private looking = false;
  private picked: string | null = null;
  private wrong?: string;
  private timer?: ReturnType<typeof setTimeout>;
  /** The person chose an agent here and it hasn't reached Studio yet, so it may still have something to ask. */
  meeting = false;

  constructor(private readonly ports: Pick<Ports, "home" | "store" | "findApps" | "readFolder" | "changed">, private readonly house: House) {}

  /** The setup has the window, and the asks mean what they mean in it. */
  get active() {
    return this.step !== null && this.step !== "done";
  }

  /** Where the person is, for what may only happen in one step. */
  get at() {
    return this.step;
  }

  private get chosen() {
    return this.picked ?? this.apps[0]?.folder ?? null;
  }

  shown(): Setup | null {
    const { step } = this;
    if (step === "app") return { step, apps: this.apps, looking: this.looking, chosen: this.chosen, ...(this.wrong && { wrong: this.wrong }) };
    if (step === "agent") {
      const found = this.house.agents();
      return { step, found: found ?? [], looking: !found };
    }
    return step && { step };
  }

  show() {
    this.step = "hello";
    this.looking = true;
    this.apps = this.ports.store.kept.recent.flatMap(({ folder }) => {
      try {
        return [offered(this.ports.readFolder(folder))];
      } catch {
        return [];
      }
    });
    void this.ports.findApps(this.ports.home).catch(() => []).then((found) => {
      this.looking = false;
      // Only ever added at the end, so nothing the person is looking at moves.
      this.apps = [...this.apps, ...found.filter((app) => !this.apps.some((each) => each.folder === app.folder))];
      this.ports.changed();
    });
    void this.house.findAgents().then(() => this.ports.changed());
    this.ports.changed();
  }

  private go(step: Setup["step"] | null) {
    this.step = step;
    this.wrong = undefined;
    this.ports.changed();
  }

  private stay(wrong: string) {
    this.wrong = wrong;
    this.ports.changed();
  }

  private leaveApp() {
    this.meeting = false;
    this.house.close();
  }

  begin() {
    if (this.step === "hello") this.go("app");
  }

  chooseApp(folder: string) {
    if (this.step !== "app" || !this.apps.some((app) => app.folder === folder)) return;
    this.picked = folder;
    this.go("app");
  }

  /** A folder from the dialog or the menu. It is chosen, not opened. */
  choose(folder: string) {
    this.leaveApp();
    this.go("app");
    try {
      const app = offered(this.ports.readFolder(folder));
      this.apps = [app, ...this.apps.filter((each) => each.folder !== app.folder)];
      this.picked = app.folder;
      this.ports.changed();
    } catch (error) {
      this.stay(whyNot(error));
    }
  }

  startApp() {
    const shown = this.apps.find((app) => app.folder === this.chosen);
    if (this.step !== "app" || !shown) return;
    let folder: Folder;
    try {
      folder = this.ports.readFolder(shown.folder);
    } catch (error) {
      return this.stay(whyNot(error));
    }
    this.picked = folder.path;
    if ((folder.run?.command ?? null) !== shown.command) {
      this.apps = this.apps.map((app) => (app === shown ? offered(folder) : app));
      return this.stay(CHANGED);
    }
    this.go("agent");
    this.house.open(folder);
  }

  /** The folder would run something else by the time it was to start. The apps say what, and ask again. */
  changed() {
    if (this.chosen) this.choose(this.chosen);
    if (!this.wrong) this.stay(CHANGED);
  }

  useAgent(agent: AgentId) {
    if (this.step !== "agent") return;
    this.meeting = true;
    this.go("ready");
    this.house.meet(agent);
    this.advance();
  }

  skipAgent() {
    if (this.step !== "agent") return;
    this.meeting = false;
    this.house.goWithout();
    this.go("ready");
    this.advance();
  }

  /** The chosen agent turned out not to be there. */
  missing() {
    if (this.step !== "ready") return;
    this.meeting = false;
    this.go("agent");
  }

  back() {
    if (this.step === "app") this.go("hello");
    else if (this.step === "agent") this.close();
    else if (this.step === "ready") {
      this.meeting = false;
      this.go("agent");
    }
  }

  /** Closing the app during setup goes back to choosing one. */
  close() {
    this.leaveApp();
    this.go(this.step === "hello" ? "hello" : "app");
  }

  enter() {
    if (this.step === "ready" && this.house.appOpen()) this.finish();
  }

  /** Moves on by itself once there is nothing left to wait for. */
  advance() {
    if (this.step === "ready" && this.house.arrived()) this.finish();
  }

  private finish() {
    this.ports.store.change({ welcomed: true });
    this.go("done");
    this.timer = setTimeout(() => this.go(null), DONE_FOR);
  }

  stop() {
    clearTimeout(this.timer);
  }
}
