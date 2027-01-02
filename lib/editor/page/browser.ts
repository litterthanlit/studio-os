// What an app expects of the browser, and a page written into a sealed frame doesn't have: an address of its own, the
// pages it came from, a window it can fill, and somewhere to remember small things. None of it leaves the page.
import type { Around } from "./protocol";

/** Nothing is asked of it. It reads like the address a project has while someone works on it. */
const HOST = "http://localhost:3000";
/** Names a window has for itself. An app that looks whether another page holds it finds that none does. */
const SELF = new Set<PropertyKey>(["window", "self", "globalThis", "frames", "parent", "top"]);
/** These belong to the language, so they work wherever they are called from. */
const PLAIN = new Set(["Proxy", "eval", "isFinite", "isNaN", "parseFloat", "parseInt", "decodeURI", "decodeURIComponent", "encodeURI", "encodeURIComponent", "escape", "unescape"]);

/** What an app's code finds under the names a browser gives it. See NAMES in source/pieces.ts. */
export type Scope = readonly [window: Window, self: Window, globalThis: Window, location: Location, history: History];

const own = (value: unknown) => ({ value, writable: true, configurable: true, enumerable: true });
const without = (it: URL) => it.href.split("#")[0];

function store(): Storage {
  const kept = new Map<string, string>();
  return {
    getItem: (key) => kept.get(String(key)) ?? null, setItem: (key, value) => void kept.set(String(key), String(value)),
    removeItem: (key) => void kept.delete(String(key)), clear: () => kept.clear(), key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; },
  };
}

/** Cookies the way `document.cookie` writes and reads them. */
function jar() {
  const kept = new Map<string, string>();
  return {
    configurable: true,
    get: () => [...kept].map(([name, value]) => `${name}=${value}`).join("; "),
    set(text: string) {
      const [pair, ...rest] = String(text).split(";").map((it) => it.trim());
      const at = pair.indexOf("="), name = pair.slice(0, Math.max(at, 0));
      const over = rest.some((it) => /^max-age=(?:0|-\d+)$/i.test(it) || (/^expires=/i.test(it) && Date.parse(it.slice(8)) <= Date.now()));
      if (over) kept.delete(name);
      else kept.set(name, pair.slice(at + 1));
    },
  };
}

/** What `100vh` comes to was settled when the page was built: a laptop's height, or a phone's. In a taller window a page
 *  made to fill it would end above the edge, so that one gets the height of the window itself. It can be longer by a
 *  header. With more than that below, as under a large opening picture, the page keeps the height it is known by. */
function fill(height: number) {
  const { style } = document.documentElement;
  const drawn = document.getElementById("root") ?? document.body;
  const tall = () => drawn.getBoundingClientRect().height;
  style.removeProperty("--studio-vh");
  if (tall() >= height) return;
  style.setProperty("--studio-vh", `${height / 100}px`);
  if (tall() > height + 120) style.removeProperty("--studio-vh");
}

