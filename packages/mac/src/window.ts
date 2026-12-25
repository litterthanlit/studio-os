/** The window, its three views and what each of them may do. */
import { readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { app, BaseWindow, BrowserWindow, dialog, nativeTheme, protocol, screen, session, shell, WebContentsView, type BrowserWindowConstructorOptions, type Session, type WebContents, type WebPreferences, type WindowOpenHandlerResponse } from "electron";
import {
  appMayVisit, appOpens, appPermission, canvasMayVisit, canvasOpens, canvasPopupMayVisit, hostOf, INTERFACE,
  onThisComputer, opensOutside, question, sameOrigin, type Need,
} from "./guard";
import { onScreen, SMALLEST, type Box } from "./layout";
import { BAR } from "./shared";

const SAFE: WebPreferences = { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, safeDialogs: true };
/** A page that is still loading after this long is shown as it is. */
const SHOWN_AFTER = 30_000;
/** The Mac's window buttons sit in the middle of the bar, however tall zoom makes it. */
export const buttonsAt = (zoom: number) => ({ x: 14, y: Math.round((BAR * zoom - 14) / 2) });

/** What a click or a key press may still cause after this long. Browsers wait about as long. */
const DOING = 5000;

/** As in a browser, a page gets one window or one outside address for each thing the person really does in it. */
function oncePerClick(page: WebContents) {
  let last = -DOING;
  page.on("input-event", (_event, { type }) => {
    if (type === "mouseDown" || type === "rawKeyDown" || type === "touchStart") last = performance.now();
  });
  return () => {
    const allowed = performance.now() - last < DOING;
    last = -DOING;
    return allowed;
  };
}

/** Opens addresses in the person's browser or mail. */
const outsideFor = (mayOpen: () => boolean) => (address: string) => {
  if (opensOutside(address) && mayOpen()) void shell.openExternal(address);
};

const between = (least: number, value: number | undefined, most: number) => Math.min(most, Math.max(least, value ?? most));

/** A page asked for this window. It decides nothing about it but its size, and the title says whose page it is. */
function popupFor(window: BaseWindow, partition: string, url: string, made: (popup: BrowserWindow) => void): WindowOpenHandlerResponse {
  const webPreferences = { ...SAFE, partition };
  return {
    action: "allow",
    overrideBrowserWindowOptions: { webPreferences },
    createWindow(asked: BrowserWindowConstructorOptions & { webContents?: WebContents }) {
      const popup = new BrowserWindow({
        ...(asked.webContents ? { webContents: asked.webContents } : { webPreferences }),
        width: between(360, asked.width, 520), height: between(180, asked.height, 680), parent: window, title: hostOf(url),
      });
      popup.on("page-title-updated", (event) => event.preventDefault());
      popup.webContents.on("did-navigate", (_event, address) => popup.setTitle(hostOf(address)));
      made(popup);
      if (!asked.webContents) void popup.loadURL(url).catch(() => undefined);
      return popup.webContents;
    },
  };
}

export function createWindow(kept: Box | undefined): BaseWindow {
  return new BaseWindow({
    ...onScreen(kept, screen.getAllDisplays().map((display) => display.workArea)),
    minWidth: SMALLEST.width,
    minHeight: SMALLEST.height,
    title: "Studio OS",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#111113" : "#FFFFFF",
    ...(process.platform === "darwin" && { titleBarStyle: "hiddenInset", trafficLightPosition: buttonsAt(1) }),
  });
}

// ---- The interface ----------------------------------------------------------------------------------------------------------------

/** Before the app is ready. */
export function registerInterfaceScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: INTERFACE.scheme, privileges: { standard: true, secure: true } }]);
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json", ".map": "application/json",
};
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Serves the files the folder holds now, and nothing else. */
function serveInterface(folder: string) {
  const files = new Map<string, string>(readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => [`/${name.split(path.sep).join("/")}`, path.join(folder, name)] as const)
    .filter(([, file]) => statSync(file).isFile()));
  protocol.handle(INTERFACE.scheme, async (request) => {
    const url = new URL(request.url);
    const file = url.host === "ui" ? files.get(url.pathname) : undefined;
    if (!file) return new Response(null, { status: 404 });
    return new Response(await readFile(file), {
      headers: {
        "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
        "Content-Security-Policy": POLICY,
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}

function refuseAll(ses: Session) {
  ses.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  ses.setPermissionCheckHandler(() => false);
}

export function interfaceView(folder: string, preload: string): WebContentsView {
  serveInterface(folder);
  refuseAll(session.defaultSession);
  const view = new WebContentsView({ webPreferences: { ...SAFE, preload } });
  const { webContents } = view;
  webContents.on("will-navigate", (event) => event.preventDefault());
  webContents.on("will-frame-navigate", (event) => event.preventDefault());
  webContents.on("will-redirect", (event) => event.preventDefault());
  webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  void webContents.loadURL(INTERFACE.url);
  return view;
}

// ---- The person's app -------------------------------------------------------------------------------------------------------------

const appSessions = new WeakSet<Session>();
/** What the person has said, for as long as Studio is open. */
const answers = new Map<string, Promise<boolean>>();
const granted = new Set<string>();

/** A certificate made on this computer is one no one else signed. */
export function acceptOwnCertificates() {
  app.on("certificate-error", (event, contents, url, _error, _certificate, accept) => {
    if (!appSessions.has(contents.session) || !onThisComputer(url)) return accept(false);
    event.preventDefault();
    accept(true);
  });
}

/** `who` is one project's app at one address. Another project at the same address asks again. */
function askPerson(window: BaseWindow, who: string, needs: Need[]): Promise<boolean> {
  const key = `${who} ${needs.join(" ")}`;
  let answer = answers.get(key);
  if (!answer) {
    answer = dialog.showMessageBox(window, { type: "question", message: question(needs), buttons: ["Don’t allow", "Allow"], defaultId: 0, cancelId: 0 })
      .then(({ response }) => {
        if (response === 1) needs.forEach((need) => granted.add(`${who} ${need}`));
        return response === 1;
      });
    answers.set(key, answer);
  }
  return answer;
}

function permissions(ses: Session, window: BaseWindow, partition: string, own: () => string | null) {
  const who = (address: string) => `${partition} ${new URL(address).origin}`;
  ses.setPermissionRequestHandler((_contents, permission, answer, details) => {
    const address = own();
    const needs = appPermission(permission, "mediaTypes" in details ? details.mediaTypes : []);
    if (!address || !needs || !sameOrigin(details.requestingUrl, address)) return answer(false);
    if (!needs.length) return answer(true);
    void askPerson(window, who(address), needs).then(answer, () => answer(false));
  });
  ses.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => {
    const address = own();
    const needs = appPermission(permission, details.mediaType ? [details.mediaType] : []);
    return Boolean(address && needs && sameOrigin(requestingOrigin, address) && needs.every((need) => granted.has(`${who(address)} ${need}`)));
  });
}

export type AppView = {
  contents: WebContents;
  ready(): Promise<void>;
  show(address: string): Promise<void>;
  reload(): void;
  closeWindows(): void;
  listen(events: { unloaded(): void; crashed(): void }): void;
  destroy(): void;
};

export function appView(window: BaseWindow, project: string, added: (contents: WebContents) => void): { view: WebContentsView } & AppView {
  const partition = `persist:${project}`;
  const ses = session.fromPartition(partition);
  let own: string | null = null;
  let destroying = false;
  let events = { unloaded: () => {}, crashed: () => {} };
  const popups = new Set<BrowserWindow>();
  appSessions.add(ses);
  permissions(ses, window, partition, () => own);
  // Hidden behind the canvas, the engine still has to get answers and pictures from it.
  const view = new WebContentsView({ webPreferences: { ...SAFE, partition, backgroundThrottling: false } });
  const contents = view.webContents;

  const guard = (page: WebContents) => {
    const mayOpen = oncePerClick(page);
    const openOutside = outsideFor(mayOpen);
    page.on("will-navigate", (event) => {
      if (appMayVisit(event.url)) return;
      event.preventDefault();
      openOutside(event.url);
    });
    page.on("will-redirect", (event) => { if (event.isMainFrame && !appMayVisit(event.url)) event.preventDefault(); });
    page.setWindowOpenHandler((details) => {
      const opens = appOpens(details, own);
      if (opens === "outside") openOutside(details.url);
      if (opens !== "window" || !mayOpen()) return { action: "deny" };
      return popupFor(window, partition, details.url, (popup) => {
        popups.add(popup);
        popup.on("closed", () => popups.delete(popup));
        guard(popup.webContents);
        added(popup.webContents);
      });
    });
    // Electron keeps the page without a word unless someone asks.
    page.on("will-prevent-unload", (event) => {
      const leave = dialog.showMessageBoxSync(window, {
        type: "question", message: "Leave this page?", detail: "Changes you made may not be saved.", buttons: ["Stay", "Leave"], defaultId: 0, cancelId: 0,
      });
      if (leave === 1) event.preventDefault();
    });
  };
  guard(contents);

  contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
    // -3 is a load that something else replaced.
    if (isMainFrame && code !== -3) events.unloaded();
  });
  const gone = () => {
    if (destroying) return;
    destroying = true;
    events.crashed();
  };
  contents.on("render-process-gone", gone);
  contents.on("destroyed", gone);
  window.contentView.addChildView(view);

  return {
    view,
    contents,
    ready: () => contents.loadURL("about:blank"),
    show(address) {
      own = address;
      const loaded = contents.loadURL(address).catch((error: { errno?: number }) => {
        // -3 is a load that something else replaced, such as a redirect by the page itself.
        if (error.errno !== -3) throw error;
      });
      return Promise.race([loaded, new Promise<void>((resolve) => setTimeout(resolve, SHOWN_AFTER))]);
    },
    reload: () => contents.reload(),
    closeWindows: () => popups.forEach((popup) => popup.destroy()),
    listen: (next) => { events = next; },
    destroy() {
      destroying = true;
      popups.forEach((popup) => popup.destroy());
      if (!window.isDestroyed()) window.contentView.removeChildView(view);
      if (!contents.isDestroyed()) contents.close();
    },
  };
}

// ---- Studio's canvas --------------------------------------------------------------------------------------------------------------

export function canvasView(window: BaseWindow, studio: string[]): WebContentsView {
  const partition = "persist:studio";
  const ses = session.fromPartition(partition);
  const copies = (permission: string, address: string) => permission === "clipboard-sanitized-write" && studio.some((origin) => sameOrigin(address, origin));
  ses.setPermissionRequestHandler((_contents, permission, answer, details) => answer(copies(permission, details.requestingUrl)));
  ses.setPermissionCheckHandler((_contents, permission, requestingOrigin) => copies(permission, requestingOrigin));

  const guard = (page: WebContents, mayVisit: (address: string, studio: string[]) => boolean) => {
    const mayOpen = oncePerClick(page);
    const openOutside = outsideFor(mayOpen);
    page.on("will-navigate", (event) => {
      if (mayVisit(event.url, studio)) return;
      event.preventDefault();
      openOutside(event.url);
    });
    page.on("will-redirect", (event) => { if (event.isMainFrame && !mayVisit(event.url, studio)) event.preventDefault(); });
    page.setWindowOpenHandler(({ url }) => {
      if (!canvasOpens(url)) {
        openOutside(url);
        return { action: "deny" };
      }
      return mayOpen() ? popupFor(window, partition, url, (popup) => guard(popup.webContents, canvasPopupMayVisit)) : { action: "deny" };
    });
  };
  const view = new WebContentsView({ webPreferences: { ...SAFE, partition } });
  guard(view.webContents, canvasMayVisit);
  window.contentView.addChildView(view);
  void view.webContents.loadURL(studio[0]!).catch(() => undefined);
  return view;
}
