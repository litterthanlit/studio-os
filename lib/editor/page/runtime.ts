// Runs in the component's page, before its first script. It draws edits over the running component and says where
// things are. It never reads or writes the project, and it reaches nothing but the editor that opened it.
import type { Style } from "../style";
import { arrivals } from "./arrivals";
import { browser } from "./browser";
import { pieces } from "./pieces";
import { AT, PROTOCOL, type Box, type FromPage, type Mark, type PageLink, type Room, type Shown, type Spot, type ToPage } from "./protocol";
import { windowHeight } from "./window";

const PART = "data-studio-part";
const USE = "data-studio-use";
/** Set by Studio, for a component that doesn't pass on what it is given where it is used. */
const LENT = "data-studio-lent";
const FORCE = "data-studio-force";
/** What a scan compares. Enough to see any edit, and anything an edit pushes around. */
const LOOKS = ["display", "flex-direction", "flex-wrap", "align-items", "justify-content", "row-gap", "column-gap", "grid-template-columns", "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "text-align", "text-transform", "text-decoration-line", "color", "background-color", "background-image", "opacity", "box-shadow", "filter", "transform", "mix-blend-mode", "overflow-x", "overflow-y", "object-fit", "outline-width", "outline-color",
  ...["top", "right", "bottom", "left"].flatMap((side) => [`padding-${side}`, `margin-${side}`, `border-${side}-width`, `border-${side}-color`]),
  ...["top-left", "top-right", "bottom-right", "bottom-left"].map((corner) => `border-${corner}-radius`),
  "width", "height", "min-width", "min-height", "max-width", "max-height", "aspect-ratio", "flex-grow", "flex-shrink"];
const MOST = 1500;
/** A page that wants more than this has most likely grown with its frame. */
const TALLEST = 20_000;
const PSEUDO = { hover: ":hover", active: ":active", focus: ":focus-visible" };

