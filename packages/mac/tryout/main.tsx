/** Studio's Mac window on a web page. The interface, its stand-in and the page layer are the app's own. */
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { panelHeight } from "../src/layout";
import type { AgentId, Bridge, Recent, Shown } from "../src/shared";
import { App } from "../src/ui/app";
import { standIn, START } from "../src/ui/stand-in";

declare const SHOP: string;
const page = SHOP;
const the = (id: string) => document.getElementById(id)!;
const [mac, middle, shop, canvas] = [the("mac"), the("middle"), the("shop") as HTMLIFrameElement, the("canvas")];
const AGENT_SAYS = "This page plays the agent’s part. No agent runs here.\r\n";

let root: Root | null = null;
let now: Shown = START;
let pretend = standIn(START, { walks: true });
/** Who makes the ideas, and the app that was open last. */
let who: AgentId = "claude";
let last: Recent | null = null;
/** What was kept in each folder, as the shop wrote it down. It goes back in whenever its page loads. */
const kept = new Map<string, string>();

function load(folder: string) {
  shop.srcdoc = page.replace("<body>", () => `<body data-kept='${kept.get(folder) ?? "{}"}'>`);
}

/** Main lays the two pages over the interface. Here that is a box and a frame. */
function arrange(next: Shown) {
  now = next;
  const { app, agent, place, setup } = next;
  if ("agent" in agent) who = agent.agent;
  if (app.step !== "none") last = { folder: app.folder, name: app.name };
  const theirs = !setup && app.step === "open" && place === "app";
  const website = !setup && place === "canvas";
  middle.hidden = !theirs && !website;
  shop.hidden = !theirs;
  canvas.hidden = !website;
  middle.style.bottom = `${next.panel.open ? Math.max(0, panelHeight(mac.clientHeight, next.notice, next.panel.height)) : 0}px`;
  if (app.step !== "open") shop.removeAttribute("srcdoc");
  else if (!shop.srcdoc) load(app.folder);
}

function start(first: Partial<Shown>) {
  root?.unmount();
  shop.removeAttribute("srcdoc");
  pretend = standIn({ ...START, inset: 82, ...first }, { walks: true });
  pretend.write("agent", AGENT_SAYS);
  const { bridge } = pretend;
  const mine = pretend;
  bridge.shown((next) => { if (mine === pretend) arrange(next); });
  const studio: Bridge = {
    ...bridge,
    ask: { ...bridge.ask, toPage: () => shop.focus(), reload: () => { if (now.app.step === "open") load(now.app.folder); } },
  };
  root = createRoot(the("root"));
  flushSync(() => root!.render(<App studio={studio} />));
}

/** Shuts the window and opens it again. */
function again(says: string, act: () => void) {
  mac.classList.add("shut");
  the("says").textContent = says;
  setTimeout(() => { act(); mac.classList.remove("shut"); }, 320);
}

const meetApps = () => { start({}); pretend.look(); };
the("over").addEventListener("click", () => again("Everything you kept is gone.", () => {
  kept.clear();
  [who, last] = ["claude", null];
  meetApps();
}));
the("tomorrow").addEventListener("click", () => {
  // As in Studio, a first run that was left halfway starts again, and a closed app stays closed.
  if (now.setup) return again("The first run wasn’t finished, so it starts again.", meetApps);
  const open = now.app.step === "none" ? null : last;
  again("The next day. Whatever you kept is still there.", () => { start({}); if (open) pretend.launch(open); });
});

window.addEventListener("message", (event) => {
  if (event.source !== shop.contentWindow || !event.data?.shop) return;
  const { working, kept: worn } = event.data.shop as { working?: boolean; kept?: string };
  if (worn !== undefined && last) kept.set(last.folder, worn);
  if (working) pretend.show({ agent: { step: "working", agent: who } });
  else if (working === false && now.agent.step === "working" && !now.agent.starting) pretend.show({ agent: { step: "ready", agent: who } });
});
window.addEventListener("resize", () => arrange(now));
meetApps();
mac.classList.remove("shut");
