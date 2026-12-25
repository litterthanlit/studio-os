import { PANEL, type AgentId, type AgentStep, type AppStep, type Asks, type Bridge, type Focus, type Found, type PanelTab, type Recent, type Setup, type Shown } from "../shared";

const folder = "/Users/sam/Projects/shop";
const app = { name: "shop", folder };
const ADDRESS = "http://localhost:3000/";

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

const open: Shown["app"] = { step: "open", ...app, url: ADDRESS };
const panel = (tab: PanelTab = "agent") => ({ open: true, tab, height: PANEL.start });
const choose = (found: AgentId[], looking = false): Partial<Shown> =>
  ({ app: open, agent: { step: "choose", found, looking }, panel: panel() });

export const APPS: Found[] = [
  { folder, name: "shop", command: "npm run dev" },
  { folder: "/Users/sam/Work/clients/acme/apps/dashboard", name: "dashboard", command: "pnpm run dev" },
  { folder: "/Users/sam/Sites/portfolio", name: "portfolio", command: null },
];
const MORE: Found[] = ["journal", "recipes", "studio-site", "booking"].map((name) => ({ folder: `/Users/sam/Projects/${name}`, name, command: "npm run dev" }));

const starting: AppStep = { step: "starting", ...app, command: "npm run dev" };
const appStep = (more: Partial<Extract<Setup, { step: "app" }>> = {}): Partial<Shown> =>
  ({ setup: { step: "app", apps: APPS, looking: false, chosen: folder, ...more } });
const agentStep = (found: AgentId[], looking = false): Partial<Shown> => ({ setup: { step: "agent", found, looking }, app: starting });
const readyStep = (app: AppStep, agent: AgentStep = { step: "working", agent: "claude", starting: true }, more: Partial<Shown> = {}): Partial<Shown> =>
  ({ setup: { step: "ready" }, app, agent, ...more });

/** Every state the interface has, by name. */
export const STATES = {
  "none": {},
  "none-first-time": { app: { step: "none", recent: [] } },
  "ask": { app: { step: "ask", ...app, command: "npm run dev", scripts: [["dev", "next dev"]] } },
  "ask-unsure": { app: { step: "ask", ...app, command: "npm run dev", scripts: [["dev", "npm run dev -w web"]], unsure: true } },
  "ask-changed": { app: { step: "ask", ...app, command: "npm run dev", scripts: [["predev", "node scripts/seed.mjs"], ["dev", "next dev"]], changed: true } },
  "ask-install": { app: { step: "ask", ...app, command: "npm install, then npm run dev", scripts: [["postinstall", "prisma generate"], ["dev", "next dev"]] } },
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
  "starting-agent": { app: open, agent: { step: "working", agent: "claude", starting: true } },
  "working": { app: open, agent: { step: "working", agent: "claude" } },
  "needs-you": { app: open, agent: { step: "needs-you", agent: "claude" }, panel: panel() },
  "stopped": { app: open, agent: { step: "stopped", agent: "claude", unfinished: true }, panel: panel() },
  "stopped-done": { app: open, agent: { step: "stopped", agent: "codex", unfinished: false }, panel: panel() },
  "app-output": { app: { step: "starting", ...app, command: "npm run dev" }, panel: panel("app") },
  "notice": { app: open, agent: { step: "ready", agent: "claude" }, notice: "Studio can’t try ideas in this app. It needs to run from a folder with Git." },
  "canvas": { place: "canvas", app: open },
  "setup-app": appStep(),
  "setup-app-nothing-to-start": appStep({ chosen: APPS[2]!.folder }),
  "setup-app-many": appStep({ apps: [...APPS, ...MORE] }),
  "setup-app-looking": appStep({ apps: [], looking: true, chosen: null }),
  "setup-app-none": appStep({ apps: [], chosen: null }),
  "setup-app-wrong": appStep({ wrong: "That folder has no app Studio can open. Choose the folder with its package.json." }),
  "setup-agent": agentStep(["claude", "codex", "cursor"]),
  "setup-agent-one": agentStep(["claude"]),
  "setup-agent-looking": agentStep([], true),
  "setup-agent-none": agentStep([]),
  "setup-ready": readyStep(starting, { step: "none" }),
  "setup-ready-installing": readyStep({ ...starting, installing: true }, { step: "none" }),
  "setup-ready-loading": readyStep(starting),
  "setup-ready-needs-you": readyStep(starting, { step: "needs-you", agent: "claude" }, { panel: panel() }),
  "setup-ready-needs-you-closed": readyStep(starting, { step: "needs-you", agent: "claude" }),
  "setup-ready-stopped": readyStep(starting, { step: "stopped", agent: "claude", unfinished: false }),
  "setup-ready-address": readyStep({ step: "address", ...app, ran: "npm run dev" }),
  "setup-ready-problem": readyStep({ step: "problem", ...app, ran: "npm run dev", title: "shop stopped before it was ready", detail: "> next dev\n\nError: Cannot find module 'next'" }),
  "setup-done": { setup: { step: "done" }, app: open },
} satisfies Record<string, Partial<Shown>>;

/**
 * A bridge with no main process behind it. It keeps what was asked and changes what is shown the way main would.
 * With `walks`, the asks take it from step to step too, at about the pace of a real computer.
 */
