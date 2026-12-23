/** The simulated shop. Studio's own layer runs in it unchanged, and this answers it the way the helper and an agent would. */
import { pageLayer, type Card, type Layer, type Told, type View } from "../../connect/src/page-layer";

type Thing = { of: string; component: string; file: string; ideas: Record<"a" | "b" | "c", Pick<Card, "title" | "summary"> & Partial<Card>> };
declare const PICTURES: Record<string, string>;

const control = (id: string, name: string, unit: string, min: number, max: number, step: number, start: number, more: string, less: string) => ({ id, name, unit, min, max, step, start, more, less });
const THINGS: Record<string, Thing> = {
  button: { of: ".order", component: "OrderButton", file: "OrderButton.tsx", ideas: {
    a: { title: "Big and round", summary: "The one thing to press, in the blue of the bag.", controls: [control("size", "Size", "px", -8, 24, 2, 0, "bigger", "smaller"), control("round", "Corners", "px", 0, 40, 2, 40, "rounder", "squarer")] },
    b: { title: "Made to be pressed", summary: "It stands up from the page and goes down under your finger.", state: "pressed", controls: [control("depth", "Depth", "px", 2, 18, 1, 7, "deeper", "flatter"), control("corner", "Corners", "px", 0, 28, 2, 14, "rounder", "squarer")] },
    c: { title: "Price inside", summary: "What it costs and how to get it, in one place." },
  } },
  title: { of: "h1", component: "ProductTitle", file: "ProductTitle.tsx", ideas: {
    a: { title: "Loud", summary: "The name does the selling.", controls: [control("large", "Size", "px", -28, 36, 2, 0, "larger", "smaller")] },
    b: { title: "Slow, then Sunday", summary: "One light word, one heavy one, and the sun from the bag." },
    c: { title: "Like a sticker", summary: "Stuck on by hand, a little crooked.", controls: [control("tilt", "Tilt", "deg", -12, 6, 1, -3, "straighter", "more crooked")] },
  } },
  bag: { of: ".bag, .stage", component: "ProductPicture", file: "ProductPicture.tsx", ideas: {
    a: { title: "Up close", summary: "The bag fills the frame, as if you were holding it.", controls: [control("lean", "Lean", "deg", -24, 16, 1, -8, "to the right", "to the left")] },
    b: { title: "Hot", summary: "The orange of the sun takes the whole wall." },
    c: { title: "Sunrise", summary: "The half sun from the label comes up behind it." },
  } },
};
const LETTERS = ["a", "b", "c"] as const;
const NOW = "now";
const root = document.documentElement;
/** What was kept before this page loaded: the idea each thing wears, and what was shaped by hand. */
const before = JSON.parse(document.body.dataset.kept ?? "{}") as { worn?: Record<string, string>; tunes?: Record<string, string> };
const up = (message: object) => parent.postMessage({ shop: message }, "*");
const layer = () => (window as unknown as { studio: Layer }).studio;

type Round = { id: string; thing: string; showing: string; placed: string; before: string | undefined; tune: string | undefined; path: number[]; tag: string; cards: Map<string, Card>; asked?: string; said?: string };
let round: Round | null = null;
let last: Round | null = null;
let picked: { thing: string; path: number[]; tag: string } | null = null;
/** What was shaped by hand and kept, by thing. An idea on show has its own numbers, so then it stands back. */
const tunes: Record<string, string | undefined> = { ...before.tunes };
const tuned = document.head.appendChild(document.createElement("style"));
const settle = () => { tuned.textContent = `:root{${Object.entries(tunes).filter(([thing]) => round?.thing !== thing || round.showing === NOW).map(([, css]) => css).filter(Boolean).join(";")}}`; };
let timers: number[] = [];
let count = 0;
const later = (after: number, act: () => void) => timers.push(window.setTimeout(act, after));
const stop = () => { timers.forEach(clearTimeout); timers = []; };

const show = (view: View) => layer().render(view);
const rest = (note?: string, undo?: boolean) => { show({ step: "rest", note, undo }); up({ working: false }); };
const wear = (thing: string, idea: string | undefined) => { if (idea && idea !== NOW) root.dataset[thing] = idea; else delete root.dataset[thing]; };
/** Tells the page around it what is kept, which an idea that is only being looked at isn't. */
const save = () => {
  const worn = Object.fromEntries(Object.keys(THINGS).map((thing) => [thing, round?.thing === thing ? round.before : root.dataset[thing]]).filter(([, idea]) => idea));
  up({ kept: JSON.stringify({ worn, tunes }) });
};
const refresh = () => {
  if (!round) return;
  settle();
  const { id, showing, placed, asked, said, cards } = round;
  show({ step: "ideas", id, showing, placed, asked, said, cards: [...cards.values()].map((card) => ({ ...card })) });
};
const kept = (card: Card) => card.controls.filter((each) => (card.values[each.id] ?? each.start) !== each.start);

