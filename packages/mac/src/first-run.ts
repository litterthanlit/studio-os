/** The first time Studio runs: which step shows, and what the person has chosen on the way. */
import { whyNot, type Folder, type Run } from "./folder";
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
  /** The app runs and its page has loaded. */
  arrived(): boolean;
};

const DONE_FOR = 500;
const CHANGED = "What this folder runs has changed. Check it, then run it again.";

/** The same command can run something else. */
const same = (a: Run | null | undefined, b: Run | null) => a !== undefined && JSON.stringify(a?.plan) === JSON.stringify(b?.plan);

const offered = ({ path: folder, name, run }: Folder): Found => ({ folder, name, command: run?.command ?? null });

export class FirstRun {
  private step: Setup["step"] | null = null;
  private apps: Found[] = [];
  private looking = false;
  private picked: string | null = null;
  /** What the chosen app runs, as it is on the screen. */
  private seen?: { folder: string; run?: Run | null };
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

  /** An app is read when it is chosen, so what the person says yes to is what they could see. */
  private tell() {
    const { chosen } = this;
    if (this.step === "app" && chosen && this.seen?.folder !== chosen) {
      try {
        this.see(chosen, this.ports.readFolder(chosen));
      } catch {
        this.seen = { folder: chosen };
      }
    }
    this.ports.changed();
  }

  private see(shown: string, folder: Folder) {
    this.seen = { folder: shown, run: folder.run };
    this.apps = this.apps.map((app) => (app.folder === shown ? { ...app, command: folder.run?.command ?? null } : app));
  }

  shown(): Setup | null {
    const { step } = this;
    const { scripts, plan } = this.seen?.run ?? {};
    if (step === "app") return { step, apps: this.apps, looking: this.looking, chosen: this.chosen, ...(scripts?.length && { scripts }), ...(plan?.unsure && { unsure: true }), ...(this.wrong && { wrong: this.wrong }) };
    if (step === "agent") {
      const found = this.house.agents();
      return { step, found: found ?? [], looking: !found };
    }
    return step && { step };
  }

  show() {
    this.step = "app";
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
      this.tell();
    });
    void this.house.findAgents().then(() => this.tell());
    this.tell();
  }

  private go(step: Setup["step"] | null) {
    this.step = step;
    this.wrong = undefined;
    this.tell();
  }

  private stay(wrong: string) {
    this.wrong = wrong;
    this.tell();
  }

  private leaveApp() {
    this.meeting = false;
    this.house.close();
  }

  chooseApp(folder: string) {
    if (this.step !== "app" || !this.apps.some((app) => app.folder === folder)) return;
    this.picked = folder;
    this.go("app");
  }

  /** A folder from the dialog or the menu. It is chosen, not opened. */
  choose(folder: string) {
    this.leaveApp();
    this.seen = undefined;
    this.go("app");
    try {
      const app = offered(this.ports.readFolder(folder));
      this.apps = [app, ...this.apps.filter((each) => each.folder !== app.folder)];
      this.picked = app.folder;
      this.tell();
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
    if (!same(this.seen?.run, folder.run)) {
      this.see(shown.folder, folder);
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
    if (this.step === "agent") this.close();
    else if (this.step === "ready") {
      this.meeting = false;
      this.go("agent");
    }
  }

  /** Closing the app during setup goes back to choosing one. */
  close() {
    this.leaveApp();
    this.go("app");
  }

  /** Moves on by itself as soon as there is an app to go to. An agent that isn't ready yet goes on beside it. */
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
