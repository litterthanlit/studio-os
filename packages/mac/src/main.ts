/** The Mac app: one window, the person's app in it, and the wiring between the parts. */
import { existsSync } from "node:fs";
import path from "node:path";
import { app, dialog, ipcMain, powerMonitor, shell, type BaseWindow, type IpcMainEvent, type WebContentsView } from "electron";
import { agentFiles, recoverFolder, serveWindow } from "../../connect/src/look";
import { agentCommand, AGENTS, agentStep, findAgents } from "./agents";
import { findApps } from "./apps";
import { installCommand } from "./command";
import { answers, localAddresses, startApp } from "./dev-server";
import { readFolder } from "./folder";
import { fromInterface, readAsk, studioOrigins } from "./guard";
import { layout, panelHeight } from "./layout";
import { setMenu } from "./menu";
import { appWindow } from "./page";
import { Session, type Screen } from "./session";
import { ZOOMS, type Asks, type Focus, type PanelTab, type Shown } from "./shared";
import { Store } from "./store";
import { Terminal } from "./terminal";
import { acceptOwnCertificates, appView, buttonsAt, canvasView, createWindow, interfaceView, registerInterfaceScheme, type AppView } from "./window";

/** Quitting waits for the files to go back, but never longer than this. */
const QUIT_WITHIN = 6000;

// Any program on the computer could use a debugging port to drive the app.
if (app.isPackaged && ["remote-debugging-port", "remote-debugging-pipe"].some((name) => app.commandLine.hasSwitch(name))) app.exit(1);
else if (!app.requestSingleInstanceLock()) app.exit(0);
else {
  registerInterfaceScheme();
  app.on("web-contents-created", (_event, contents) => contents.on("will-attach-webview", (event) => event.preventDefault()));
  void app.whenReady().then(start);
}

