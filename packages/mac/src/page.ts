/** The person’s own app in Electron, as the engine sees it. It speaks the DevTools protocol through the view itself, so no port is opened. */
import { EventEmitter } from "node:events";
import { request } from "node:https";
import { BrowserWindow, type WebContents } from "electron";
import { onThisComputer, type AppPage, type AppRequest, type AppSession, type AppWindow } from "../../connect/src/ideas";

type Response = { ok(): boolean; text(): Promise<string> };

/** A view that was taken out of its window is never drawn, so its picture never comes. */
const PICTURE_WAIT = 10_000;

/** A dev server often signs its own certificate. Only this computer’s own addresses are taken at their word. */
function readOwn(url: URL, cookie: string, timeout: number): Promise<Response> {
  return new Promise((resolve, reject) => {
    const { hostname } = url;
    request(url, {
      rejectUnauthorized: false,
      signal: AbortSignal.timeout(timeout),
      headers: { host: url.host, ...(cookie ? { cookie } : {}) },
      // Not every computer can look up names that end in .localhost.
      ...(hostname.endsWith(".localhost") ? { hostname: "localhost", servername: hostname } : {}),
    }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (part: Buffer) => parts.push(part));
      res.on("error", reject);
      res.on("end", () => resolve({ ok: () => res.statusCode! >= 200 && res.statusCode! < 300, text: async () => Buffer.concat(parts).toString("utf8") }));
    }).on("error", reject).end();
  });
}

/** What this reads of a DevTools event. */
type Heard = {
  requestId?: string; type?: string; redirectResponse?: object;
  exceptionDetails?: { text: string; exception?: { description?: string; value?: unknown } };
};

class ViewPage extends EventEmitter implements AppPage {
  /** Commands that nothing will answer if the page goes. */
  private readonly waiting = new Set<(error: Error) => void>();
  private readonly loading = new Map<string, AppRequest>();
  private readonly binding = new EventEmitter();
  private readonly undo: Array<() => void> = [];
  /** Why no command can be answered now, if none can. */
  private broken = "";
  private dropped = false;

  constructor(private readonly contents: WebContents, private readonly opened: boolean) {
    super();
    const inspector = contents.debugger;
    if (!inspector.isAttached()) inspector.attach("1.3");
    const heard = (_: unknown, method: string, params: Heard) => this.hear(method, params);
    const detached = () => this.fail("Studio lost its hold on the page.");
    let lost = false;
    const crashed = () => { lost = true; this.fail("The page stopped working."); };
    const loadsAgain = () => {
      if (!inspector.isAttached()) return;
      this.broken = "";
      if (!lost) return;
      lost = false;
      // The process that follows a crashed one no longer reports its requests until asked again.
      void this.command("Network.disable").then(() => this.command("Network.enable")).catch(() => undefined);
    };
    const destroyed = () => this.drop();
    inspector.on("message", heard).on("detach", detached);
    contents.on("render-process-gone", crashed).on("did-start-loading", loadsAgain).once("destroyed", destroyed);
    this.undo.push(() => {
      inspector.off("message", heard).off("detach", detached);
      contents.off("render-process-gone", crashed).off("did-start-loading", loadsAgain).off("destroyed", destroyed);
      if (inspector.isAttached()) inspector.detach();
    });
  }

  async session(): Promise<AppSession> {
    // Until it has loaded something there is nothing to answer. A window the app opened answers at once, and is about to load its own page.
    if (!this.opened && !this.contents.getURL() && !this.contents.isLoading()) await this.contents.loadURL("about:blank");
    await Promise.all([this.command("Network.enable"), this.command("Runtime.enable")]);
    return {
      send: (method, params) => this.command(method, params),
      on: (event, listener) => this.binding.on(event, listener),
    };
  }

  private command(method: string, params?: object) {
    return new Promise<Awaited<ReturnType<WebContents["debugger"]["sendCommand"]>>>((resolve, reject) => {
      if (this.dropped || this.broken) return reject(new Error(this.broken || "The page is closed."));
      const late = method === "Page.captureScreenshot" ? setTimeout(() => reject(new Error("The page isn’t being drawn.")), PICTURE_WAIT) : undefined;
      this.waiting.add(reject);
      this.contents.debugger.sendCommand(method, params).then(resolve, reject).finally(() => {
        clearTimeout(late);
        this.waiting.delete(reject);
      });
    });
  }

  private fail(why: string) {
    this.broken = why;
    this.waiting.forEach((reject) => reject(new Error(why)));
    this.waiting.clear();
  }