function begin({ thing, path, tag }: NonNullable<typeof picked>) {
  const before = root.dataset[thing];
  const start = THINGS[thing]!;
  round = {
    id: String(++count), thing, showing: NOW, placed: NOW, before, tune: tunes[thing], path, tag,
    cards: new Map([NOW, ...LETTERS].map((id) => [id, { id, title: "", summary: "", controls: [], values: {}, ...(id === NOW && { picture: PICTURES[`${thing}-${before ?? NOW}`] }) }])),
  };
  refresh();
  up({ working: true });
  LETTERS.forEach((letter, at) => later(1500 + at * 850, () => {
    const card = round?.cards.get(letter);
    if (!card) return;
    Object.assign(card, start.ideas[letter], { picture: PICTURES[`${thing}-${letter}`] });
    refresh();
    if (at === 2) up({ working: false });
  }));
}

(window as unknown as { __studioTell: (text: string) => void }).__studioTell = (text) => {
  const told = JSON.parse(text) as Told;
  if (told.type === "ready") return rest();
  if (told.type === "point") { stop(); picked = null; return show({ step: "point" }); }
  if (told.type === "rest") return rest();
  if (told.type === "hold") return void (told.state ? root.dataset.hold = told.state : delete root.dataset.hold);
  if (told.type === "pick") {
    const element = told.path.reduce<Element | null>((at, step) => at?.children[step] ?? null, document.body);
    const thing = Object.keys(THINGS).find((each) => element?.closest(THINGS[each]!.of));
    if (!thing) return rest("On this page, point at the button, the title or the bag.");
    picked = { thing, path: told.path, tag: told.facts.tag };
    return show({ step: "ask", id: `${++count}`, name: THINGS[thing]!.component, component: THINGS[thing]!.component, count: 1 });
  }
  if (told.type === "ask") return void (picked && begin(picked));
  if (told.type === "undo") {
    round = last;
    if (!round) return rest();
    tunes[round.thing] = round.tune;
    wear(round.thing, round.showing === NOW ? round.before : round.showing);
    save();
    layer().locate({ path: round.path, tag: round.tag, at: 0 });
    return refresh();
  }
  if (told.type === "done") { last = null; return rest(); }
  if (!round) return;
  if (told.type === "show") {
    round.showing = round.placed = told.id;
    round.said = undefined;
    wear(round.thing, told.id === NOW ? round.before : told.id);
    return refresh();
  }
  if (told.type === "shape") { round.cards.get(told.id)!.values = told.values; return; }
  if (told.type === "say") {
    round.asked = told.words;
    round.said = undefined;
    refresh();
    up({ working: true });
    return void later(1600, () => {
      if (!round) return;
      round.asked = undefined;
      round.said = "In Studio, your agent would change it now. No agent runs on this page.";
      refresh();
      up({ working: false });
    });
  }
  if (told.type === "cancel") {
    stop();
    wear(round.thing, round.before);
    [last, round] = [round, null];
    settle();
    return rest("Everything is back as it was.", true);
  }
  if (told.type === "keep") {
    stop();
    const card = round.cards.get(told.id)!;
    tunes[round.thing] = kept(card).map((each) => `--tune-${each.id}:${card.values[each.id]}${each.unit}`).join(";");
    const { file } = THINGS[round.thing]!;
    [last, round] = [round, null];
    settle();
    save();
    show({ step: "kept", title: card.title, files: [file], choices: kept(card).map((each) => `${each.name} ${card.values[each.id]}${each.unit === "deg" ? "°" : ` ${each.unit}`}`) });
    up({ working: false });
  }
};

// What Studio learns from React in a real app.
window.addEventListener("studio-os-ask", (event) => {
  const element = event.target as Element;
  const thing = Object.values(THINGS).find(({ of }) => element.closest?.(of));
  const { ask } = JSON.parse((event as CustomEvent).detail) as { ask: string };
  if (ask !== "facts") return;
  const detail = JSON.stringify({ levels: thing ? [{ whole: true, owner: thing.component }] : [], best: 0, tag: element.tagName.toLowerCase(), classes: "", text: (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80) });
  window.dispatchEvent(new CustomEvent("studio-os-answer", { detail }));
}, true);

for (const link of document.querySelectorAll("a")) link.addEventListener("click", (event) => event.preventDefault());
const sizes = Array.from(document.querySelectorAll<HTMLElement>(".sizes button"));
sizes.forEach((size) => size.addEventListener("click", () => sizes.forEach((each) => each.setAttribute("aria-pressed", String(each === size)))));
document.querySelector(".order")!.addEventListener("click", () => { document.querySelector(".thanks")!.textContent = "Ordered."; });
// A browser can't vouch that nothing covers a page inside a page, and the layer would refuse every click.
window.IntersectionObserver = class { observe() {} disconnect() {} } as never;
Object.entries(before.worn ?? {}).forEach(([thing, idea]) => wear(thing, idea));
settle();
pageLayer();
