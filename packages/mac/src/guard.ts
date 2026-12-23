/** Who may do what. Every rule is a plain function, so each can be checked without a window. */
import type { AgentId, Asks, PanelTab, Shown } from "./shared";

export const INTERFACE = { scheme: "studio-app", url: "studio-app://ui/index.html" };

const parse = (address: string) => (URL.canParse(address) ? new URL(address) : null);

export const fromInterface = (address: string) => {
  const url = parse(address);
  return url?.protocol === `${INTERFACE.scheme}:` && url.host === "ui";
};

/** What a browser's address bar would show. */
export const hostOf = (address: string) => parse(address)?.host || "Studio OS";

const isWeb = (url: URL) => url.protocol === "http:" || url.protocol === "https:";

/** The only addresses handed to the person's browser or mail. */
export const opensOutside = (address: string) => {
  const url = parse(address);
  return Boolean(url && (isWeb(url) || url.protocol === "mailto:"));
};

export const onThisComputer = (address: string) => {
  const host = parse(address)?.hostname ?? "";
  return /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(host) || host.endsWith(".localhost");
};

export const sameOrigin = (address: string, own: string | null) => {
  const url = parse(address);
  return Boolean(url && own && isWeb(url) && url.origin === parse(own)?.origin);
};

// ---- The person's app ---------------------------------------------------------------------------------------------------------

/** It is a website under development. It may sign in elsewhere and come back. */
export const appMayVisit = (address: string) => {
  const url = parse(address);
  return address === "about:blank" || Boolean(url && isWeb(url));
};

/** A window with a size of its own is how sign-in popups open. */
export function appOpens({ url, disposition }: { url: string; disposition: string }, own: string | null): "window" | "outside" | "nothing" {
  if (sameOrigin(url, own)) return "window";
  if (disposition === "new-window" && appMayVisit(url)) return "window";
  return opensOutside(url) ? "outside" : "nothing";
}

const HARMLESS = ["clipboard-sanitized-write", "fullscreen", "pointerLock"];

export type Need = "camera" | "microphone" | "location" | "notifications";

/** What a permission takes: nothing, a yes from the person, or it is refused (`null`). */
export function appPermission(permission: string, mediaTypes: string[] = []): Need[] | null {
  if (HARMLESS.includes(permission)) return [];
  if (permission === "geolocation") return ["location"];
  if (permission === "notifications") return ["notifications"];
  if (permission !== "media") return null;
  const needs: Need[] = [];
  if (mediaTypes.includes("video")) needs.push("camera");
  if (mediaTypes.includes("audio")) needs.push("microphone");
  return needs.length ? needs : null;
}

export function question(needs: Need[]): string {
  const devices = needs.filter((need) => need === "camera" || need === "microphone");
  const wants = devices.length ? `use your ${devices.join(" and ")}`
    : needs.includes("location") ? "know where you are" : "send you notifications";
  return `Let your app ${wants}?`;
}

// ---- Studio's canvas ----------------------------------------------------------------------------------------------------------

const SIGN_IN = ["accounts.google.com", "github.com"];

/** Studio signs people in through its own sign-in service before and after Google or GitHub. */
const isSignIn = (url: URL) => url.protocol === "https:" && !url.port &&
  (SIGN_IN.includes(url.hostname) || (url.hostname.endsWith(".convex.site") && url.pathname.startsWith("/api/auth/")));

export const canvasMayVisit = (address: string, studio: string[]) => {
  const url = parse(address);
  return Boolean(url && (studio.includes(url.origin) || isSignIn(url)));
};

/** Studio's small window for pictures, which the helper on this computer serves. */
const isHelper = (url: URL) => url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port !== "";

export const canvasPopupMayVisit = (address: string, studio: string[]) => {
  const url = parse(address);
  return Boolean(url && (isHelper(url) || canvasMayVisit(address, studio)));
};

export const canvasOpens = (address: string) => {
  const url = parse(address);
  return Boolean(url && (isHelper(url) || isSignIn(url)));
};