  private hear(method: string, params: Heard) {
    const { requestId = "", exceptionDetails } = params;
    const sent = this.loading.get(requestId);
    switch (method) {
      case "Runtime.bindingCalled": return void this.binding.emit(method, params);
      case "Runtime.exceptionThrown": {
        const { exception, text } = exceptionDetails!;
        const said = String(exception?.description ?? exception?.value ?? text).split("\n    at ")[0]!;
        return void this.emit("pageerror", new Error(said.replace(/^\w*(Error|Exception): /, "")));
      }
      case "Network.requestWillBeSent": {
        // A redirect goes on under the same number.
        if (sent && params.redirectResponse) this.emit("requestfinished", sent);
        const type = (params.type ?? "other").toLowerCase();
        const next: AppRequest = { resourceType: () => type };
        this.loading.set(requestId, next);
        return void this.emit("request", next);
      }
      case "Network.loadingFinished":
      case "Network.loadingFailed":
        if (this.loading.delete(requestId)) this.emit(method === "Network.loadingFinished" ? "requestfinished" : "requestfailed", sent);
    }
  }

  /** The page that is showing, not one that is still on its way. */
  url() { return this.contents.isDestroyed() ? "" : this.contents.getURL(); }

  async bringToFront() {
    BrowserWindow.fromWebContents(this.contents)?.show();
    this.contents.focus();
  }

  reload() {
    return new Promise<void>((resolve, reject) => {
      const settle = (error?: Error) => {
        clearTimeout(timer);
        this.contents.off("did-stop-loading", loaded);
        this.off("close", closed);
        if (error) reject(error);
        else resolve();
      };
      const loaded = () => settle();
      const closed = () => settle(new Error("The page is closed."));
      const timer = setTimeout(() => settle(new Error("The page didn’t load again.")), 30_000);
      this.on("close", closed);
      this.contents.once("did-stop-loading", loaded);
      this.contents.reload();
    });
  }

  async evaluate<R>(work: () => R): Promise<R> {
    const { result, exceptionDetails } = await this.command("Runtime.evaluate", { expression: `(${work})()`, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  readonly request: AppPage["request"] = {
    get: async (address, { timeout }) => {
      const url = new URL(address);
      const { session } = this.contents;
      if (url.protocol === "https:" && onThisComputer(url.hostname)) {
        const cookies = await session.cookies.get({ url: address });
        return readOwn(url, cookies.map(({ name, value }) => `${name}=${value}`).join("; "), timeout);
      }
      // No redirect is followed. One is an answer that isn’t the file.
      const response = await session.fetch(address, { redirect: "error", credentials: "include", signal: AbortSignal.timeout(timeout) });
      return { ok: () => response.ok, text: () => response.text() };
    },
  };

  drop() {
    if (this.dropped) return;
    this.dropped = true;
    this.fail("The page is closed.");
    this.emit("close");
    if (!this.contents.isDestroyed()) this.undo.forEach((undo) => undo());
    this.removeAllListeners();
    this.binding.removeAllListeners();
    this.loading.clear();
  }
}

/** The window that holds the person’s app, starting with the view it loads in. */
export function appWindow({ first }: { first: WebContents }): AppWindow & {
  /** A window the app itself opened, such as one to sign in. */
  add(contents: WebContents): void;
  /** The window is going away. The engine puts everything back. */
  end(): void;
} {
  const events = new EventEmitter();
  const pages = new Map<WebContents, ViewPage>();
  let ended = false;
  const show = (contents: WebContents, opened: boolean) => {
    if (ended || contents.isDestroyed() || pages.has(contents)) return;
    const page = new ViewPage(contents, opened);
    pages.set(contents, page);
    page.on("close", () => pages.delete(contents));
    events.emit("page", page);
  };
  const end = () => {
    if (ended) return;
    ended = true;
    [...pages.values()].forEach((page) => page.drop());
    events.emit("close");
    events.removeAllListeners();
  };
  show(first, false);
  return {
    add: (contents) => show(contents, true),
    end,
    pages: () => [...pages.values()],
    on: (event: "page" | "close", listener: (page: AppPage) => void) => events.on(event, listener),
    newCDPSession: async (page) => {
      const own = [...pages.values()].find((each) => each === page);
      if (!own) throw new Error("The page is closed.");
      return own.session();
    },
    // Like a browser, it closes a moment later, after everyone has heard that the last page went.
    close: async () => { await null; end(); },
  };
}
