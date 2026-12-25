import type { Control, Values } from "./idea-files";
import type { Alike, PageFacts } from "./page-facts";

export type Card = {
  id: string; title: string; summary: string; controls: Control[]; values: Values; state?: "pressed" | "hover";
  /** A PNG, once the idea has been tried on the page. */
  picture?: string;
  problem?: boolean;
};

/** What the person sees. The helper decides it, so a page that loads again loses nothing. */
export type View =
  | { step: "rest"; note?: string; undo?: boolean }
  | { step: "point" }
  | { step: "ask"; id: string; name: string; component?: string; count: number }
  | {
    step: "ideas"; id: string; cards: Card[]; showing: string;
    /** The idea whose code is in the page now. */
    placed?: string;
    agent: "here" | "away"; asked?: string; said?: string;
  }
  | { step: "kept"; title: string; files: string[]; choices: string[] }
  /** Files that did not go back: the ones someone edited, the ones that only hold the rest of the same idea, and the ones Studio can't tell about. */
  | { step: "changed"; edited: string[]; idea: string[]; unclear: string[]; note?: string };

export type Told =
  | { type: "ready" }
  | { type: "point" } | { type: "rest" } | { type: "undo" } | { type: "cancel" } | { type: "keep"; id: string }
  | { type: "pick"; facts: PageFacts; path: number[]; bigger: boolean }
  | { type: "ask"; words: string; all: boolean }
  | { type: "show"; id: string }
  | { type: "shape"; id: string; values: Values }
  | { type: "say"; words: string }
  | { type: "done"; why: string }
  | { type: "decide"; back: boolean }
  | { type: "hold"; state: "pressed" | "hover" | null };

/** What the helper can call. */
export type Layer = {
  render: (view: View) => void;
  /** Whether Studio was here before the page's own scripts. */
  first: () => boolean;
  /** Cuts a part out of a picture of the whole view. */
  cut: (png: string, part: { x: number; y: number; width: number; height: number }) => Promise<string>;
  /** Keeps Studio out of a picture of this part of the page. */
  hide: (area: { x: number; y: number; width: number; height: number } | null) => void;
  /** Where the chosen thing is, if it is on the page. */
  box: () => { x: number; y: number; width: number; height: number; round: number } | null;
  element: () => Element | null;
  locate: (thing: { path: number[]; tag: string; owner?: string; at: number }) => void;
  alike: (level: number) => Alike | null;
  resting: () => boolean;
  /** Milliseconds since the page last changed, and since the person last did something in it. */
  still: () => { page: number; person: number; problem: string | null };
};

/**
 * Studio's part of the running app. It runs beside the page's own scripts, where they cannot reach it, and draws in a closed root.
 * Everything it does to the page can be undone by leaving. This function is sent as text, so it uses nothing from outside itself.
 */