export function browser(at = "/") {
  const real = window;
  let url = new URL(at, HOST);
  let now = 0;
  const been: { url: URL; state: unknown }[] = [{ url, state: null }];

  const put = (next: URL, state: unknown, replace: boolean) => {
    const entry = { url: next, state: structuredClone(state) };
    if (!replace) been.splice(now += 1);
    been[now] = entry;
    url = next;
  };
  const arrive = (from: URL) => {
    real.dispatchEvent(new PopStateEvent("popstate", { state: been[now].state }));
    if (from.hash !== url.hash && without(from) === without(url)) real.dispatchEvent(new HashChangeEvent("hashchange", { oldURL: from.href, newURL: url.href }));
  };
  /** Another place on the page that is open. */
  const place = (next: URL, replace: boolean) => {
    const from = url;
    put(next, null, replace);
    setTimeout(() => {
      arrive(from);
      const id = decodeURIComponent(next.hash.slice(1));
      if (id) document.getElementById(id)?.scrollIntoView();
    });
  };
  // Going anywhere else would load a page, and this frame has none to load.
  const visit = (to: string | URL, replace = false) => {
    const next = new URL(to, url);
    if (without(next) === without(url) && next.href.includes("#")) place(next, replace || next.href === url.href);
  };
  const travel = (by = 0) => void setTimeout(() => {
    if (!by || !been[now + by]) return;
    const from = url;
    now += by;
    url = been[now].url;
    arrive(from);
  });

  const part = (key: "protocol" | "host" | "hostname" | "port" | "pathname" | "search") => ({ enumerable: true, get: () => url[key], set(value: string) {
    const next = new URL(url);
    next[key] = value;
    visit(next);
  } });
  const location: Location = Object.create(Location.prototype, {
    href: { enumerable: true, get: () => url.href, set: (to: string) => visit(to) },
    origin: { enumerable: true, get: () => url.origin },
    protocol: part("protocol"), host: part("host"), hostname: part("hostname"), port: part("port"), pathname: part("pathname"), search: part("search"),
    hash: { enumerable: true, get: () => url.hash, set(value: string) {
      const next = new URL(url);
      next.hash = value;
      if (next.hash !== url.hash) place(next, false);
    } },
    assign: own((to: string | URL) => visit(to)), replace: own((to: string | URL) => visit(to, true)), reload: own(() => {}), toString: own(() => url.href),
  });
  const write = (replace: boolean) => own((state: unknown, _title?: string, to?: string | URL | null) => {
    const next = to == null ? url : new URL(to, url);
    if (next.origin !== url.origin) throw new DOMException(`A page at ${url.origin} can't say it is at ${next.origin}.`, "SecurityError");
    put(next, state, replace);
  });
  const history: History = Object.create(History.prototype, {
    length: { enumerable: true, get: () => been.length }, state: { enumerable: true, get: () => been[now].state }, scrollRestoration: own("auto"),
    pushState: write(false), replaceState: write(true), go: own(travel), back: own(() => travel(-1)), forward: own(() => travel(1)),
  });

  // What a window can do, it only does when asked itself.
  const bound = new Map<unknown, unknown>();
  for (let from: object | null = real; from; from = Object.getPrototypeOf(from))
    for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(from)))
      if (typeof value === "function" && !Object.hasOwn(value, "prototype") && !PLAIN.has(name)) bound.set(value, value.bind(real));
  const view: Window & typeof globalThis = new Proxy(real, {
    get(_, key) {
      if (SELF.has(key)) return view;
      if (key === "location") return location;
      if (key === "history") return history;
      const value: unknown = Reflect.get(real, key);
      return typeof value === "function" ? bound.get(value) ?? value : value;
    },
    set(_, key, value) {
      if (key !== "location") return Reflect.set(real, key, value);
      visit(String(value));
      return true;
    },
  });

  real.addEventListener("message", (event: MessageEvent<Around | undefined>) => {
    if (event.source !== real.parent || event.data?.studio !== "window") return;
    event.stopImmediatePropagation();
    fill(event.data.height);
  });

  const address = { configurable: true, get: () => url.href };
  Object.defineProperties(document, { defaultView: { configurable: true, get: () => view }, URL: address, documentURI: address, baseURI: address });
  const lacks = (read: () => unknown) => {
    try {
      read();
    } catch {
      return true;
    }
  };
  // Code that only remembers a theme, or keeps the app for later, shouldn't fail because this page can't.
  if (lacks(() => document.cookie)) Object.defineProperty(document, "cookie", jar());
  for (const name of ["localStorage", "sessionStorage"] as const) if (lacks(() => real[name].length)) Object.defineProperty(real, name, { value: store() });
  if (lacks(() => navigator.serviceWorker)) {
    const never = new Promise(() => {});
    Object.defineProperty(navigator, "serviceWorker", { value: Object.assign(new EventTarget(), { controller: null, ready: never, register: () => never, getRegistration: async () => undefined, getRegistrations: async () => [], startMessages() {} }) });
  }
  return { location, scope: [view, view, view, location, history] satisfies Scope };
}