/** What a build says about the page it made. */
export type Made = {
  /** It is the app's own page, which fills a window. A part of one is as tall as what it draws. */
  whole?: boolean;
  /** The app's public files that go with it, by address. */
  files?: Record<string, string>;
  /** What isn't the way a browser would show it. */
  notes?: string[];
};
export function start(hosted = false, { whole = false, files = {}, notes = [] }: Made = {}) {
  if (notes.length) addEventListener("DOMContentLoaded", () => {
    const note = document.createElement("div");
    note.setAttribute("role", "status");
    note.style.cssText = "position:fixed;bottom:8px;right:8px;z-index:2147483646;pointer-events:none;padding:6px 10px;border-radius:6px;background:#252525;color:white;font:12px/1.4 system-ui";
    note.textContent = notes.join(" ");
    document.body.append(note);
  }, { once: true });
  let port: MessagePort | undefined;
  let shown: Shown[] = [];
  let live = false;
  let seq = 0;
  let selected: Spot | null = null;
  let last = "";
  let watched: string[] = [];
  let where = "";
  let size = "";
  const say = (message: FromPage) => port?.postMessage(message);
  /** The page kept growing with its frame, so its app hears of a window that stays as it is. */
  let steady = false;
  /** How tall the page's own window is. It is a laptop's or a phone's, unless the page fills the taller one it is in. */
  let filled = 0;
  const tall = () => filled || windowHeight(window.innerWidth);
  const { location, scope } = browser(document.documentElement.getAttribute(AT) ?? undefined, () => steady ? tall() : innerHeight);
  window.addEventListener("message", (event: MessageEvent<Room | undefined>) => {
    if (event.source !== window.parent || event.data?.studio !== "window") return;
    event.stopImmediatePropagation();
    fill(event.data.height);
  });
  const asWritten = arrivals(files, location);
  const code = pieces(scope, (names) => say({ type: "later", names }));
  Object.defineProperty(globalThis, "__studio", { value: Object.freeze({ ...code.page, location, scope }) });
  let stopped = false;
  let notice: HTMLElement | undefined;
  let emptySince = 0;
  const failed = "Studio couldn’t show this. Its code stopped, probably because it needs something that only runs on your own site. Try one of its parts, or check the values you gave it.";
  const empty = "This component drew nothing. Try different values or open a visible client component.";

  /** A first heading's margin falls outside the box that holds it, and pushes the whole page down by as much. Only in a
   *  plain body: one that centers what it holds would grow with its window. */
  function above(drawn: DOMRect) {
    const body = getComputedStyle(document.body);
    return body.display === "block" ? Math.max(0, Math.ceil(drawn.top + window.scrollY - parseFloat(body.paddingTop))) : 0;
  }

  let width = 0;
  const fitted = document.createElement("style");
  /** An app that counts the height of its <html> from the window means one of a normal height, and not this frame. */
  function fit() {
    if (!whole || width === window.innerWidth) return;
    width = window.innerWidth;
    fitted.textContent = "";
    const html = document.documentElement, height = tall();
    // What isn't drawn says what it was asked to be, and not how tall that is here.
    const probe = html.appendChild(document.createElement("i"));
    probe.style.cssText = "display:none;height:inherit;min-height:inherit";
    const style = getComputedStyle(probe), wants = { height: style.height, "min-height": style.minHeight };
    probe.remove();
    const heights = Object.entries(wants).flatMap(([property, asked]) => {
      const now = asked.replace(/^(?:stretch|-(?:webkit|moz)-[\w-]*available)$/, "100%").replace(/([\d.]+)%/g, (_, share) => `${height * share / 100}px`);
      return now === asked ? [] : [`${property}:${now}!important`];
    });
    // Nothing is cut off when the body is what scrolls.
    const scrolls = [html, document.body].every((it) => /auto|scroll/.test(getComputedStyle(it).overflowY));
    fitted.textContent = `:root{${heights.join(";")}}${scrolls ? "body{overflow:visible!important}" : ""}`;
  }

  /** How far a browser would scroll this page, which is at least its window. */
  function length() {
    const html = document.documentElement, { body } = document;
    const cut = [html, body].some((it) => /hidden|clip/.test(getComputedStyle(it).overflowY));
    const end = Math.max(html.getBoundingClientRect().bottom, cut ? 0 : body.getBoundingClientRect().top + body.clientTop + body.scrollHeight);
    return Math.max(windowHeight(window.innerWidth), Math.ceil(end + window.scrollY));
  }

  /** An app can need a moment before it draws something. */
  const starting = () => !stopped && performance.now() - (emptySince ||= performance.now()) < 800;

  /** In a taller window than a laptop's, a page made to fill its window would end above the edge. So that one gets the
   *  height of the window itself. It can be longer by a header. With more than that below, as under a large opening
   *  picture, the page keeps the height it is known by. */
  function fill(height: number) {
    const count = (from: number) => {
      const { style } = document.documentElement;
      filled = from;
      if (from) style.setProperty("--studio-vh", `${from / 100}px`);
      else style.removeProperty("--studio-vh");
      width = 0;
      fit();
    };
    count(0);
    if (length() >= height) return;
    count(height);
    if (length() > height + 120) count(0);
  }

  // An error may arrive before the MessagePort, or a component can return
  // null without an error. Leave the explanation visible until content appears.
  // While the app is starting there is nothing to measure yet.
  function heightOf(drawn: HTMLElement) {
    const box = drawn.getBoundingClientRect();
    const height = Math.ceil(box.height);
    if (!hosted) return !height && starting() ? undefined : whole ? length() : height + above(box);
    // A fixed dialog has a zero-height parent. Collapsing its viewport would
    // hide the dialog, even though React mounted it successfully.
    const visible = (el: Element) => {
      const box = el.getBoundingClientRect();
      return box.width && box.height && getComputedStyle(el).visibility !== "hidden";
    };
    // A global min-height rule on #root is not evidence that React rendered.
    // A client wrapper can return its children as a bare string. Check
    // actual text boxes so whitespace and an empty styled root still fail.
    const content = (whole || height) && ([...drawn.children].some(visible) || [...drawn.childNodes].some(node => {
      if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim() || !visible(whole ? document.body : drawn)) return false;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      return box.width && box.height;
    }));
    if (content || [...document.querySelectorAll("[" + PART + "],[" + USE + "]")].some(visible)) {
      emptySince = 0;
      if (notice) {
        notice.remove();
        notice = undefined;
        say({ type: "problem", message: "" });
      }
      if (whole) return length();
      if (!height || height === window.innerHeight) return window.innerHeight;
      // The root's box excludes the spacing supplied by a global body rule.
      // Using body.scrollHeight here would pin the artboard at its old height
      // for apps styled with min-height: 100vh. Don't add the padding to a
      // viewport-sized component on every resize either.
      const body = getComputedStyle(document.body);
      return height + above(box) + Math.ceil(parseFloat(body.paddingTop) + parseFloat(body.paddingBottom));
    }
    if (!stopped && code.wanted().length) return window.innerHeight;
    if (starting()) return;
    if (!notice) {
      notice = document.createElement("p");
      notice.setAttribute("role", "alert");
      notice.style.cssText = "display:block;position:fixed;inset:0 0 auto;z-index:2147483647;margin:0;padding:24px;color:#262626;background:white;font:16px/1.5 system-ui";
      document.body.append(notice);
    }
    if (notice.textContent !== (stopped ? failed : empty)) {
      notice.textContent = stopped ? failed : empty;
      say({ type: "problem", message: notice.textContent, blank: true });
    }
    return Math.ceil(notice.getBoundingClientRect().height);
  }

  /* Light and dark */

  let theme: "light" | "dark" | undefined;
  const SCHEME = /\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/gi;
  const themed = (query: string) => (theme ? query.replace(SCHEME, (_, s: string) => (s.toLowerCase() === theme ? "(min-width: 0px)" : "(max-width: 0px)")) : query);
  const asks = window.matchMedia.bind(window);
  const listening: (() => void)[] = [];
  // Code that asks which theme it's in, and waits to hear of a change, gets both without a reload.
  window.matchMedia = (query: string) => {
    const real = asks(query);
    if (!/prefers-color-scheme/i.test(query)) return real;
    const list = Object.assign(new EventTarget(), {
      media: real.media, onchange: null as ((e: Event) => void) | null,
      addListener(hear: EventListener | null) { list.addEventListener("change", hear); },
      removeListener(hear: EventListener | null) { list.removeEventListener("change", hear); },
    });
    const matches = () => asks(themed(query)).matches;
    Object.defineProperty(list, "matches", { get: matches });
    let was = matches();
    const check = () => {
      if (matches() === was) return;
      was = !was;
      const event = Object.assign(new Event("change"), { matches: was, media: real.media });
      list.onchange?.(event);
      list.dispatchEvent(event);
    };
    listening.push(check);
    real.addEventListener("change", check);
    return list as unknown as MediaQueryList;
  };
  const written = new WeakMap<CSSRule, string>();
  function scheme(rules: CSSRuleList) {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule && (written.has(rule) || /prefers-color-scheme/i.test(rule.media.mediaText))) {
        if (!written.has(rule)) written.set(rule, rule.media.mediaText);
        const next = themed(written.get(rule)!);
        if (rule.media.mediaText !== next) rule.media.mediaText = next;
      }
      const inner = (rule as CSSGroupingRule).cssRules;
      if (inner?.length) scheme(inner);
    }
  }
  const paint = () => {
    for (const s of document.styleSheets) if (s.ownerNode !== sheet && s.ownerNode !== forced) scheme(s.cssRules);
  };
  // Styles an app adds while it runs follow the theme too.
  const added = new MutationObserver(paint);
  function dress(next: "light" | "dark") {
    theme = next;
    const root = document.documentElement;
    root.style.colorScheme = next;
    // The two ways an app without a media query usually hangs its dark styles.
    root.classList.toggle("dark", next === "dark");
    root.dataset.theme = next;
    paint();
    added.observe(document.head, { childList: true });
    for (const check of listening) check();
    forced.textContent = "";
    force(holding);
    look();
  }

  const sheet = document.createElement("style");
  const forced = document.createElement("style");
  const quote = (id: string) => `"${id.replace(/["\\]/g, "\\$&")}"`;
  const selector = (part: string) => `:is([${PART}=${quote(part)}],[${USE}=${quote(part)}],[${LENT}=${quote(part)}])`;
  const every = (part: string) => [...document.querySelectorAll<HTMLElement>(selector(part))];

  /** React remembers which use drew an element, also when the element itself doesn't say. */
  let grown = true;
  function lend() {
    // Only after the page itself changed. An edit adds no elements, and this reads all of them.
    if (!grown) return;
    grown = false;
    type Fiber = { type: unknown; memoizedProps?: Record<string, unknown> | null; return?: Fiber | null };
    const home = (id: string) => id.split(".").slice(0, -2).join(".");
    for (const e of document.querySelectorAll(`[${PART}]:not([${USE}],[${LENT}])`)) {
      const key = Object.keys(e).find((k) => k.startsWith("__reactFiber$"));
      let at = key ? (e as unknown as Record<string, Fiber>)[key].return : undefined;
      for (; at && typeof at.type !== "string"; at = at.return) {
        const use = at.memoizedProps?.[USE];
        if (typeof use !== "string") continue;
        // What is handed in as children is written next to the use. It isn't drawn by the component.
        if (home(use) !== home(e.getAttribute(PART)!)) e.setAttribute(LENT, use);
        break;
      }
    }
  }

  let previous: { target: string; body: string }[] = [];
  function draw() {
    const rule = (target: string, css: Record<string, string>, more = "") => ({
      target, body: Object.entries(css).map(([k, v]) => `${k}:${v}!important`).join(";") + more,
    });
    // Where a component is used says more than how it is made, so those rules come last.
    const uses = shown.length > 1 ? new Set([...document.querySelectorAll(`[${USE}]`)].map(el => el.getAttribute(USE))) : null;
    const order = uses ? [...shown].sort((a, b) => Number(uses.has(a.part)) - Number(uses.has(b.part))) : shown;
    const rules = order.flatMap(({ part, css, states }) => [
      rule(selector(part), css, live ? ";transition:none!important" : ""),
      ...states.map(([state, own]) => rule(`${selector(part)}:is(${PSEUDO[state]},[${FORCE}~="${state}"])`, own)),
    ]);
    // Replacing a layer invalidates layout across the entire page. For a scrub,
    // change only the affected declarations, preserving priority, order and copies.
    const layer = (sheet.sheet?.cssRules[0] as CSSGroupingRule | undefined)?.cssRules;
    if (layer && layer.length === rules.length && rules.every(({ target }, i) =>
      previous[i]?.target === target && layer[i] instanceof CSSStyleRule)) {
      rules.forEach(({ body }, i) => {
        if (previous[i].body !== body) (layer[i] as CSSStyleRule).style.cssText = body;
      });
    } else {
      // An important rule in the first layer beats the app's own important ones.
      sheet.textContent = `@layer studio{${rules.map(({ target, body }) => `${target}{${body}}`).join("\n")}}`;
    }
    previous = rules;
    write();
  }

  /* Words */

  const originals = new Map<Text, string>();
  const watch = new MutationObserver(() => {
    grown = true;
    write();
    look();
  });
  function write() {
    if (watch.takeRecords().length) grown = true;
    lend();
    const wanted = new Map(shown.flatMap((s) => (s.text === undefined ? [] : every(s.part).flatMap((e) => (words(e) ? [[words(e)!, s.text!] as const] : [])))));
    watch.disconnect();
    for (const [node, was] of originals) if (!wanted.has(node)) {
      node.data = was;
      originals.delete(node);
    }
    for (const [node, text] of wanted) {
      if (!originals.has(node)) originals.set(node, node.data);
      if (node.data !== text) node.data = text;
    }
    if (document.body) watch.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open"] });
  }
  /** The one run of words an element holds itself, or that the only thing inside it holds. */
  function words(element: Element): Text | undefined {
    const own = [...element.childNodes].filter((n): n is Text => n.nodeType === 3 && !!(n as Text).data.trim());
    if (own.length) return own.length === 1 ? own[0] : undefined;
    const inside = [...element.children].map(words).filter((w) => w);
    return inside.length === 1 ? inside[0] : undefined;
  }

  /* Where things are */

  const boxOf = (element: Element): Box => {
    const r = element.getBoundingClientRect();
    return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height };
  };
  // An invisible element can still occupy space. Check opacity through its ancestors, too.
  const visible = (e: Element) => e.checkVisibility?.({ opacityProperty: true, visibilityProperty: true });
  function at(x: number, y: number) {
    const path: (Spot & { box: Box; lent?: true; says?: true })[] = [];
    const under = document.elementsFromPoint(x - scrollX, y - scrollY)[0];
    for (let e: Element | null = under ?? null; e; e = e.parentElement)
      for (const name of [PART, USE, LENT]) {
        const part = e.getAttribute(name);
        if (part) path.push({ part, copy: every(part).indexOf(e as HTMLElement), box: boxOf(e), ...(name === LENT ? { lent: true as const } : {}),
          ...([...e.childNodes].some((n) => n.nodeType === 3 && (n as Text).data.trim()) ? { says: true as const } : {}) });
      }
    return path;
  }

  const number = (value: string) => Math.round(parseFloat(value) * 100) / 100 || 0;
  /** `rgb(1, 2, 3)` as a person writes it. A color in another space stays as the browser says it. */
  function color(value: string) {
    const m = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(value);
    if (!m) return value;
    if (m[4] !== undefined && +m[4] === 0) return undefined;
    return `#${[m[1], m[2], m[3], ...(m[4] ? [String(+m[4] * 255)] : [])].map((n) => Math.round(+n).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
  }
  function measure(e: HTMLElement): Style {
    const c = getComputedStyle(e);
    const parent = e.parentElement && getComputedStyle(e.parentElement);
    const room = e.parentElement && parent ? e.parentElement.clientWidth - parseFloat(parent.paddingLeft) - parseFloat(parent.paddingRight) : 0;
    const flex = /flex$/.test(c.display), grid = /grid$/.test(c.display);
    // A gap can be a share of the room inside. It is shown, and pulled, as the pixels it comes to.
    const gap = (value: string, room: number) => {
      const m = /^(?:calc\()?([\d.-]+)%(?: ([+-]) ([\d.]+)px\))?$/.exec(value);
      return m ? number(String((+m[1] / 100) * room + +`${m[2] ?? "+"}${m[3] ?? 0}`)) : number(value);
    };
    // A height that only follows what is inside has no share to give, so there the parts touch.
    const [first, second] = [e.children[0], e.children[1]].map((it) => it?.getBoundingClientRect());
    const touching = c.rowGap.includes("%") && c.flexDirection.startsWith("column") && second && Math.min(Math.abs(second.top - first.bottom), Math.abs(first.top - second.bottom)) < 1;
    const [row, column] = [
      touching ? 0 : gap(c.rowGap, e.clientHeight - parseFloat(c.paddingTop) - parseFloat(c.paddingBottom)),
      gap(c.columnGap, e.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight)),
    ];
    const border = number(c.borderTopWidth);
    const size = number(c.fontSize) || 16;
    const style: Record<string, unknown> = {
      width: Math.abs(e.getBoundingClientRect().width - room) < 1 ? "fill" : "hug",
      height: "hug",
      ...(flex || grid ? { display: flex ? "flex" : "grid", gap: row === column ? row : `${row} ${column}`, alignItems: c.alignItems === "normal" ? "stretch" : c.alignItems.replace(/^(?:flow-)?(start|end)$/, "flex-$1"), justifyContent: c.justifyContent === "normal" ? "flex-start" : c.justifyContent.replace(/^(?:flow-)?(start|end)$/, "flex-$1") } : {}),
      ...(flex ? { flexDirection: c.flexDirection.replace("-reverse", ""), flexWrap: c.flexWrap === "wrap" ? "wrap" : "nowrap" } : {}),
      ...(parent && /flex$/.test(parent.display) ? { flexGrow: number(c.flexGrow), flexShrink: number(c.flexShrink) } : {}),
      padding: { top: number(c.paddingTop), right: number(c.paddingRight), bottom: number(c.paddingBottom), left: number(c.paddingLeft) },
      fontFamily: c.fontFamily, fontSize: size, fontWeight: number(c.fontWeight), textAlign: c.textAlign.replace("start", "left").replace("end", "right"),
      ...(c.lineHeight === "normal" ? {} : { lineHeight: Math.round((parseFloat(c.lineHeight) / size) * 1000) / 1000 }),
      letterSpacing: c.letterSpacing === "normal" ? 0 : Math.round((parseFloat(c.letterSpacing) / size) * 1000) / 1000,
      foreground: color(c.color),
      ...(color(c.backgroundColor) ? { background: color(c.backgroundColor) } : {}),
      ...(border ? { borderWidth: border, borderColor: color(c.borderTopColor) } : {}),
      borderRadius: number(c.borderTopLeftRadius),
      opacity: number(c.opacity),
      ...(c.boxShadow === "none" || /^(?:rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(?:, )?)+$/.test(c.boxShadow) ? {} : { shadow: c.boxShadow }),
      ...(c.overflow === "hidden" ? { overflow: "hidden" } : {}),
    };
    return style as Style;
  }

  /** Any color a browser can write, as red, green, blue and how solid it is. */
  const dot = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const known = new Map<string, number[]>();
  function solid(value: string): number[] {
    const m = known.get(value);
    if (m || !dot) return m ?? [0, 0, 0, 0];
    dot.clearRect(0, 0, 1, 1);
    dot.fillStyle = value;
    dot.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = dot.getImageData(0, 0, 1, 1).data;
    if (known.size > 500) known.clear();
    known.set(value, [r, g, b, a / 255]);
    return [r, g, b, a / 255];
  }
  const over = (top: number[], under: number[]) => under.map((n, i) => n + (top[i] - n) * top[3]);
  const hex = (it: number[]) => `#${it.slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
  /** Whether something that isn't around these words is painted where they are, such as a picture they are laid over.
   *  Where things are says so, because a hit test misses what the pointer goes through and what is scrolled away. */
  function crossed(words: Text, within: Element) {
    const run = document.createRange();
    run.selectNodeContents(words);
    const at = run.getBoundingClientRect();
    const paints = (c: CSSStyleDeclaration) => c.backgroundImage !== "none" || solid(c.backgroundColor)[3] > 0;
    // The words' own hover shade or underline can be drawn before or after them. Only one that fills their place counts.
    const filled = (e: Element) => ["::before", "::after"].some((it) => {
      const c = getComputedStyle(e, it);
      return !/^(?:none|normal)$/.test(c.content) && /absolute|fixed/.test(c.position) && +c.opacity > 0 && paints(c)
        && parseFloat(c.width) >= at.width / 2 && parseFloat(c.height) >= at.height / 2;
    });
    for (let e: Element | null = words.parentElement; e; e = e === within ? null : e.parentElement) if (filled(e)) return true;
    for (const e of within.querySelectorAll("*")) {
      const box = e.getBoundingClientRect();
      if (box.left >= at.right - 1 || box.right <= at.left + 1 || box.top >= at.bottom - 1 || box.bottom <= at.top + 1) continue;
      if (e.contains(words) || visible(e) === false) continue;
      if (/^(?:img|picture|video|canvas|svg|iframe|object|embed)$/i.test(e.tagName) || paints(getComputedStyle(e)) || filled(e)) return true;
    }
    return false;
  }
  let asked: { words: Text; within: Element; at: number; crossed: boolean } | undefined;
  /** Its words' color and the one color behind them, as they are seen. A picture or a gradient isn't one color. */
  function reads(e: HTMLElement): { ink: string; on: string } | undefined {
    const layers: number[][] = [];
    const run = words(e);
    let within: Element = document.documentElement;
    for (let at = run?.parentElement ?? e; at; at = at.parentElement!) {
      const c = getComputedStyle(at);
      if (c.backgroundImage !== "none" || +c.opacity < 1 || c.mixBlendMode !== "normal") return;
      const it = solid(c.backgroundColor);
      if (it[3]) layers.push(it);
      if (it[3] === 1) {
        within = at;
        break;
      }
    }
    if (run) {
      // This looks at every element, so not in every frame, and not while a hand is moving.
      const now = performance.now();
      if (asked?.words !== run || asked.within !== within || (!live && now - asked.at > 1000)) asked = { words: run, within, at: now, crossed: crossed(run, within) };
      if (asked.crossed) return;
    }
    const page = getComputedStyle(document.documentElement).colorScheme === "dark" ? 18 : 255;
    const on = layers.reduceRight((under, top) => over(top, under), [page, page, page]);
    return { ink: hex(over(solid(getComputedStyle(e).color), on)), on: hex(on) };
  }

  function drives(e: HTMLElement) {
    const own = getComputedStyle(e);
    const it = { size: false, ink: false };
    const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(), left = 60; n && left && !(it.size && it.ink); n = walk.nextNode()) {
      if (!n.nodeValue?.trim()) continue;
      left -= 1;
      const style = getComputedStyle(n.parentElement!);
      it.size ||= style.fontSize === own.fontSize;
      it.ink ||= style.color === own.color;
    }
    return it;
  }

  /** With easing off, so a change that is still on its way isn't mistaken for a different one. */
  function read(ask: Record<string, string[]>) {
    const still = document.createElement("style");
    still.textContent = "*,*::before,*::after{transition:none!important;animation:none!important}";
    document.head.append(still);
    const values = Object.fromEntries(Object.entries(ask).flatMap(([part, properties]) => {
      const e = every(part)[0];
      if (!e) return [];
      const style = getComputedStyle(e);
      return [[part, Object.fromEntries(properties.map((p) => [p, asWritten(style.getPropertyValue(p))]))]];
    }));
    still.remove();
    return values;
  }

  /** Check clipping only during a scan. Siblings share their ancestors' bounds. */
  function clipping() {
    type Span = [number, number];
    type Bounds = { x: Span; y: Span };
    const all: Span = [-Infinity, Infinity];
    const open = { x: all, y: all };
    const cache = new Map<Element, Bounds>();
    const limit = ([low, high]: Span, start: number, size: number, overflow: string): Span => {
      if (overflow === "visible") return [low, high];
      const from = Math.max(low, start), to = Math.min(high, start + size);
      // If the scroll area itself is reachable, its contents can move into view.
      if (from < to && (overflow === "auto" || overflow === "scroll")) return all;
      return [from, to];
    };
    function inside(parent: Element | null): Bounds {
      if (!parent || parent === document.body) return open;
      const known = cache.get(parent);
      if (known) return known;
      let bounds = inside(parent.parentElement);
      const { overflowX, overflowY } = getComputedStyle(parent);
      if (overflowX !== "visible" || overflowY !== "visible") {
        const { x, y, w, h } = boxOf(parent);
        bounds = { x: limit(bounds.x, x, w, overflowX), y: limit(bounds.y, y, h, overflowY) };
      }
      cache.set(parent, bounds);
      return bounds;
    }
    return (e: Element, box: Box) => {
      const { x, y } = inside(e.parentElement);
      return Math.max(x[0], box.x) < Math.min(x[1], box.x + box.w) && Math.max(y[0], box.y) < Math.min(y[1], box.y + box.h);
    };
  }

  /** All in one go, so nobody sees it and no script of the app runs in between. */
  function scan(next: Shown[]) {
    const [was, still] = [shown, document.createElement("style")];
    still.textContent = "*,*::before,*::after{transition:none!important;animation:none!important}";
    document.head.append(still);
    shown = next;
    draw();
    // An element someone else's component draws, as a link does, is only known by where it is used.
    const all = [...document.querySelectorAll<HTMLElement>(`[${PART}],[${USE}]`)];
    const copies = new Map<string, number>();
    const within = clipping();
    const marks = all.slice(0, MOST).flatMap((e): Mark[] => {
      const style = getComputedStyle(e);
      const text = [...e.childNodes].flatMap((n) => (n.nodeType === 3 ? [(n as Text).data] : [])).join(" ").trim().slice(0, 2000);
      const box = boxOf(e);
      const it = { box, visible: visible(e) && within(e, box), css: Object.fromEntries(LOOKS.map((p) => [p, asWritten(style.getPropertyValue(p)).slice(0, 1000)])), text };
      return [PART, USE, LENT].flatMap((name) => {
        const part = e.getAttribute(name);
        if (!part) return [];
        const copy = copies.get(part) ?? 0;
        copies.set(part, copy + 1);
        // Words can belong to the use as well. Anything else would only be said twice.
        return name === PART || text || !e.hasAttribute(PART) ? [{ part, copy, ...it }] : [];
      });
    });
    shown = was;
    draw();
    still.remove();
    return { marks, more: all.length > MOST };
  }

  /** One short group can use the browser's exact selectors. For a flex
   * stack, walk the page once per frame instead of once per child. */
  function watchedBoxes() {
    const groups = new Map<string, Element[]>(watched.map(part => [part, []]));
    if (groups.size < 8) {
      for (const part of groups.keys()) groups.set(part, every(part));
    } else {
      const names = [PART, USE, LENT];
      for (const element of document.querySelectorAll(`[${PART}],[${USE}],[${LENT}]`)) {
        for (const name of names) {
          const part = element.getAttribute(name);
          const copies = part === null ? undefined : groups.get(part);
          // A single element can name a part in more than one attribute.
          if (copies && copies.at(-1) !== element) copies.push(element);
        }
      }
    }
    return Object.fromEntries([...groups].map(([part, copies]) => [part, copies.map(boxOf).filter(b => b.w && b.h)])
      .filter(([, found]) => found.length));
  }

  let linked = "", address: string | undefined;
  let still: ReturnType<typeof setTimeout> | undefined;
  /** An app that draws every page itself has no files named after them. Its links say which ones there are. */
  function tellLinks() {
    const links = [...document.querySelectorAll("a[href]")].slice(0, 200).flatMap((a): PageLink[] => {
      const href = a.getAttribute("href")!, box = a.getBoundingClientRect();
      if (!box.width || !box.height || visible(a) === false || !URL.canParse(href, location.href)) return [];
      const to = new URL(href, location.href);
      if (to.origin !== location.origin || to.search || to.pathname.length > 300) return [];
      const place = a.closest("footer,[role=contentinfo]") ? "footer" : a.closest("header,nav,aside,[role=navigation],[role=banner]") ? "nav" : "main";
      return [{ to: to.pathname, in: place }];
    });
    address = location.pathname;
    const message = { type: "links" as const, at: address, links }, text = JSON.stringify(message);
    if (text !== linked) say(message);
    linked = text;
  }

  /** Says where the selected part is now, if anything about that is new. */
  function look() {
    if (!port) return;
    fit();
    const root = document.documentElement;
    // The app's page is often as tall as its window. What it drew says how tall this one has to be.
    const drawn = document.getElementById("root") ?? document.body;
    const height = heightOf(drawn);
    if (whole && !steady && height && height > TALLEST) {
      steady = true;
      window.dispatchEvent(new Event("resize"));
      return;
    }
    // A frame that is hidden has no room, so what it measures would cut the page off when it is shown.
    if (window.innerWidth && height !== undefined) {
      const now = { type: "size" as const, width: root.scrollWidth, height, ...(code.busy() ? { waiting: true as const } : {}) };
      const dimensions = JSON.stringify(now);
      if (!now.waiting && address !== location.pathname) tellLinks();
      if (dimensions !== size) {
        size = dimensions;
        if (!now.waiting) {
          // The rest of a page can come a moment later. This looks at every link, so not while a hand is moving.
          clearTimeout(still);
          still = setTimeout(tellLinks, 1000);
        }
        say(now);
      }
    }
    if (watched.length) {
      const boxes = watchedBoxes();
      const text = JSON.stringify(boxes);
      if (text !== where) {
        where = text;
        say({ type: "watched", boxes });
      }
    }
    if (!selected) return;
    const copies = every(selected.part);
    const element = copies[Math.min(selected.copy, copies.length - 1)];
    const color = element && reads(element);
    const message: FromPage = element
      ? { type: "selected", part: selected.part, copy: copies.indexOf(element), boxes: copies.map(boxOf), look: measure(element), text: words(element)?.data.trim() ?? "", drives: drives(element), ...(color ? { reads: color } : {}) }
      : { type: "gone", part: selected.part };
    const text = JSON.stringify(message);
    if (text !== last) {
      last = text;
      say(message);
    }
  }
  // An app moves things in ways no event tells of, so the selected part is looked at in every frame. Nothing is sent unless it moved.
  const follow = () => {
    look();
    requestAnimationFrame(follow);
  };

  /** The app's own hover and pressed looks, held on without a pointer. */
  let holding: keyof typeof PSEUDO | null = null;
  function force(state: keyof typeof PSEUDO | null) {
    holding = state;
    for (const e of document.querySelectorAll(`[${FORCE}]`)) e.removeAttribute(FORCE);
    if (!state || !selected) return;
    if (!forced.textContent)
      forced.textContent = [...document.styleSheets].filter((s) => s.ownerNode !== sheet && s.ownerNode !== forced).flatMap((s) => [...s.cssRules]).filter((r) => /:(?:hover|active|focus)/.test(r.cssText)).map((r) => r.cssText.replace(/@media \(hover: ?hover\)/g, "@media all").replace(/:(hover|active|focus-visible|focus)(?![\w-])/g, (_, s: string) => `[${FORCE}~="${s.replace("-visible", "")}"]`)).join("\n");
    every(selected.part)[selected.copy]?.setAttribute(FORCE, state);
  }

  function hear(message: ToPage) {
    if (message.type === "show") {
      ({ shown, live, seq } = message);
      draw();
      // During a gesture follow() already measures once at the next animation frame.
      if (!live) {
        asked = undefined;
        look();
      }
      // A page that is out of sight gets no frames, and the next edit waits for this answer.
      const drawn = seq;
      const answer = () => {
        cancelAnimationFrame(frame);
        clearTimeout(late);
        say({ type: "drawn", seq: drawn });
      };
      const frame = requestAnimationFrame(answer);
      const late = setTimeout(answer, 200);
    } else if (message.type === "at") say({ type: "at", seq: message.seq, path: at(message.x, message.y) });
    else if (message.type === "read") say({ type: "read", seq: message.seq, values: read(message.ask) });
    else if (message.type === "scan") say({ type: "scan", seq: message.seq, ...scan(message.shown) });
    else if (message.type === "watch") {
      watched = message.parts;
      where = "";
      look();
    } else if (message.type === "theme") dress(message.theme);
    else if (message.type === "later") {
      for (const text of message.scripts) {
        const script = document.createElement("script");
        script.textContent = text;
        document.head.append(script);
        script.remove();
      }
      code.arrived(message.names);
    }
    else {
      selected = message.spot;
      last = "";
      force(message.state);
      look();
    }
  }

  /** Moves the page around, unless something in the app takes the scroll for itself. */
  let held = -Infinity;
  function pan(e: Event, x: number, y: number) {
    if (e.defaultPrevented) return;
    // A box that took the start of a scroll keeps the rest of it, as in any browser. It may be at its end by now.
    if (e.timeStamp - held < 200) return void (held = e.timeStamp);
    const across = Math.abs(x) > Math.abs(y);
    for (let n = e.target instanceof Element ? e.target : null; n && n !== document.body; n = n.parentElement) {
      const { overflowX, overflowY, direction } = getComputedStyle(n);
      if (!/auto|scroll/.test(across ? overflowX : overflowY)) continue;
      const room = across ? n.scrollWidth - n.clientWidth : n.scrollHeight - n.clientHeight;
      // Read from right to left, a box starts at 0 and counts down.
      const at = across ? n.scrollLeft + (direction === "rtl" ? room : 0) : n.scrollTop;
      if (room > 1 && ((across ? x : y) < 0 ? at < room - 1 : at > 0)) return void (held = e.timeStamp);
    }
    say({ type: "pan", x, y });
  }
  addEventListener("wheel", (e) => {
    const line = e.deltaMode === 1 ? 16 : 1;
    if (!e.ctrlKey) pan(e, -e.deltaX * line, -e.deltaY * line);
  }, { passive: true });
  // The browser hands on only a few moves a second of a swipe it might scroll with. Nothing outside the app's own
  // scrolling boxes can scroll here, and those keep their own.
  document.documentElement.style.touchAction = "none";
  let finger: Touch | null = null;
  let moved = false;
  addEventListener("touchstart", (e) => {
    finger = !e.defaultPrevented && e.touches.length === 1 ? e.touches[0] : null;
    held = -Infinity;
    moved = false;
  }, { passive: true });
  addEventListener("touchmove", (e) => {
    const now = e.touches[0];
    // The frame moves along under the finger, so only its place on the screen counts.
    // A slider or carousel that claims the gesture owns its release, too.
    if (!finger || e.defaultPrevented || e.touches.length !== 1 || finger.identifier !== now.identifier) {
      finger = null;
      return;
    }
    moved = true;
    pan(e, now.screenX - finger.screenX, now.screenY - finger.screenY);
    finger = now;
  }, { passive: true });

  // A scaled frame can receive its final screen coordinates only on lift.
  // Never finish a tap, pinch or an app-owned scroll as a canvas swipe.
  addEventListener("touchend", (e) => {
    const end = e.changedTouches[0];
    if (finger && moved && held === -Infinity && !e.touches.length && end?.identifier === finger.identifier &&
        (end.screenX !== finger.screenX || end.screenY !== finger.screenY))
      pan(e, end.screenX - finger.screenX, end.screenY - finger.screenY);
    finger = null;
  }, { passive: true });
  addEventListener("touchcancel", () => { finger = null; }, { passive: true });

  document.head.append(sheet, forced, fitted);
  const problem = (message: string) => {
    stopped = true;
    say({ type: "problem", message: hosted ? failed : message, blank: !!notice });
  };
  addEventListener("error", (e) => problem(String(e.message || "The component stopped.")));
  addEventListener("unhandledrejection", (e) => problem(String((e.reason as Error)?.message ?? e.reason)));
  addEventListener("message", (event) => {
    if (event.source !== window.parent || event.data?.studio !== "edit" || !event.ports[0] || port) return;
    event.stopImmediatePropagation();
    port = event.ports[0];
    port.onmessage = (e) => hear(e.data as ToPage);
    say({ type: "ready", protocol: PROTOCOL, watches: true });
    if (code.wanted().length) say({ type: "later", names: code.wanted() });
    follow();
  });
  const here = () => window.parent !== window && window.parent.postMessage({ studio: "editable", protocol: PROTOCOL }, "*");
  // The component has drawn once by then, so the first size is the real one.
  if (document.readyState === "complete") here();
  else addEventListener("load", here, { once: true });
}