export function standIn(start: Shown = START, { walks = false } = {}) {
  let now = start;
  const watching = new Set<(shown: Shown) => void>();
  const held: Record<PanelTab, string> = { agent: "", app: "" };
  const reading: Record<PanelTab, Set<(text: string | null) => void>> = { agent: new Set(), app: new Set() };
  const asked: [keyof Asks, ...unknown[]][] = [];
  const show = (change: Partial<Shown>) => {
    now = { ...now, ...change };
    watching.forEach((listener) => listener(now));
  };
  let timers: ReturnType<typeof setTimeout>[] = [];
  const later = (after: number, act: () => void) => { timers.push(setTimeout(act, after)); };
  const stop = () => { timers.forEach(clearTimeout); timers = []; };
  const finish = () => {
    show({ setup: { step: "done" } });
    later(450, () => show({ setup: null }));
  };
  /** The setup ends as soon as there is an app to go to. */
  const arrive = () => { if (now.setup?.step === "ready" && now.app.step === "open") finish(); };
  /** As main does it: the app that was chosen is the one that starts and the one that opens. */
  const launch = ({ folder, name, command = "npm run dev" }: Recent & { command?: string | null }) => {
    stop();
    const app = { name, folder };
    const others = START.app.step === "none" ? START.app.recent.filter((each) => each.folder !== folder) : [];
    recent = [app, ...others];
    if (command === null) return show({ app: { step: "address", ...app, ran: null } });
    show({ app: { step: "starting", ...app, command } });
    later(1800, () => { show({ app: { step: "open", ...app, url: ADDRESS } }); arrive(); });
  };
  let recent: Recent[] = START.app.step === "none" ? START.app.recent : [];
  /** The list and the choice, kept for coming back to them. */
  let apps: Extract<Setup, { step: "app" }> = { step: "app", apps: APPS, looking: false, chosen: folder };
  const meet = (agent: AgentId) => {
    show({ agent: { step: "working", agent, starting: true } });
    later(3200, () => { if (now.agent.step === "working" && now.agent.agent === agent) show({ agent: { step: "ready", agent } }); });
  };
  const walk: Partial<Asks> = {
    chooseApp: (folder) => { if (now.setup?.step === "app") show({ setup: { ...now.setup, chosen: folder, wrong: undefined } }); },
    chooseFolder: () => {
      const picked = { folder: "/Users/sam/Projects/journal", name: "journal", command: "npm run dev" };
      if (!now.setup) return launch(picked);
      const { apps: before } = now.setup.step === "app" ? now.setup : apps;
      stop();
      show({ setup: { step: "app", apps: [...before.filter((each) => each.folder !== picked.folder), picked], looking: false, chosen: picked.folder }, app: START.app, agent: START.agent });
    },
    startApp: () => {
      if (now.setup?.step !== "app") return;
      apps = now.setup;
      const chosen = apps.apps.find((each) => each.folder === apps.chosen);
      if (!chosen) return;
      show({ setup: { step: "agent", found: ["claude", "codex", "cursor"], looking: false } });
      launch(chosen);
    },
    useAgent: (agent) => {
      if (now.setup) show({ setup: { step: "ready" } });
      meet(agent);
      arrive();
    },
    skipAgent: () => { show({ setup: { step: "ready" }, agent: START.agent }); arrive(); },
    startAgent: () => { if ("agent" in now.agent) meet(now.agent.agent); },
    useAddress: (url) => {
      if (now.app.step !== "address") return;
      show({ app: { step: "open", name: now.app.name, folder: now.app.folder, url: /^https?:/.test(url) ? url : `http://${url}` } });
      arrive();
    },
    openRecent: (folder) => { const found = recent.find((each) => each.folder === folder); if (found) launch(found); },
    closeApp: () => { stop(); show({ app: { step: "none", recent }, agent: START.agent, panel: { ...now.panel, open: false } }); },
    back: () => {
      if (now.setup?.step === "agent") { stop(); show({ setup: apps, app: START.app, agent: START.agent }); }
      else if (now.setup?.step === "ready") show({ setup: { step: "agent", found: ["claude", "codex", "cursor"], looking: false }, agent: START.agent });
    },
  };
  /** The first run's own start: what is found arrives a moment later. */
  const look = () => {
    show({ setup: { step: "app", apps: [], looking: true, chosen: null } });
    later(700, () => { if (now.setup?.step === "app" && now.setup.looking) show({ setup: apps }); });
  };
  const note = <K extends keyof Asks>(name: K) => (...given: Parameters<Asks[K]>) => {
    asked.push([name, ...given]);
    if (walks) (walk[name] as ((...given: Parameters<Asks[K]>) => void) | undefined)?.(...given);
  };
  const ask: Asks = {
    chooseFolder: note("chooseFolder"), openRecent: note("openRecent"), forgetRecent: note("forgetRecent"), run: note("run"),
    useAddress: note("useAddress"), tryAgain: note("tryAgain"), closeApp: note("closeApp"), reload: note("reload"),
    useAgent: note("useAgent"), lookForAgents: note("lookForAgents"), startAgent: note("startAgent"), getAgent: note("getAgent"),
    type: note("type"), size: note("size"), toPage: note("toPage"),
    chooseApp: note("chooseApp"), startApp: note("startApp"), skipAgent: note("skipAgent"), back: note("back"),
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
  return { bridge, asked, show, write, focus, launch, look };
}
