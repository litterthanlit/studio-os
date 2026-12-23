/** The interface's only way to the rest of the app: exactly `Bridge`, and nothing of Electron. */
import { contextBridge, ipcRenderer } from "electron";
import type { Asks, Bridge, Focus, PanelTab, Shown } from "./shared";

const send = (name: keyof Asks, ...args: unknown[]) => ipcRenderer.send("studio:ask", name, args);

const ask: Asks = {
  chooseFolder: () => send("chooseFolder"),
  openRecent: (folder) => send("openRecent", folder),
  forgetRecent: (folder) => send("forgetRecent", folder),
  run: () => send("run"),
  useAddress: (address) => send("useAddress", address),
  tryAgain: () => send("tryAgain"),
  closeApp: () => send("closeApp"),
  reload: () => send("reload"),
  goTo: (place) => send("goTo", place),
  useAgent: (agent) => send("useAgent", agent),
  lookForAgents: () => send("lookForAgents"),
  startAgent: () => send("startAgent"),
  getAgent: (agent) => send("getAgent", agent),
  panel: (change) => send("panel", change),
  closeNotice: () => send("closeNotice"),
  type: (tab, text) => send("type", tab, text),
  size: (tab, columns, rows) => send("size", tab, columns, rows),
  begin: () => send("begin"),
  chooseApp: (folder) => send("chooseApp", folder),
  startApp: () => send("startApp"),
  skipAgent: () => send("skipAgent"),
  back: () => send("back"),
  enter: () => send("enter"),
  toPage: () => send("toPage"),
};

let showing: Shown | undefined;
const watchers = new Set<(shown: Shown) => void>();
ipcRenderer.on("studio:shown", (_event, shown: Shown) => {
  showing = shown;
  watchers.forEach((watcher) => watcher(shown));
});

const held: Record<PanelTab, string> = { agent: "", app: "" };
const readers: Record<PanelTab, Set<(text: string | null) => void>> = { agent: new Set(), app: new Set() };
ipcRenderer.on("studio:output", (_event, tab: PanelTab, text: string | null) => {
  held[tab] = text === null ? "" : (held[tab] + text).slice(-400_000);
  readers[tab].forEach((reader) => reader(text));
});

const focusing = new Set<(focus: Focus) => void>();
ipcRenderer.on("studio:focus", (_event, focus: Focus) => focusing.forEach((listener) => listener(focus)));

const bridge: Bridge = {
  ask,
  shown(listener) {
    watchers.add(listener);
    if (showing) listener(showing);
    return () => { watchers.delete(listener); };
  },
  output(tab, listener) {
    readers[tab].add(listener);
    if (held[tab]) listener(held[tab]);
    return () => { readers[tab].delete(listener); };
  },
  focus(listener) {
    focusing.add(listener);
    return () => { focusing.delete(listener); };
  },
};

contextBridge.exposeInMainWorld("studio", bridge);
ipcRenderer.send("studio:ready");