export function studioOrigins(named: string | undefined, packaged: boolean): string[] {
  const other = !packaged && named ? parse(named) : null;
  return other && isWeb(other) ? [other.origin] : ["https://studio-os.io", "https://www.studio-os.io"];
}

// ---- What the interface asks for ----------------------------------------------------------------------------------------------

const AGENT_IDS: readonly unknown[] = ["claude", "codex", "cursor"] satisfies AgentId[];
const isAgent = (value: unknown): value is AgentId => AGENT_IDS.includes(value);
const isTab = (value: unknown): value is PanelTab => value === "agent" || value === "app";
const isPlace = (value: unknown): value is Shown["place"] => value === "app" || value === "canvas";
const isText = (value: unknown, most: number): value is string => typeof value === "string" && value.length > 0 && value.length <= most;
const isCount = (value: unknown, least: number, most: number): value is number => Number.isInteger(value) && (value as number) >= least && (value as number) <= most;

function panelChange(value: unknown): Partial<Shown["panel"]> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const change: Partial<Shown["panel"]> = {};
  for (const [key, given] of Object.entries(value)) {
    if (key === "open" && typeof given === "boolean") change.open = given;
    else if (key === "tab" && isTab(given)) change.tab = given;
    else if (key === "height" && typeof given === "number" && given >= 0 && given <= 10_000) change.height = Math.round(given);
    else return null;
  }
  return change;
}

type Call = (asks: Asks) => void;

const READ: Record<keyof Asks, (args: unknown[]) => Call | null> = {
  chooseFolder: () => (asks) => asks.chooseFolder(),
  openRecent: ([folder]) => (isText(folder, 4096) ? (asks) => asks.openRecent(folder) : null),
  forgetRecent: ([folder]) => (isText(folder, 4096) ? (asks) => asks.forgetRecent(folder) : null),
  run: () => (asks) => asks.run(),
  useAddress: ([address]) => (isText(address, 2000) ? (asks) => asks.useAddress(address) : null),
  tryAgain: () => (asks) => asks.tryAgain(),
  closeApp: () => (asks) => asks.closeApp(),
  reload: () => (asks) => asks.reload(),
  goTo: ([place]) => (isPlace(place) ? (asks) => asks.goTo(place) : null),
  useAgent: ([agent]) => (isAgent(agent) ? (asks) => asks.useAgent(agent) : null),
  lookForAgents: () => (asks) => asks.lookForAgents(),
  startAgent: () => (asks) => asks.startAgent(),
  getAgent: ([agent]) => (isAgent(agent) ? (asks) => asks.getAgent(agent) : null),
  panel: ([value]) => {
    const change = panelChange(value);
    return change ? (asks) => asks.panel(change) : null;
  },
  closeNotice: () => (asks) => asks.closeNotice(),
  type: ([tab, text]) => (isTab(tab) && isText(text, 1_000_000) ? (asks) => asks.type(tab, text) : null),
  size: ([tab, columns, rows]) => (isTab(tab) && isCount(columns, 2, 1000) && isCount(rows, 1, 500) ? (asks) => asks.size(tab, columns, rows) : null),
  begin: () => (asks) => asks.begin(),
  chooseApp: ([folder]) => (isText(folder, 4096) ? (asks) => asks.chooseApp(folder) : null),
  startApp: () => (asks) => asks.startApp(),
  skipAgent: () => (asks) => asks.skipAgent(),
  back: () => (asks) => asks.back(),
  enter: () => (asks) => asks.enter(),
  toPage: () => (asks) => asks.toPage(),
};

const isAsk = (name: unknown): name is keyof Asks => typeof name === "string" && Object.hasOwn(READ, name);

/** The call an ask stands for, or nothing when it is not one the interface can make. */
export function readAsk(name: unknown, args: unknown): Call | null {
  return isAsk(name) && Array.isArray(args) ? READ[name](args) : null;
}