export function pageLayer() {
  if (window !== window.top || "studio" in window) return;
  const first = !document.documentElement?.childNodes.length;
  /** Studio is handing on something the person did. If the page takes Studio's listeners away, no words get through. */
  let passing = false;
  const tell = (message: Told) => {
    if (["ask", "say", "done"].includes(message.type) && !passing) return;
    (window as unknown as { __studioTell: (text: string) => void }).__studioTell(JSON.stringify(message));
  };

  // ---- Drawing -------------------------------------------------------------------------------------------------------------

  type Child = Node | string | false | null | undefined;
  const h = (tag: string, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElement => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith("on")) node.addEventListener(key.slice(2), value as EventListener);
      else if (value !== undefined && value !== false) node.setAttribute(key, value === true ? "" : String(value));
    }
    node.append(...children.filter((child): child is Node | string => Boolean(child)));
    return node;
  };
  const icon = (label: string, shape: string, onclick: () => void) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    for (const [key, value] of Object.entries({ width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": 1.5, "stroke-linecap": "round", "stroke-linejoin": "round" })) svg.setAttribute(key, String(value));
    line.setAttribute("d", shape);
    svg.append(line);
    return h("button", { class: "icon", "aria-label": label, title: label, onclick }, svg);
  };
  const CROSS = "m4 4 8 8m0-8-8 8";
  const BACK = "M5.5 3 2.5 6l3 3M2.5 6H9a4 4 0 0 1 0 8H6.5";
  const LESS = "m4 6 4 4 4-4";
  const MORE = "m4 10 4-4 4 4";
  /** How the ideas show: with their pictures, or in one row where the pictures would lie over the thing. The person has the last word. */
  let folded: "" | "small" | "never" = "";
  type Field = HTMLInputElement | HTMLTextAreaElement;
  /** What each box holds as far as the person knows. */
  const meant = new WeakMap<Field, string>();
  const fill = (field: Field, text: string) => { meant.set(field, text); if (field.value !== text) field.value = text; };
  const place = (node: HTMLElement, style: Partial<CSSStyleDeclaration>) => { Object.assign(node.style, style); return node; };
  const px = (value: number) => `${value}px`;

  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
  :host{all:initial!important;direction:ltr!important;position:fixed!important;inset:0!important;overflow:visible!important;pointer-events:none!important;z-index:2147483647!important}
  .all{--panel:#fff;--group:#f5f5f4;--fill:#e3e3e0;--line:#ececea;--text:#18181b;--second:#3f3f46;--muted:#6c6c76;--ink:#18181b;--on:#fff;--accent:#4b57db;--tint:#dadefb;--ring:#4b57db;--shadow:0 1px 2px rgba(0,0,0,.06),0 12px 40px rgba(0,0,0,.14)}
  .all.dark{--panel:#1a1a1d;--group:#232327;--fill:#38383f;--line:#303036;--text:#f4f4f5;--second:#d4d4d8;--muted:#a1a1aa;--ink:#f4f4f5;--on:#18181b;--accent:#8e97f5;--tint:#3a3f6b;--ring:#acb5ff;--shadow:0 1px 2px rgba(0,0,0,.4),0 12px 40px rgba(0,0,0,.6)}
  .all.out{opacity:0}
  *{box-sizing:border-box;margin:0;font:400 13px/1.45 Geist,ui-sans-serif,system-ui,sans-serif;letter-spacing:0;color:inherit}
  .mark{position:fixed;border-radius:6px;outline:1.5px solid var(--accent);outline-offset:3px} .mark:after{content:"";position:absolute;inset:-6px;border:1.5px solid var(--panel);border-radius:10px}
  .mark.also{outline:1px dashed var(--accent);opacity:.7} .mark.also:after{border-width:1px}
  .chip{position:fixed;background:var(--accent);color:var(--on);box-shadow:0 0 0 1.5px var(--panel);font-size:12px;font-weight:500;padding:2px 8px;border-radius:6px;max-width:280px}
  .cut{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .panel{position:fixed;background:var(--panel);color:var(--text);border-radius:16px;box-shadow:var(--shadow);pointer-events:auto}
  .dock{left:50%;bottom:20px;transform:translateX(-50%);width:max-content;max-width:calc(100vw - 32px);transition:opacity .16s}
  .dock.up{bottom:auto;top:20px} .dock.away{opacity:0;pointer-events:none}
  .row{display:flex;align-items:center;gap:8px;min-width:0} .bar{padding:6px;gap:4px} .grow{flex:1;min-width:0}
  .title{font-weight:500} .muted{color:var(--muted);font-size:12px} .told{padding:0 8px 0 10px;max-width:520px;overflow-wrap:anywhere} .told .muted{font-size:13px}
  button{border:0;background:none;cursor:pointer;height:32px;padding:0 12px;border-radius:8px;font-weight:500;color:var(--text);white-space:nowrap}
  button:hover{background:var(--group)} button:focus-visible,textarea:focus-visible,input:focus-visible,[role=slider]:focus-visible{outline:2px solid var(--ring);outline-offset:1px}
  button.ink{background:var(--ink);color:var(--on)} button.ink:hover{opacity:.9} button.quiet{height:28px;padding:0 8px;font-weight:400;color:var(--muted)}
  .icon{width:28px;height:28px;padding:0;display:grid;place-items:center;color:var(--muted);flex:none} [hidden]{display:none!important}
  textarea,input{width:100%;border:0;background:var(--group);border-radius:8px;padding:8px 10px;resize:none;color:var(--text)} ::placeholder{color:var(--muted);opacity:1}
  .ask{width:min(340px,calc(100vw - 24px));padding:12px;display:grid;grid-template-columns:minmax(0,1fr);gap:10px} .heard{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  .two{display:flex;background:var(--group);border-radius:8px;padding:2px} .two button{flex:1;height:28px;font-weight:400;border-radius:6px;color:var(--muted);overflow:hidden;text-overflow:ellipsis}
  .two [aria-checked=true]{background:var(--panel);color:var(--text);font-weight:500;box-shadow:0 1px 2px rgba(0,0,0,.08)}
  .strip{padding:12px;display:grid;gap:10px} .cards{display:flex;gap:8px;overflow-x:auto;padding:4px;margin:-4px}
  .card{height:auto;padding:0;width:200px;scroll-margin:0 36px;flex:none;text-align:left;border-radius:10px;display:grid;gap:6px;white-space:normal} .card:hover{background:none} .card[aria-disabled=true]{cursor:default}
  .pic{height:84px;border-radius:10px;background:var(--group);box-shadow:inset 0 0 0 1px var(--line);display:grid;place-items:center;overflow:hidden;position:relative} .pic canvas{position:absolute;inset:0;width:100%;height:100%}
  .pic:after{content:"";position:absolute;inset:0;border-radius:10px;box-shadow:inset 0 0 0 1px var(--line)} .card:not([aria-disabled=true]):hover .pic:after{box-shadow:inset 0 0 0 1px var(--muted)} .card[aria-checked=true] .pic{outline:2px solid var(--accent)} .card:focus-visible{outline:none} .card:focus-visible .pic{outline-offset:2px}
  .name{padding:0 2px;font-weight:400;color:var(--second)} .card[aria-checked=true] .name{font-weight:500;color:var(--text)}
  .wait{animation:wait 1.4s ease-in-out infinite alternate} @keyframes wait{from{opacity:.55}to{opacity:1}}
  .slides{display:flex;gap:8px;min-height:36px} .slide{position:relative;flex:1 1 0;min-width:0;height:36px;border-radius:8px;overflow:hidden;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 12px;background:var(--group);cursor:ew-resize;user-select:none;touch-action:none;isolation:isolate}
  .slide:before{content:"";position:absolute;inset:0 auto 0 0;width:var(--at);background:var(--fill);z-index:-1} .slide .val{color:var(--second);font-variant-numeric:tabular-nums;white-space:nowrap} .slide:hover:before,.slide.on:before,.slide:focus-visible:before{background:var(--tint);box-shadow:inset -2px 0 0 var(--accent)}
  .small{display:flex;align-items:center;gap:8px;padding:6px 8px} .small .cards{flex:none;gap:2px} .small .pic,.small input{display:none} .small .card{width:auto;height:32px;padding:0 10px;border-radius:8px;display:flex;align-items:center}
  .small .card:hover{background:var(--group)} .small .card[aria-checked=true]{background:var(--group);outline:1.5px solid var(--accent)} .small .card:focus-visible{outline:2px solid var(--ring)} .small .card[aria-disabled=true]{opacity:.55} .small .name{max-width:180px;padding:0}
  .small .card:not([aria-checked=true]) .rest,.small:not(.news) .say{position:absolute;width:1px;min-width:0;height:1px;flex:none;overflow:hidden;clip-path:inset(50%)} .small .slides{min-height:0;width:300px} .small .slide{height:32px;min-width:120px}
  .foot .say{width:0;flex:1;min-width:180px;color:var(--second)} .foot input{width:210px;flex:none} .kept input{width:220px;flex:none}
  .air{padding:6px 12px;border-radius:10px;display:flex;gap:14px;white-space:nowrap;pointer-events:none;font-variant-numeric:tabular-nums} .air span{font-weight:500;color:var(--muted)} .air .on{color:var(--text)}
  @media (max-width:760px){.small{flex-wrap:wrap}.small .card{min-width:44px;height:44px;justify-content:center}.small .slides{flex:1 1 100%;order:1}.strip,.kept{width:calc(100vw - 24px);max-width:none}.dock{bottom:12px;max-width:calc(100vw - 24px)}.card{width:min(132px,(100vw - 48px)/2.4)}.pic{height:63px}.slides,.foot,.kept{flex-wrap:wrap}.slide{flex-basis:calc(50% - 8px)}.foot .say,.told{flex:1 1 100%;width:auto}.foot input,.kept input{flex:1 1 140px;width:0}}
  @media (prefers-reduced-motion:reduce){.wait{animation:none}.dock{transition:none}}
  @media (forced-colors:active){.panel,.pic,.slide,button,input,textarea{border:1px solid}.two [aria-checked=true]{outline:2px solid Highlight}.card[aria-checked=true] .pic{outline-color:Highlight}.slide:before{background:Highlight!important;forced-color-adjust:none}}`);

  // A plain element. A page can define what a custom one does, and would get its root that way.
  const host = document.createElement("div");
  host.setAttribute("data-studio-os", "");
  host.popover = "manual";
  const root = host.attachShadow({ mode: "closed" });
  root.adoptedStyleSheets = [sheet];
  const [marks, body, air] = [h("div"), h("div"), h("div")];
  const all = h("div", { class: "all" }, marks, body, air);
  root.append(all);

  /** Above everything on the page. A dialog makes the rest of the page deaf, so Studio moves into the one on top. */
  const attach = () => {
    const open = document.querySelectorAll("dialog:modal");
    const home = open[open.length - 1] ?? document.documentElement;
    if (host.parentNode === home && host.matches(":popover-open")) return;
    if (host.parentNode !== home) home.append(host);
    if (!host.matches(":popover-open")) host.showPopover();
    // On top again, which the page can make happen, so it counts only right after somebody could see Studio.
    if (seen || performance.now() - lost < 400) hidden = performance.now();
    if (panel) watch(panel.node);
  };

  // ---- The thing the person chose ----------------------------------------------------------------------------------------------

  let view: View = { step: "rest" };
  let chosen: Element | null = null;
  let hovered: Element | null = null;
  let others: Element[] = [];
  let everyOne = true;
  let thing: Parameters<Layer["locate"]>[0] | null = null;

  const ask = <T,>(element: Element, question: object): T | null => {
    let answer: string | null = null;
    const listen = (event: Event) => { answer = String((event as CustomEvent).detail); };
    window.addEventListener("studio-os-answer", listen, { once: true, capture: true });
    element.dispatchEvent(new CustomEvent("studio-os-ask", { detail: JSON.stringify(question) }));
    window.removeEventListener("studio-os-answer", listen, true);
    return answer === null ? null : JSON.parse(answer) as T;
  };
  const factsOf = (element: Element): PageFacts => ask<PageFacts>(element, { ask: "facts" }) ?? {
    levels: [], best: 0, tag: element.tagName.toLowerCase(), classes: (element.getAttribute("class") ?? "").slice(0, 200),
    text: ((element as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
  };
  const nameOf = ({ levels, best, tag, text }: PageFacts) => {
    const level = levels[best];
    if (level?.whole && level.owner) return level.owner;
    return text ? `“${text.length > 34 ? `${text.slice(0, 34).trim()}…` : text}”` : /^(img|picture|video|canvas|svg)$/.test(tag) ? "Picture" : "This part";
  };
  const at = (path: number[]) => path.reduce<Element | null>((element, step) => element?.children[step] ?? null, document.body);
  const pathTo = (element: Element) => {
    const path: number[] = [];
    for (let each = element; each !== document.body && each.parentElement; each = each.parentElement) path.unshift(Array.from(each.parentElement.children).indexOf(each));
    return path;
  };
  const usable = (element: Element | null | undefined) => Boolean(element && element !== document.body && element !== document.documentElement && !host.contains(element) && document.body.contains(element));
  /** The smallest thing at a point worth naming. A label inside a button means the button. */
  const thingAt = (x: number, y: number) => {
    let element = document.elementsFromPoint(x, y).find((each) => each !== host) ?? null;
    element = element?.closest("svg") ?? element;
    element = element?.closest("button,a,input,select,textarea,label,summary,[role=button],[role=tab],[role=menuitem],[role=switch],[role=checkbox]") ?? element;
    return usable(element) ? element : null;
  };
  const bigger = (element: Element) => {
    const box = element.getBoundingClientRect();
    for (let each = element.parentElement; usable(each); each = each!.parentElement) {
      const around = each!.getBoundingClientRect();
      if (around.width > box.width + 4 || around.height > box.height + 4) return each!;
    }
    return null;
  };
  const pick = (element: Element) => {
    chosen = element;
    others = [];
    tell({ type: "pick", facts: factsOf(element), path: pathTo(element), bigger: Boolean(bigger(element)) });
  };
  /** The code under the chosen thing may have drawn it again, and a page that loaded again starts without it. */
  const theThing = (): Element | null => {
    if (chosen?.isConnected) return chosen;
    if (!thing) return null;
    const same = thing.owner && document.body ? ask<Alike>(document.body, { ask: "named", owner: thing.owner }) : null;
    const found = same?.paths.length ? at(same.paths[Math.min(thing.at, same.paths.length - 1)]!) : at(thing.path);
    chosen = found && (same?.paths.length || found.tagName.toLowerCase() === thing.tag) ? found : null;
    return chosen;
  };

  // ---- Shaping: the numbers of the idea on show ----------------------------------------------------------------------------------

  const tuned = new CSSStyleSheet();
  let values: Record<string, Values> = {};
  let past: Array<{ id: string; values: Values }> = [];
  let hand: null | {
    pointer: number; element: Element; x: number; y: number; from: Values; box: DOMRect;
    way: Array<"down" | "side">; zero: { down: number; side: number }; timer: number;
    /** Studio shows its hint, so from here on the press is for shaping and the app doesn't get it. */
    shown: boolean;
    state: string;
    pressed: Element;
  } = null;
  /** The app answered this press before Studio could tell what it was for. */
  let quick = false;
  let slide: null | { move: (event: PointerEvent) => void; end: () => void } = null;
  let turn = 0;
  let shaped = false;

  const card = () => (view.step === "ideas" ? view.cards.find(({ id }) => id === (view as { showing: string }).showing) : undefined);
  const now = (control: Control, id = card()!.id) => values[id]?.[control.id] ?? control.start;
  const read = (control: Control, value = now(control)) => `${Number(value.toFixed(2))}${control.suffix ?? (control.unit === "deg" ? "°" : control.unit && control.unit !== "%" ? ` ${control.unit}` : control.unit)}`;
  const snap = ({ min, max, step, start }: Control, value: number) => (Math.abs(value - start) < step / 2 ? start : Number(Math.min(max, Math.max(min, min + Math.round((value - min) / step) * step)).toFixed(4)));
  const paint = () => {
    const current = card();
    const rules = current?.controls.filter((control) => now(control) !== control.start).map((control) => `--tune-${control.id}:${now(control)}${control.unit}`) ?? [];
    tuned.replaceSync(rules.length ? `:root{${rules.join(";")}}` : "");
    if (!document.adoptedStyleSheets.includes(tuned)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, tuned];
  };
  const put = (changes: Values) => {
    const current = card()!;
    values = { ...values, [current.id]: { ...values[current.id], ...changes } };
    paint();
    sync();
  };
  const commit = (before: Values) => {
    const current = card();
    if (!current || current.controls.every((control) => (before[control.id] ?? control.start) === now(control))) return;
    past.push({ id: current.id, values: before });
    shaped = true;
    tell({ type: "shape", id: current.id, values: values[current.id]! });
    sync();
  };
  const lastChange = () => past.filter(({ id }) => id === card()?.id).at(-1);
  const undo = () => {
    const last = lastChange();
    if (!last) return;
    past.splice(past.indexOf(last), 1);
    values = { ...values, [last.id]: last.values };
    tell({ type: "shape", id: last.id, values: last.values });
    paint();
    sync();
    void press();
  };

  let held: "pressed" | "hover" | null = null;
  const hold = (state: typeof held) => { if (state !== held) tell({ type: "hold", state: (held = state) }); };
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** One press on its own, to show how the idea feels. A real hand always takes over from it. */
  const press = async () => {
    const mine = ++turn;
    const state = card()?.state;
    hold(null);
    if (!state) return;
    await sleep(60);
    if (mine !== turn) return;
    hold(state);
    await sleep(480);
    if (mine === turn) hold(null);
  };
  let again: number | undefined;
  /** Whether the app says that something about it changed, as a menu does that opens. */
  const stateOf = (element: Element) => [location.href, ...["aria-expanded", "aria-pressed", "aria-checked", "aria-selected", "data-state", "open"].map((name) => element.getAttribute(name))].join();
  /** While a control moves, the thing stays pressed. What only shows on the way back is let go at each change, then pressed again. */
  const feel = (control: Control) => {
    turn++;
    clearTimeout(again);
    const state = card()?.state ?? null;
    if (!control.afterRelease) return hold(state);
    hold(null);
    again = window.setTimeout(() => hold(state), 700);
  };
  const rest = () => { turn++; clearTimeout(again); hold(null); };

  /** Down moves the first control, and right the second. Whichever way starts wins, and the other joins only on a clear turn. */
  const drag = (event: PointerEvent) => {
    const { controls } = card()!;
    const far = { down: event.clientY - hand!.y, side: event.clientX - hand!.x };
    const changes: Values = {};
    for (const [way, other, control] of [["down", "side", controls[0]], ["side", "down", controls[1]]] as const) {
      if (!control) continue;
      if (!hand!.way.includes(way)) {
        const first = !hand!.way.length;
        if (Math.abs(far[way]) <= (first ? 10 : 36) || Math.abs(far[way]) < Math.abs(far[other]) * (first ? 1 : 0.7)) continue;
        hand!.way.push(way);
        hand!.zero[way] = first ? Math.sign(far[way]) * 10 : far[way];
      }
      const from = hand!.from[control.id] ?? control.start;
      const value = from + ((far[way] - hand!.zero[way]) / 170) * (control.max - control.min);
      // On the way back to where it was, it catches there for a moment.
      changes[control.id] = from !== control.start && Math.abs(value - control.start) < (control.max - control.min) * 0.04 ? control.start : snap(control, value);
    }
    if (!Object.keys(changes).length) return;
    hand!.shown = true;
    put(changes);
  };
  /** What the hand is doing, said next to the thing and nowhere else. */
  const bubble = () => {
    air.replaceChildren();
    if (!hand?.shown) return;
    const node = h("div", { class: "panel air", "aria-hidden": "true" }, ...([["down", "↓"], ["side", "→"]] as const).flatMap(([way, arrow], index) => {
      const control = card()?.controls[index];
      if (!control) return [];
      const on = hand!.way.includes(way);
      const value = now(control);
      return [h("span", on ? { class: "on" } : {}, on ? `${control.name} ${read(control)}${value === control.max ? ", the most" : value === control.min ? ", the least" : ""}` : `${arrow} ${control.more}`)];
    }));
    air.append(node);
    const { box } = hand;
    place(node, {
      left: px(Math.max(8, Math.min(innerWidth - node.offsetWidth - 8, box.x + box.width / 2 - node.offsetWidth / 2))),
      top: px(box.y - node.offsetHeight - 14 > 8 ? box.y - node.offsetHeight - 14 : Math.min(innerHeight - 48, box.bottom + 60)),
    });
  };

  const slider = (control: Control) => {
    const value = h("span", { class: "val" });
    const node = h("div", {
      class: "slide", role: "slider", tabindex: 0, "aria-label": control.name, "aria-valuemin": control.min, "aria-valuemax": control.max, title: `${control.less} to ${control.more}`,
    }, h("span", { class: "cut" }, control.name), value);
    const move = (event: PointerEvent) => {
      const box = node.getBoundingClientRect();
      const next = snap(control, control.min + ((event.clientX - box.x) / box.width) * (control.max - control.min));
      if (next !== now(control)) { put({ [control.id]: next }); feel(control); }
    };
    node.addEventListener("pointerdown", (event) => {
      if (event.button) return;
      const before = { ...values[card()!.id] };
      node.classList.add("on");
      slide = { move, end: () => { slide = null; node.classList.remove("on"); rest(); commit(before); } };
      if (!control.afterRelease) feel(control);
      move(event);
    });
    let typed: { before: Values; timer: number } | null = null;
    node.addEventListener("keydown", (event) => {
      const big = (control.max - control.min) / 5;
      const to: Record<string, number> = {
        ArrowRight: now(control) + control.step, ArrowUp: now(control) + control.step, ArrowLeft: now(control) - control.step, ArrowDown: now(control) - control.step,
        PageUp: now(control) + big, PageDown: now(control) - big, Home: control.min, End: control.max,
      };
      const next = to[event.key];
      if (next === undefined) return;
      event.preventDefault();
      clearTimeout(typed?.timer);
      const before = typed?.before ?? { ...values[card()!.id] };
      put({ [control.id]: snap(control, next) });
      feel(control);
      typed = { before, timer: window.setTimeout(() => { typed = null; rest(); commit(before); }, 520) };
    });
    return {
      node,
      sync: () => {
        node.style.setProperty("--at", `${((now(control) - control.min) / (control.max - control.min)) * 100}%`);
        value.textContent = read(control);
        node.setAttribute("aria-valuenow", String(now(control)));
        node.setAttribute("aria-valuetext", read(control));
      },
    };
  };

  // ---- The panels ----------------------------------------------------------------------------------------------------------------

  /** What stands on the page now. A new view of the same thing updates it, so nothing typed or focused is lost. */
  type Panel = { key: string; node: HTMLElement; update?: () => void; focus?: () => void };
  let panel: Panel | null = null;
  let kept = "";
  const sync = () => { panel?.update?.(); bubble(); };
  const enter = (go: () => void) => (event: KeyboardEvent) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); go(); }
  };

  const restPanel = ({ note, undo: canUndo }: Extract<View, { step: "rest" }>): Panel => {
    const start = h("button", { onclick: () => tell({ type: "point" }) }, "Change something");
    const node = h("div", { class: "panel dock bar row" }, note && h("div", { class: "told", role: "status" }, note), canUndo && h("button", { onclick: () => tell({ type: "undo" }) }, "Undo"), start);
    return { key: `rest ${note} ${canUndo}`, node, focus: () => start.focus({ preventScroll: true }) };
  };

  const pointPanel = (): Panel => {
    const end = icon("Stop", CROSS, () => tell({ type: "rest" }));
    const node = h("div", { class: "panel dock bar row", role: "status", onkeydown: (event: KeyboardEvent) => { if (event.key === "Escape") tell({ type: "rest" }); } }, h("div", { class: "told muted" }, "Click anything on your page", h("span", { class: "heard" }, ", or press Tab to reach it and Enter to choose it")), end);
    return { key: "point", node, focus: () => end.focus({ preventScroll: true }) };
  };

  /** Bars, chats and cookie notes that the page keeps at the bottom stay in reach. Studio's button goes above them. */
  const dodge = () => {
    if (!panel || (view.step !== "rest" && view.step !== "point") || panel.node.matches(":hover")) return;
    const box = panel.node.getBoundingClientRect();
    const fixed = (element: Element): DOMRect | null => {
      for (let up: Element | null = element; up && up !== document.body; up = up.parentElement) {
        if (/fixed|sticky/.test(getComputedStyle(up).position)) return up.getBoundingClientRect();
      }
      return null;
    };
    let bottom = 20;
    for (let tries = 0; tries < 4; tries++) {
      const [low, high] = [innerHeight - bottom, innerHeight - bottom - box.height];
      const under = [box.left, (box.left + box.right) / 2, box.right].flatMap((x) => [low, (low + high) / 2, high].flatMap((y) => document.elementsFromPoint(x, y)))
        .flatMap((element) => (document.body.contains(element) && element !== host && fixed(element)) || []).filter(({ height }) => height < innerHeight * 0.6);
      if (!under.length) break;
      bottom = innerHeight - Math.min(...under.map(({ top }) => top)) + 12;
    }
    panel.node.style.bottom = bottom > 20 && bottom < innerHeight * 0.6 ? px(bottom) : "";
  };

  const askPanel = (first: Extract<View, { step: "ask" }>): Panel => {
    const { id, name, component, count } = first;
    everyOne = Boolean(component);
    const box = h("textarea", { rows: 2, maxlength: 600, placeholder: "What would you like to see differently?", "aria-label": "What would you like to see differently?" }) as HTMLTextAreaElement;
    fill(box, kept);
    const go = () => { if (box.value.trim()) { kept = ""; tell({ type: "ask", words: box.value.trim(), all: everyOne || !component }); } else box.focus(); };
    box.addEventListener("input", () => { kept = box.value; });
    box.addEventListener("keydown", enter(go));
    const many = component && count > 1;
    const options = many ? ([["Only this one", false], [`Every ${component}`, true]] as const).map(([label, every]) => {
      const option = h("button", { role: "radio", onclick: () => { everyOne = every; update(); option.focus(); }, onkeydown: (event: KeyboardEvent) => {
        if (/^Arrow/.test(event.key)) { event.preventDefault(); options.find(({ node }) => node !== option)!.node.click(); }
      } }, label);
      return { node: option, every };
    }) : [];
    const reach = h("div", { class: "grow muted" });
    const update = () => {
      options.forEach(({ node, every }) => { node.setAttribute("aria-checked", String(every === everyOne)); node.tabIndex = every === everyOne ? 0 : -1; });
      reach.textContent = count > 1 && (everyOne || !component) ? `Changes ${count} on this page` : "";
    };
    update();
    const more = chosen && bigger(chosen);
    const node = h("div", { class: "panel ask", role: "dialog", "aria-label": `Change ${name}`, onkeydown: (event: KeyboardEvent) => {
      if (event.key === "Escape") tell({ type: "point" });
    } },
      h("div", { class: "row" }, h("div", { class: "grow cut title" }, name),
        more && h("button", { class: "quiet", title: "Choose what holds it", onclick: () => pick(more) }, "Select more"), icon("Choose something else", CROSS, () => tell({ type: "point" }))),
      box, many && h("div", { class: "two", role: "radiogroup", "aria-label": "What changes" }, ...options.map(({ node: option }) => option)),
      h("div", { class: "row" }, reach, h("button", { class: "ink", onclick: go }, "Show three ideas")));
    return { key: `ask ${id}`, node, focus: () => box.focus({ preventScroll: true }) };
  };

  const draw = async (canvas: HTMLCanvasElement, png: string) => {
    const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (char) => char.charCodeAt(0))], { type: "image/png" }));
    const [width, height] = [canvas.clientWidth || 200, canvas.clientHeight || 84];
    Object.assign(canvas, { width: width * devicePixelRatio, height: height * devicePixelRatio });
    const context = canvas.getContext("2d")!;
    context.drawImage(picture, 0, 0);
    const [red, green, blue] = context.getImageData(1, 1, 1, 1).data;
    context.fillStyle = `rgb(${red} ${green} ${blue})`;
    context.fillRect(0, 0, canvas.width, canvas.height);
    // Small things show at their own size. Larger ones fit the card.
    const scale = Math.min(1, canvas.width / picture.width, canvas.height / picture.height);
    context.drawImage(picture, (canvas.width - picture.width * scale) / 2, (canvas.height - picture.height * scale) / 2, picture.width * scale, picture.height * scale);
  };

  const ideasPanel = (first: Extract<View, { step: "ideas" }>): Panel => {
    values = {};
    past = [];
    shaped = quick = false;
    folded = "";
    const letter = (id: string) => id.toUpperCase();
    const cards = h("div", { class: "cards", role: "radiogroup", "aria-label": "Ideas" });
    const drawn = new Map<string, { node: HTMLElement; pic: HTMLElement; name: HTMLElement; picture?: string }>();
    const slides = h("div", { class: "slides", role: "group", "aria-label": "Shape it" });
    slides.hidden = true;
    let sliders: Array<ReturnType<typeof slider>> = [];
    let slidersOf = "";
    const say = h("div", { class: "say", role: "status" });
    const words = h("input", { maxlength: 300, placeholder: "Or say what to change", "aria-label": "Say what to change about this one", onkeydown: enter(() => {
      if (words.value.trim()) { tell({ type: "say", words: words.value.trim() }); fill(words, ""); }
    }) }) as HTMLInputElement;
    const back = icon("Undo", BACK, undo);
    // Only its looks are held down, so nothing in the app runs. Some things answer before a press can be told from shaping.
    const safely = h("button", { class: "quiet", title: "Shows the press without using your app", onclick: (event: MouseEvent) => { if (!event.detail) void press(); }, onpointerdown: (event: PointerEvent) => {
      if (event.button) return;
      rest();
      hold(card()?.state ?? null);
      slide = { move: () => undefined, end: () => { slide = null; rest(); } };
    } }, "Press it");
    const keep = h("button", { class: "ink", onclick: () => tell({ type: "keep", id: (view as { showing: string }).showing }) });
    const isReady = ({ picture, title, problem }: Card) => Boolean((picture || title) && !problem);
    const ready = () => (view as typeof first).cards.filter(isReady);
    const fold = icon("Show less", LESS, () => { folded = strip.classList.contains("small") ? "never" : "small"; update(); });
    const go = (step: number) => {
      const list = ready();
      const next = list[(list.findIndex(({ id }) => id === (view as typeof first).showing) + step + list.length) % list.length]!;
      tell({ type: "show", id: next.id });
      drawn.get(next.id)?.node.focus();
    };
    cards.addEventListener("keydown", (event) => {
      const step = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[event.key];
      if (step) { event.preventDefault(); go(step); }
    });
    const update = () => {
      const { showing, agent, asked, said, cards: list } = view as typeof first;
      const current = card()!;
      for (const each of list) {
        let mine = drawn.get(each.id);
        if (!mine) {
          const [pic, name] = [h("div", { class: "pic" }), h("div", { class: "name cut" })];
          mine = { pic, name, node: h("button", { class: "card", role: "radio", onclick: () => {
            drawn.get(each.id)!.node.scrollIntoView({ block: "nearest", inline: "nearest" });
            if (ready().some(({ id }) => id === each.id)) tell({ type: "show", id: each.id });
          } }, pic, name) };
          drawn.set(each.id, mine);
          cards.append(mine.node);
        }
        const done = Boolean(each.picture || each.title || each.problem);
        const changed = each.controls.some((control) => now(control, each.id) !== control.start);
        mine.pic.classList.toggle("wait", !done);
        const called = `${each.title && each.id !== "now" ? ` · ${each.title}` : ""}${changed ? " · shaped" : ""}`;
        if (mine.name.textContent !== (each.id === "now" ? "Now" : letter(each.id)) + called) mine.name.replaceChildren(each.id === "now" ? "Now" : letter(each.id), h("span", { class: "rest" }, called));
        for (const [key, value] of [["aria-checked", each.id === showing], ["aria-disabled", !isReady(each)]] as const) mine.node.setAttribute(key, String(value));
        mine.node.tabIndex = each.id === showing ? 0 : -1;
        mine.node.title = each.summary;
        const picture = each.problem ? undefined : each.picture;
        if (picture && picture === mine.picture) continue;
        mine.picture = picture;
        if (picture) {
          const canvas = document.createElement("canvas");
          mine.pic.replaceChildren(canvas);
          void draw(canvas, picture).catch(() => undefined);
        } else mine.pic.replaceChildren(...(each.problem ? [h("span", { class: "muted" }, "Being fixed")] : done ? [h("span", { class: "muted" }, "Pick it to see it")] : []));
      }
      const shape = `${current.id} ${JSON.stringify(current.controls)}`;
      if (shape !== slidersOf) {
        slidersOf = shape;
        sliders = current.controls.map(slider);
        slides.replaceChildren(...sliders.map(({ node }) => node));
      }
      sliders.forEach((each) => each.sync());
      const changed = current.controls.some((control) => now(control) !== control.start);
      // Its place stays once it was used, so the cards don't move while someone compares.
      if (current.controls.length) slides.hidden = false;
      back.hidden = !lastChange();
      keep.hidden = showing === "now" && !changed;
      keep.textContent = showing === "now" ? "Keep this" : `Keep ${letter(showing)}`;
      const waiting = list.filter((each) => each.id !== "now" && !isReady(each)).length;
      const [down, side] = current.controls;
      safely.hidden = !current.state;
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches && current.state ? " Your computer asks for less motion, so you may see less of it." : "";
      const text = (waiting || asked) && agent === "away" ? "Your agent isn’t listening. Go to it and say “keep going”."
        : asked ? `You said “${asked.length > 60 ? `${asked.slice(0, 60).trim()}…` : asked}”. ${waiting ? "Your agent gets to it after the other ideas." : "Your agent is on it."}`
          : said ?? (showing === "now" && waiting ? (waiting === 3 ? "Your agent is making three ideas. Each one shows up here." : `${3 - waiting} of 3 ready. Pick one to see it on your page.`)
            : showing === "now" && !down ? "Pick one to see it on your page. Then try it."
              : quick && down ? "Your app answers as soon as you press this. Use the sliders and Press it to try it safely."
                : down && !shaped && !theThing()?.matches(OWN_DRAG) ? `Hold it on your page and drag. Down is ${down.more}${side ? `, right is ${side.more}` : ""}.${calm}` : current.summary || "This is how it is today.");
      if (say.textContent !== text) say.textContent = text;
      words.hidden = waiting === 3 && !down;
      strip.classList.toggle("away", Boolean(hand?.shown));
      const small = folded === "small";
      strip.classList.toggle("small", small);
      // What the agent says or needs still shows.
      strip.classList.toggle("news", Boolean((waiting && agent === "away") || asked || said));
      const label = small ? "Show the pictures" : "Show less";
      if (fold.title !== label) {
        fold.title = label;
        fold.setAttribute("aria-label", label);
        fold.querySelector("path")!.setAttribute("d", small ? MORE : LESS);
      }
    };
    const strip = h("div", { class: "panel dock strip", role: "region", "aria-label": "Ideas" }, cards, slides,
      h("div", { class: "row foot" }, say, safely, back, words, keep, fold, icon("Put everything back", CROSS, () => tell({ type: "cancel" }))));
    return { key: `ideas ${first.id}`, node: strip, update, focus: () => drawn.get((view as typeof first).showing)?.node.focus({ preventScroll: true }) };
  };

  const keptPanel = ({ title, files, choices }: Extract<View, { step: "kept" }>): Panel => {
    const why = h("input", { maxlength: 500, placeholder: "Why this one? (optional)", "aria-label": "Why this one? (optional)", onkeydown: enter(() => done()) }) as HTMLInputElement;
    const done = () => tell({ type: "done", why: why.value.trim() });
    const names = files.map((file) => file.split("/").at(-1)!);
    return {
      key: "kept",
      node: h("div", { class: "panel dock bar row kept" },
        h("div", { class: "told", role: "status" }, h("span", { class: "title" }, `Kept ${title}. `), h("span", { class: "muted" }, `${choices.length ? `${choices.join(", ")}. ` : ""}It’s in ${names.length > 2 ? `${names.length} files` : names.join(" and ")}.`)),
        why, h("button", { onclick: () => tell({ type: "undo" }) }, "Undo"), h("button", { class: "ink", onclick: done }, "Done")),
      focus: () => why.focus({ preventScroll: true }),
    };
  };

  const changedPanel = ({ edited, idea, unclear, note }: Extract<View, { step: "changed" }>): Panel => {
    const files = [...edited, ...unclear, ...idea];
    const last = (file: string) => file.split("/").at(-1)!;
    // Two files of one app are often both called page.tsx.
    const names = (some: string[]) => some.map((file) => (files.filter((each) => last(each) === last(file)).length > 1 ? file : last(file)))
      .join(", ").replace(/, (?!.*, )/, " and ");
    const [title, ...more] = [
      ...(edited.length ? [`Someone edited ${names(edited)} while an idea was in your app. Studio left it alone.`] : []),
      ...(unclear.length ? [`${names(unclear)} changed while an idea was showing. Studio left it alone.`] : []),
      ...(idea.length ? [`The rest of the idea is still in ${names(idea)}, which nobody edited.`] : []),
    ];
    const mine = h("button", { class: "ink", onclick: () => tell({ type: "decide", back: false }) }, "Keep my version");
    const node = h("div", { class: "panel dock bar row kept", role: "region", "aria-label": "Files that changed" },
      h("div", { class: "told", role: "status", title: files.join("\n") }, h("span", { class: "title" }, note ?? title!),
        h("span", { class: "muted" }, `${note ? "" : more.map((each) => ` ${each}`).join("")} Either way, Studio keeps a copy of the other version.`)),
      h("button", { title: "What was there before the ideas", onclick: () => tell({ type: "decide", back: true }) }, "Go back to before"), mine);
    return { key: keyOf(view), node, focus: () => mine.focus({ preventScroll: true }) };
  };

  const make = (next: View): Panel => {
    switch (next.step) {
      case "rest": return restPanel(next);
      case "point": return pointPanel();
      case "ask": return askPanel(next);
      case "ideas": return ideasPanel(next);
      case "kept": return keptPanel(next);
      case "changed": return changedPanel(next);
    }
  };
  const keyOf = (next: View) => (next.step === "rest" ? `rest ${next.note} ${next.undo}` : next.step === "changed" ? `changed ${JSON.stringify(next)}` : next.step === "ask" || next.step === "ideas" ? `${next.step} ${next.id}` : next.step);

  /** Follows the page as it scrolls and moves. Runs only while something is marked. */
  const follow = () => {
    if (!document.documentElement) return;
    attach();
    marks.replaceChildren();
    const outline = (element: Element, kind = "") => {
      const box = element.getBoundingClientRect();
      marks.append(place(h("div", { class: `mark ${kind}` }), { left: px(box.x), top: px(box.y), width: px(box.width), height: px(box.height) }));
      return box;
    };
    if (view.step === "point" && hovered?.isConnected) {
      const box = outline(hovered);
      marks.append(place(h("div", { class: "chip cut" }, hoveredName), { left: px(Math.max(4, box.x - 3)), top: px(box.y > 30 ? box.y - 28 : Math.min(innerHeight - 24, box.bottom + 8)) }));
    }
    const element = view.step === "ask" || view.step === "ideas" ? theThing() : null;
    if (element && panel) {
      const box = element.getBoundingClientRect();
      if (view.step === "ask") {
        outline(element);
        if (everyOne || !view.component) others.forEach((each) => each !== element && each.isConnected && outline(each, "also"));
        const { offsetHeight: height, offsetWidth: width } = panel.node;
        const top = box.bottom + 14 + height < innerHeight - 12 ? box.bottom + 14 : Math.max(12, Math.min(box.y - 14 - height, innerHeight - height - 12));
        place(panel.node, { left: px(Math.max(12, Math.min(innerWidth - width - 12, box.x))), top: px(top) });
      } else if (!hand && !slide) {
        // The strip never lies over the thing it is about.
        const { offsetHeight: height } = panel.node;
        const { left, right } = panel.node.getBoundingClientRect();
        const beside = box.right < left - 12 || box.left > right + 12;
        const [below, above] = beside ? [0, 0] : [box.bottom - (innerHeight - height - 32), height + 32 - box.top];
        // Up there it lies over the rest of the page. Before that, it takes less room.
        if (below > 0 && view.step === "ideas" && view.showing !== "now" && !folded) { folded = "small"; sync(); }
        else if (below > 0 && above < below) panel.node.classList.add("up");
        else if (below <= 0) panel.node.classList.remove("up");
      }
    }
    const steps = view.step === "point" || view.step === "ask" || view.step === "ideas";
    following = steps ? requestAnimationFrame(follow) : 0;
  };
  let following = 0;
  let hoveredName = "";

  const dark = () => {
    for (let each: Element | null = document.body; each; each = each.parentElement) {
      const color = getComputedStyle(each).backgroundColor;
      const context = document.createElement("canvas").getContext("2d")!;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
      if (alpha! > 128) return (red! * 299 + green! * 587 + blue! * 114) / 1000 < 110;
    }
    return matchMedia("(prefers-color-scheme: dark)").matches && getComputedStyle(document.documentElement).colorScheme.includes("dark");
  };

  const render = (next: View) => {
    const before = view;
    view = next;
    if (next.step === "rest" || next.step === "point" || next.step === "changed") { chosen = null; thing = null; others = []; }
    if (next.step === "ideas" && before.step === "ideas" && next.said && next.said !== before.said) {
      // Words can move the same numbers a hand can, and be undone the same way.
      for (const { id, values: given } of next.cards) {
        if (JSON.stringify(given) === JSON.stringify(values[id] ?? {})) continue;
        past.push({ id, values: values[id] ?? {} });
        values = { ...values, [id]: { ...given } };
        shaped = true;
      }
    }
    all.classList.toggle("dark", dark());
    attach();
    let moved = false;
    if (panel?.key !== keyOf(next)) {
      const had = Boolean(root.activeElement) || before.step === "point";
      panel = make(next);
      if (next.step === "ideas") values = Object.fromEntries(next.cards.map((each) => [each.id, { ...each.values }]));
      body.replaceChildren(panel.node);
      seen = true;
      watch(panel.node);
      hovered = null;
      moved = had || next.step === "ask";
      rest();
    }
    paint();
    sync();
    dodge();
    // Its cards are there only now.
    if (moved) panel!.focus?.();
    if (next.step === "ideas" && next.placed === next.showing && next.placed !== "now" && (before.step !== "ideas" || before.placed !== next.placed) && !hand && !slide) void press();
    // In its place before anyone can see it or click on it.
    cancelAnimationFrame(following);
    follow();
  };

  // ---- The person ----------------------------------------------------------------------------------------------------------------

  // Counted from when the page opened. An endless wait would not survive the way to the helper.
  let [touched, changed] = [0, performance.now()];
  setInterval(dodge, 1000);
  /** What was held in the press that just ended, if that was for shaping. Until the next press starts. */
  let ours: Element | null = null;
  let claimed = -1;
  const inPanel = (event: Event) => event.composedPath().includes(host);
  // The page can still draw over Studio. A click on something the person can't see is not theirs.
  let [seen, lost, hidden] = [true, -Infinity, -Infinity];
  const covered = () => !seen && performance.now() - hidden > 500;
  const sight = new IntersectionObserver((entries) => {
    const { isVisible } = entries.at(-1) as IntersectionObserverEntry & { isVisible: boolean };
    if (seen && !isVisible) lost = performance.now();
    seen = isVisible;
    if (covered() && !root.activeElement) { host.hidePopover(); attach(); }
  }, { trackVisibility: true, delay: 100 } as IntersectionObserverInit);
  const watch = (node: Element) => { sight.disconnect(); sight.observe(node); };
  const stop = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  const writing = (element: Element | null) => Boolean(element?.matches("input,textarea,select,[contenteditable]"));
  const choosing = () => view.step === "point" || view.step === "ask";

  /** The page never hears what happens in Studio's panels. Its own dialogs would close, and its shortcuts would run. */
  const inside = (event: MouseEvent | KeyboardEvent) => {
    event.stopImmediatePropagation();
    if (covered()) return event.preventDefault();
    const target = event instanceof KeyboardEvent || (event.type === "click" && !event.detail) ? root.activeElement : root.elementFromPoint(event.clientX, event.clientY);
    if (!target) return;
    const { ctrlKey, metaKey, shiftKey, altKey } = event;
    const shared = { bubbles: true, cancelable: true, ctrlKey, metaKey, shiftKey, altKey };
    const copy = event instanceof KeyboardEvent ? new KeyboardEvent(event.type, { ...shared, key: event.key, isComposing: event.isComposing })
      : new PointerEvent(event.type, { ...shared, clientX: event.clientX, clientY: event.clientY, button: event.button, detail: event.detail });
    passing = true;
    const go = target.dispatchEvent(copy);
    passing = false;
    // Escape here must not close a dialog of the page.
    if (!go || (event as KeyboardEvent).key === "Escape") event.preventDefault();
  };

  const on = <K extends keyof WindowEventMap>(types: K[], listener: (event: WindowEventMap[K]) => void) =>
    types.forEach((type) => window.addEventListener(type, (event) => { if (event.isTrusted) listener(event); }, true));

  on(["pointerdown", "mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick", "contextmenu"], (event) => {
    touched = performance.now();
    if (event.type === "pointerup" && slide) slide.end();
    if (inPanel(event)) return inside(event);
    if (choosing()) {
      stop(event);
      const element = event.type === "pointerup" && !event.button ? thingAt(event.clientX, event.clientY) : null;
      if (element) pick(element);
      return;
    }
    if (event.type === "pointerdown") {
      // The last release can get lost, such as outside the window.
      if ((event as PointerEvent).isPrimary) {
        if (hand) letGo(hand.pointer);
        ours = null;
      }
      grab(event as PointerEvent);
    }
    if (event.type === "contextmenu" && hand) return event.preventDefault();
    if (event.type === "pointerup") letGo((event as PointerEvent).pointerId);
    // With a second mouse button down there is no pointerup yet, and the click would come before it.
    if (event.type === "mouseup" && !event.button && hand) letGo(hand.pointer);
    // Everything that comes with this release. A click from the keyboard has no count and is always the app's.
    if (ours && (event.type === "mouseup" || event.detail || (event.type === "pointerup" && (event as PointerEvent).pointerId === claimed))) stop(event);
  });
  // Typing is announced before it lands. A page's script that writes into the box in use is not, so that goes out again.
  let announced = false;
  on(["beforeinput", "input", "compositionstart", "compositionupdate", "compositionend", "copy", "cut", "paste", "select", "selectionchange"], (event) => {
    const field = root.activeElement as Field | null;
    if (!field) return;
    event.stopImmediatePropagation();
    touched = performance.now();
    if (event.type === "beforeinput") { announced = true; meant.set(field, field.value); }
    if (event.type !== "input") return;
    fill(field, announced ? field.value : meant.get(field) ?? "");
    announced = false;
    field.dispatchEvent(new Event("input"));
  });
  on(["pointercancel"], (event) => { slide?.end(); letGo(event.pointerId, true); });
  on(["touchstart", "touchend", "focusin", "focusout", "keyup", "keypress", "wheel"], (event) => {
    if (event.type === "wheel") touched = performance.now();
    // A dialog on the page may hold on to the focus. It is Studio's while the person types here.
    if (inPanel(event) || (event as FocusEvent).relatedTarget === host || (ours && event.type === "touchend" && event.composedPath()[0] === ours)) event.stopImmediatePropagation();
  });
  on(["pointermove", "mousemove"], (event) => {
    if (slide && event.type === "pointermove") {
      if (event.buttons) slide.move(event as PointerEvent);
      // It was let go of where the page couldn't see it.
      else slide.end();
    }
    if (slide || inPanel(event)) return event.stopImmediatePropagation();
    if (hand && event.type === "pointermove" && (event as PointerEvent).pointerId === hand.pointer) {
      if (event.buttons) drag(event as PointerEvent);
      // It was let go of where the page couldn't see it.
      else letGo(hand.pointer, true);
    }
    if (hand?.shown) return event.stopImmediatePropagation();
    if (view.step !== "point") return;
    const element = thingAt(event.clientX, event.clientY);
    if (element === hovered) return;
    hovered = element;
    hoveredName = element ? nameOf(factsOf(element)) : "";
  });
  on(["dragstart", "selectstart"], (event) => { if (hand || slide) event.preventDefault(); });
  on(["keydown"], (event) => {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "z" && lastChange() && !(root.activeElement as Field | null)?.value && !writing(document.activeElement)) { stop(event); return undo(); }
    touched = performance.now();
    if (inPanel(event)) return inside(event);
    if (view.step !== "point") return;
    const focused = document.activeElement;
    if (event.key === "Escape") { stop(event); tell({ type: "rest" }); }
    if (event.key === "Enter" && usable(focused)) { stop(event); pick(focused!); }
  });
  // Someone who uses the keyboard points by moving the focus.
  window.addEventListener("focusin", (event) => {
    if (view.step === "point" && usable(event.target as Element)) { hovered = event.target as Element; hoveredName = nameOf(factsOf(hovered)); }
  }, true);

  const OWN_DRAG = "input,textarea,select,[contenteditable],[draggable=true],[role=slider]";
  const grab = (event: PointerEvent) => {
    const current = card();
    const element = theThing();
    if (!current?.controls.length || event.button || hand || !element) return;
    const pressed = event.composedPath()[0] as Element;
    const mine = [element, ...others].find((each) => each.contains(pressed));
    // Some things already mean something by a drag.
    if (!mine || pressed.closest?.(OWN_DRAG)) return;
    rest();
    const { pointerId: pointer, clientX: x, clientY: y } = event;
    const state = stateOf(mine);
    hand = { pointer, element: mine, x, y, from: { ...values[current.id] }, box: mine.getBoundingClientRect(), way: [], zero: { down: 0, side: 0 }, shown: false, state, pressed,
      timer: window.setTimeout(() => { if (hand) { hand.shown = true; sync(); } }, 140) };
  };
  const letGo = (pointer: number, gone = false) => {
    if (!hand || pointer !== hand.pointer) return;
    const { from, timer, element, pressed, shown, state } = hand;
    hand = null;
    clearTimeout(timer);
    hidden = performance.now();
    if (shown) {
      quick ||= stateOf(element) !== state;
      ours = gone ? null : pressed;
      claimed = pointer;
      if (ours) {
        // For the app the press just ends, as one does that was let go of somewhere else.
        const away = { bubbles: true, clientX: -1, clientY: -1 };
        (pressed.isConnected ? pressed : document.documentElement).dispatchEvent(new PointerEvent("pointercancel", { ...away, pointerId: pointer, isPrimary: true }));
        document.documentElement.dispatchEvent(new MouseEvent("mouseup", away));
      }
    }
    commit(from);
    sync();
  };

  // ---- What the helper can ask -----------------------------------------------------------------------------------------------------

  new MutationObserver((records) => {
    if (records.some(({ target }) => target !== host)) changed = performance.now();
    if (panel && !host.isConnected) attach();
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  window.addEventListener("toggle", (event) => { if (event.target instanceof HTMLDialogElement && panel) attach(); }, true);

  const SHADOW = 60;
  const layer: Layer = {
    first: () => first,
    cut: async (png, { x, y, width, height }) => {
      const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (char) => char.charCodeAt(0))], { type: "image/png" }));
      const scale = picture.width / innerWidth;
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
      canvas.getContext("2d")!.drawImage(picture, -Math.round(x * scale), -Math.round(y * scale));
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
      return btoa(bytes.reduce((text, byte) => text + String.fromCharCode(byte), ""));
    },
    render,
    hide: (area) => {
      const box = area && panel?.node.getBoundingClientRect();
      const out = Boolean(box && box.left - SHADOW < area.x + area.width && box.right + SHADOW > area.x && box.top - SHADOW < area.y + area.height && box.bottom + SHADOW > area.y);
      // Seen or not, it still takes the clicks meant for it.
      if (out || all.classList.contains("out")) hidden = out ? Infinity : performance.now();
      all.classList.toggle("out", out);
    },
    box: () => {
      const element = theThing();
      const box = element?.getBoundingClientRect();
      return box?.width ? { x: box.x, y: box.y, width: box.width, height: box.height, round: Number.parseFloat(getComputedStyle(element!).borderRadius) || 0 } : null;
    },
    element: theThing,
    locate: (next) => { thing = next; },
    alike: (level) => {
      const found = chosen?.isConnected ? ask<Alike>(chosen, { ask: "alike", level }) : null;
      others = found?.paths.flatMap((path) => at(path) ?? []) ?? [];
      return found;
    },
    resting: () => (theThing()?.getAnimations({ subtree: true }) ?? []).every((animation) => animation.playState !== "running" || animation.effect?.getComputedTiming().endTime === Infinity),
    still: () => {
      const vite = document.querySelector("vite-error-overlay")?.shadowRoot?.querySelector(".message")?.textContent;
      const next = Array.from(document.querySelectorAll("nextjs-portal")).map(({ shadowRoot }) => shadowRoot?.querySelector("[data-nextjs-dialog-content], [data-nextjs-dialog]")?.textContent).find(Boolean);
      const busy = Boolean(hand || slide);
      return { page: performance.now() - changed, person: busy ? 0 : performance.now() - touched, problem: (vite ?? next ?? "").trim().slice(0, 400) || null };
    },
  };
  Object.assign(window, { studio: layer });
  // React finishes taking over the page's own elements before anything is added next to them.
  const start = () => setTimeout(() => tell({ type: "ready" }), 50);
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}
