import { PANEL, type AgentId, type Asks, type Bridge, type Focus, type PanelTab, type Shown } from "../shared";

const folder = "/Users/sam/Projects/shop";
const app = { name: "shop", folder };

export const START: Shown = {
  setup: null,
  place: "app",
  app: { step: "none", recent: [{ folder, name: "shop" }, { folder: "/Users/sam/Work/clients/acme/apps/dashboard", name: "dashboard" }] },
  agent: { step: "none" },
  panel: { open: false, tab: "agent", height: PANEL.start },
  notice: null,
  inset: 80,
  zoom: 1,
};

const open: Shown["app"] = { step: "open", ...app, url: "http://localhost:3000/" };
const panel = (tab: PanelTab = "agent") => ({ open: true, tab, height: PANEL.start });
const choose = (found: AgentId[], looking = false): Partial<Shown> =>
  ({ app: open, agent: { step: "choose", found, looking }, panel: panel() });

/** Every state the interface has, by name. */
export const STATES = {
  "none": {},
  "none-first-time": { app: { step: "none", recent: [] } },
  "ask": { app: { step: "ask", ...app, command: "npm run dev" } },
  "starting": { app: { step: "starting", ...app, command: "npm run dev" } },
  "address": { app: { step: "address", ...app, ran: "npm run dev" } },
  "address-nothing": { app: { step: "address", ...app, ran: null } },
  "installing": { app: { step: "starting", ...app, command: "npm install, then npm run dev", installing: true } },
  "address-wrong": { app: { step: "address", ...app, ran: "npm run dev", wrong: "Nothing answers there. Check the address and try again." } },
  "problem": { app: { step: "problem", ...app, ran: "npm run dev", title: "shop stopped before it was ready", detail: "> shop@0.1.0 dev\n> next dev\n\nError: Cannot find module 'next'\nRequire stack:\n- /Users/sam/Projects/shop/next.config.js" } },
  "open": { app: open },
  "choose": choose(["claude", "codex", "cursor"]),
  "choose-looking": choose([], true),
  "choose-one": choose(["claude"]),
  "choose-none": choose([]),
  "ready": { app: open, agent: { step: "ready", agent: "claude" }, panel: panel() },
  "working": { app: open, agent: { step: "working", agent: "claude" } },
  "needs-you": { app: open, agent: { step: "needs-you", agent: "claude" }, panel: panel() },
  "stopped": { app: open, agent: { step: "stopped", agent: "claude", unfinished: true }, panel: panel() },
  "stopped-done": { app: open, agent: { step: "stopped", agent: "codex", unfinished: false }, panel: panel() },
  "app-output": { app: { step: "starting", ...app, command: "npm run dev" }, panel: panel("app") },
  "notice": { app: open, agent: { step: "ready", agent: "claude" }, notice: "Studio can’t try ideas in this app. It needs to run from a folder with Git." },
  "canvas": { place: "canvas", app: open },
} satisfies Record<string, Partial<Shown>>;

/** A bridge with no main process behind it. It keeps what was asked and changes what is shown the way main would. */
export function standIn(start: Shown = START) {
  let now = start;
  const watching = new Set<(shown: Shown) => void>();
  const held: Record<PanelTab, string> = { agent: "", app: "" };
  const reading: Record<PanelTab, Set<(text: string | null) => void>> = { agent: new Set(), app: new Set() };
  const asked: [keyof Asks, ...unknown[]][] = [];
  const show = (change: Partial<Shown>) => {
    now = { ...now, ...change };
    watching.forEach((listener) => listener(now));
  };
  const note = <K extends keyof Asks>(name: K) => (...given: Parameters<Asks[K]>) => { asked.push([name, ...given]); };
  const ask: Asks = {
    chooseFolder: note("chooseFolder"), openRecent: note("openRecent"), forgetRecent: note("forgetRecent"), run: note("run"),
    useAddress: note("useAddress"), tryAgain: note("tryAgain"), closeApp: note("closeApp"), reload: note("reload"),
    useAgent: note("useAgent"), lookForAgents: note("lookForAgents"), startAgent: note("startAgent"), getAgent: note("getAgent"),
    type: note("type"), size: note("size"), toPage: note("toPage"),
    begin: note("begin"), chooseApp: note("chooseApp"), startApp: note("startApp"), skipAgent: note("skipAgent"), back: note("back"), enter: note("enter"),
    goTo: (place) => { note("goTo")(place); show({ place }); },
    panel: (change) => { note("panel")(change); show({ panel: { ...now.panel, ...change } }); },
    closeNotice: () => { note("closeNotice")(); show({ notice: null }); },
  };
  const focusing = new Set<(focus: Focus) => void>();
  const bridge: Bridge = {
    ask,
    shown(listener) {
      watching.add(listener);
      listener(now);
      return () => { watching.delete(listener); };
    },
    output(tab, listener) {
      reading[tab].add(listener);
      if (held[tab]) listener(held[tab]);
      return () => { reading[tab].delete(listener); };
    },
    focus(listener) {
      focusing.add(listener);
      return () => { focusing.delete(listener); };
    },
  };
  const write = (tab: PanelTab, text: string | null) => {
    held[tab] = text === null ? "" : held[tab] + text;
    reading[tab].forEach((listener) => listener(text));
  };
  const focus = (where: Focus) => focusing.forEach((listener) => listener(where));
  return { bridge, asked, show, write, focus };
}
