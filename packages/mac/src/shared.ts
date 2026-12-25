/** What the main process and the interface say to each other. Both sides import this file. */

export type AgentId = "claude" | "codex" | "cursor";
export type PanelTab = "agent" | "app";

export type Recent = { folder: string; name: string };

/** The person's own app, from choosing a folder to seeing it. */
/** An app on this computer, and what opening it runs. */
export type Found = Recent & { command: string | null };

/** The first time only. It ends with the person's app in the window, and from then on Studio opens straight to it. */
export type Setup =
  /** `chosen` is one of the `apps`, and only empty when there are none. `scripts` is what stands behind its command, and it is
   * `unsure` when one of them starts another package that Studio can't find. */
  | { step: "app"; apps: Found[]; looking: boolean; chosen: string | null; scripts?: Array<[string, string]>; unsure?: boolean; wrong?: string }
  /** The app is already starting behind this one. */
  | { step: "agent"; found: AgentId[]; looking: boolean }
  /** Waits for the app. The agent connects meanwhile, and goes on with it in their window. */
  | { step: "ready" }
  /** The last moment, in which the setup leaves and the window becomes theirs. */
  | { step: "done" };

export type AppStep =
  | { step: "none"; recent: Recent[] }
  /**
   * Running a folder runs its code, so the person says so first, and again when what runs has `changed` or packages
   * are missing. `scripts` is what stands behind the command.
   */
  | { step: "ask"; name: string; folder: string; command: string; scripts: Array<[string, string]>; changed?: boolean; unsure?: boolean }
  | { step: "starting"; name: string; folder: string; command: string; installing?: boolean }
  /** The app runs, or there is nothing to run, and Studio can't tell at which address. `ran` is the command, if there was one. */
  | { step: "address"; name: string; folder: string; ran: string | null; wrong?: string }
  | { step: "open"; name: string; folder: string; url: string }
  | { step: "problem"; name: string; folder: string; ran: string | null; title: string; detail: string };

export type AgentStep =
  | { step: "none" }
  /** Someone asked for ideas and Studio doesn't know yet who makes them. */
  | { step: "choose"; found: AgentId[]; looking: boolean }
  /** Started, with nothing to do yet. */
  | { step: "ready"; agent: AgentId }
  /** `starting` until an agent chosen in the setup has first reached Studio. */
  | { step: "working"; agent: AgentId; starting?: boolean }
  /** It waits for an answer, a sign-in or a word, until the person types one or the agent reaches Studio. */
  | { step: "needs-you"; agent: AgentId }
  | { step: "stopped"; agent: AgentId; unfinished: boolean };

/** Everything the interface shows. The main process owns it and sends the whole of it after each change. */
export type Shown = {
  /** While this is here it has the whole window. There is no bar, and neither page shows. */
  setup: Setup | null;
  place: "app" | "canvas";
  app: AppStep;
  agent: AgentStep;
  panel: { open: boolean; tab: PanelTab; height: number };
  /** One sentence under the bar, until the person closes it. */
  notice: string | null;
  /** Room for the Mac's window buttons, in pixels. */
  inset: number;
  /** How much the interface is magnified. Its own pixels are this many of the window's. */
  zoom: number;
};

/** The interface can't lay out the person's app, which is another view. Both sides use these heights. */
export const BAR = 40;
export const NOTICE = 40;
export const PANEL = { min: 160, start: 240, /** The app keeps at least this much. */ rest: 320 };
/** The sizes the interface can be shown at. */
export const ZOOMS = [1, 1.25, 1.5, 1.75, 2];

/** What the interface can ask for. Each one is checked again in the main process. */
export type Asks = {
  chooseFolder(): void;
  openRecent(folder: string): void;
  forgetRecent(folder: string): void;
  run(): void;
  useAddress(address: string): void;
  tryAgain(): void;
  closeApp(): void;
  reload(): void;
  goTo(place: Shown["place"]): void;
  useAgent(agent: AgentId): void;
  lookForAgents(): void;
  startAgent(): void;
  getAgent(agent: AgentId): void;
  panel(change: Partial<Shown["panel"]>): void;
  closeNotice(): void;
  type(tab: PanelTab, text: string): void;
  size(tab: PanelTab, columns: number, rows: number): void;
  chooseApp(folder: string): void;
  /** Runs the chosen app, which is the person saying so. */
  startApp(): void;
  /** Goes on without an agent. Studio asks again at the first idea. */
  skipAgent(): void;
  back(): void;
  /** Gives the keyboard to the app or the canvas, when what had it in the interface is gone. */
  toPage(): void;
};

/**
 * Where the main process wants the keyboard. `drawer` and `toggle` come from the terminal shortcut, the second when the
 * interface already had the keyboard. `middle` follows a page that went away.
 */
export type Focus = "drawer" | "toggle" | "middle";

export type Bridge = {
  ask: Asks;
  /** Calls back at once with what is showing now. Returns how to stop. */
  shown(listener: (shown: Shown) => void): () => void;
  /** Starts with what the terminal already holds. `null` clears it. Returns how to stop. */
  output(tab: PanelTab, listener: (text: string | null) => void): () => void;
  /** Returns how to stop. */
  focus(listener: (focus: Focus) => void): () => void;
};