function start() {
  const store = new Store(path.join(app.getPath("userData"), "studio-os.json"));
  const studio = studioOrigins(process.env.STUDIO_OS_ORIGIN, app.isPackaged);
  const window: BaseWindow = createWindow(store.kept.bounds);
  const ui = interfaceView(path.join(__dirname, "ui"), path.join(__dirname, "preload.cjs"));
  window.contentView.addChildView(ui, 0);
  acceptOwnCertificates();

  let person: (AppView & { view: WebContentsView }) | undefined;
  let canvas: WebContentsView | undefined;
  let queued = false;
  let menuShows = "";
  let ended = false;
  let ending: Promise<void> | undefined;

  const tell = (channel: string, ...args: unknown[]) => {
    if (!ui.webContents.isDestroyed()) ui.webContents.send(channel, ...args);
  };

  const zoomed = () => store.kept.zoom ?? 1;
  const inset = () => (process.platform === "darwin" && !window.isFullScreen() ? Math.round(78 / zoomed()) : 0);
  const sizeInterface = () => {
    ui.webContents.setZoomFactor(zoomed());
    if (process.platform === "darwin") window.setWindowButtonPosition(buttonsAt(zoomed()));
  };
  ui.webContents.on("did-finish-load", sizeInterface);

  const focus = (where: Focus) => {
    ui.webContents.focus();
    tell("studio:focus", where);
  };

  function shown(): Shown {
    const now = session.shown();
    const height = panelHeight(window.getContentBounds().height, now.notice, now.panel.height, zoomed());
    return { ...now, panel: { ...now.panel, height }, inset: inset(), zoom: zoomed() };
  }

  function arrange(now: Shown) {
    const { width, height } = window.getContentBounds();
    const boxes = layout({ width, height }, now);
    ui.setBounds(boxes.ui);
    if (now.place === "canvas") canvas ??= canvasView(window, studio);
    person?.view.setBounds(boxes.middle);
    person?.view.setVisible(boxes.app);
    canvas?.setBounds(boxes.middle);
    canvas?.setVisible(boxes.canvas);
  }

  function update() {
    queued = false;
    if (ended || window.isDestroyed()) return;
    const now = shown();
    // Asked before the views move, because one that gets hidden may keep the keyboard.
    const held = [person?.contents, canvas?.webContents].find((contents) => contents && !contents.isDestroyed() && contents.isFocused());
    arrange(now);
    tell("studio:shown", now);
    if (held && held !== visible()) {
      const page = visible();
      if (page) page.focus();
      else focus("middle");
    }
    const menu = { recent: store.kept.recent, open: now.app.step !== "none" };
    const key = JSON.stringify(menu);
    if (key !== menuShows) {
      menuShows = key;
      setMenu(menu, actions);
    }
  }

  function changed() {
    if (queued) return;
    queued = true;
    setImmediate(update);
  }

  function openScreen(project: string): Screen {
    const view = person = appView(window, project, (contents) => engine.add(contents));
    const engine = appWindow({ first: view.contents });
    changed();
    return {
      ...view,
      engine,
      destroy() {
        view.destroy();
        if (person === view) person = undefined;
      },
    };
  }

  const session = new Session({
    home: app.getPath("home"),
    studio: studio[0]!,
    cli: path.join(__dirname, "studio-os.cjs"),
    store,
    agents: AGENTS,
    readFolder,
    findApps,
    exists: existsSync,
    startApp,
    answers,
    createTerminal: (options) => new Terminal(options),
    findAgents,
    agentCommand,
    agentStep,
    installCommand,
    agentFiles,
    serveWindow,
    recoverFolder,
    localAddresses,
    openScreen,
    output: (tab: PanelTab, text: string | null) => tell("studio:output", tab, text),
    changed,
  });

  async function chooseFolder() {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, { title: "Open your app", buttonLabel: "Open", properties: ["openDirectory"] });
    if (!canceled && filePaths[0]) session.choose(filePaths[0]);
  }

  const asks: Asks = {
    chooseFolder: () => void chooseFolder(),
    openRecent: (folder) => session.openRecent(folder),
    forgetRecent: (folder) => session.forgetRecent(folder),
    run: () => session.run(),
    useAddress: (address) => void session.useAddress(address),
    tryAgain: () => session.tryAgain(),
    closeApp: () => void session.closeApp(),
    reload: () => session.reload(),
    goTo: (place) => session.goTo(place),
    useAgent: (agent) => session.useAgent(agent),
    lookForAgents: () => session.lookForAgents(),
    startAgent: () => session.startAgent(),
    getAgent: (agent) => void shell.openExternal(AGENTS[agent].get),
    panel: (change) => session.panel(change),
    closeNotice: () => session.closeNotice(),
    type: (tab, text) => session.type(tab, text),
    size: (tab, columns, rows) => session.size(tab, columns, rows),
    chooseApp: (folder) => session.chooseApp(folder),
    startApp: () => session.startApp(),
    skipAgent: () => session.skipAgent(),
    back: () => session.back(),
    toPage: () => { if (ui.webContents.isFocused()) visible()?.focus(); },
  };

  const visible = () => {
    const now = session.shown();
    if (now.setup) return undefined;
    if (now.place === "canvas") return canvas?.webContents;
    return now.app.step === "open" ? person?.contents : undefined;
  };

  const actions = {
    openApp: asks.chooseFolder,
    openRecent: asks.openRecent,
    closeApp: asks.closeApp,
    reload: asks.reload,
    toggleTerminal() {
      if (!session.shown().panel.open) {
        session.panel({ open: true });
        // The interface has to show the drawer before it can put the keyboard there.
        update();
        focus("drawer");
      } else focus(ui.webContents.isFocused() ? "toggle" : "drawer");
    },
    goTo: asks.goTo,
    zoom(by: -1 | 0 | 1) {
      // It goes where the keyboard is, and to the interface when that is all there is.
      const page = ui.webContents.isFocused() ? undefined : visible();
      if (page) return page.setZoomLevel(by ? page.getZoomLevel() + by * 0.5 : 0);
      const next = by ? ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, ZOOMS.indexOf(zoomed()) + by))]! : 1;
      store.change({ zoom: next });
      sizeInterface();
      update();
    },
    inspect: () => person?.contents.openDevTools({ mode: "detach" }),
    guide: () => void shell.openExternal("https://studio-os.io"),
  };

  /** Only the interface's own page, in its own view, may ask for anything. */
  const fromUi = (event: IpcMainEvent) => event.sender === ui.webContents && event.senderFrame !== null &&
    event.senderFrame === ui.webContents.mainFrame && fromInterface(event.senderFrame.url);

  ipcMain.on("studio:ask", (event, name: unknown, args: unknown) => {
    if (fromUi(event)) readAsk(name, args)?.(asks);
  });
  ipcMain.on("studio:ready", (event) => {
    if (!fromUi(event)) return;
    tell("studio:shown", shown());
    for (const { tab, text } of session.held()) {
      tell("studio:output", tab, null);
      if (text) tell("studio:output", tab, text);
    }
  });

  const remember = () => {
    if (!window.isFullScreen() && !window.isMinimized()) store.change({ bounds: window.getNormalBounds() });
  };
  window.on("resize", () => { update(); remember(); });
  window.on("move", remember);
  window.on("enter-full-screen", changed);
  window.on("leave-full-screen", changed);

  // ---- Endings --------------------------------------------------------------------------------------------------------------------

  function quit() {
    ending ??= (async () => {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([session.quit(), new Promise((resolve) => { timer = setTimeout(resolve, QUIT_WITHIN); })]).catch(() => undefined);
      clearTimeout(timer);
      ended = true;
      app.quit();
    })();
  }
  app.on("before-quit", (event) => {
    if (ended) return;
    event.preventDefault();
    quit();
  });
  window.on("close", (event) => {
    if (ended) return;
    event.preventDefault();
    app.quit();
  });
  // macOS and Linux hand the event over, though the types don't say so.
  powerMonitor.on("shutdown", (...args: unknown[]) => {
    const [event] = args;
    if (event instanceof Object && "preventDefault" in event && typeof event.preventDefault === "function") event.preventDefault();
    app.quit();
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => app.quit());
  process.on("exit", () => session.stopNow());
  ui.webContents.on("render-process-gone", () => app.quit());
  const comeBack = () => {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  };
  app.on("second-instance", comeBack);
  // A click on the Dock icon.
  app.on("activate", comeBack);
  app.on("window-all-closed", () => app.quit());

  session.wake();
  update();
}
