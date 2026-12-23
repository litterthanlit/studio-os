import { readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import path from "node:path";

/** A place in code, as the browser reports it. */
export type Site = { url: string; line?: number; column?: number };

/** One step from the element towards the page's code. The nearest step written in the repo is the one that counts. */
export type Level = {
  /** Where this was written. */
  site: Site;
  /** The component that wrote it. */
  owner?: string;
  /** Whether the element is everything that component draws. Then the thing is a Button, not a <button>. */
  whole: boolean;
  /** Where that component was used, and the component it was used in. */
  used?: Site;
  inside?: string;
};

/** `best` is the level a person would name. */
export type PageFacts = { levels: Level[]; best: number; tag: string; text: string; classes: string };
/** Where the elements like this one are, each as child positions from the body, and which of them this is. */
export type Alike = { at: number; paths: number[][] };

/**
 * Runs in the page itself, because only there can React's development notes on an element be read.
 * Answers with text, through events, so nothing of Studio's is within reach of the page's scripts.
 */
export function answerFacts() {
  /* eslint-disable @typescript-eslint/no-explicit-any -- React's notes have no types. */
  type Fiber = any;
  // The page's scripts can replace these later.
  const { parse, stringify } = JSON;
  const LIBRARY = /node_modules|\/\.vite\/deps\/|react_stack_bottom_frame/;
  const fiberOf = (element: any): Fiber | null => {
    const key = Object.keys(element).find((each) => each.startsWith("__reactFiber$"));
    let fiber = key ? element[key] : null;
    if (!fiber) return null;
    let top = fiber;
    while (top.return) top = top.return;
    if (top.stateNode?.current !== top) fiber = fiber.alternate ?? fiber;
    return fiber;
  };
  const isElement = (fiber: Fiber) => [5, 26, 27].includes(fiber.tag);
  const draws = (fiber: Fiber, element: Element) => {
    let others = false;
    const look = (each: Fiber) => {
      for (let next = each; next && !others; next = next.sibling) {
        if (isElement(next) || next.tag === 6) others ||= next.stateNode !== element;
        else look(next.child);
      }
    };
    if (isElement(fiber)) return fiber.stateNode === element;
    look(fiber.child);
    return !others;
  };
  const siteOf = (note: any): { url: string; line?: number; column?: number } | undefined => {
    if (note?._debugSource) return { url: note._debugSource.fileName, line: note._debugSource.lineNumber, column: note._debugSource.columnNumber };
    const stack = note?._debugStack ?? note?.debugStack ?? note?.stack;
    const frames = String(stack?.stack ?? stack ?? "").split("\n");
    // React marks its own frame, and some bundlers keep React in the same file as the app.
    if (frames[0]?.includes("react-stack-top-frame")) frames.splice(0, 2);
    for (const line of frames) {
      const found = /(?:\(|at )((?:https?|webpack-internal|file|rsc|about):.+?):(\d+):(\d+)\)?$/.exec(line.trim());
      if (found && !LIBRARY.test(line)) return { url: found[1]!, line: Number(found[2]), column: Number(found[3]) };
    }
  };
  const nameOf = (owner: any): string | undefined => {
    let type = owner?.type ?? owner;
    while (type && typeof type === "object" && !type.name && !type.displayName && (type.type ?? type.render)) type = type.type ?? type.render;
    return type?.displayName ?? type?.name ?? owner?.name;
  };
  const isFiber = (owner: any) => typeof owner?.tag === "number";
  const levels = (element: Element) => {
    const found = [];
    for (let fiber = fiberOf(element); fiber && draws(fiber, element); fiber = fiber.return) {
      const site = siteOf(fiber);
      const owner = fiber._debugOwner;
      if (!site) continue;
      // A component that ran on the server left only its name, on the outermost thing it drew.
      const whole = Boolean(owner) && (isFiber(owner) ? draws(owner, element) : (fiber._debugInfo ?? []).some((note: any) => note === owner || (note.name && note.name === owner.name)));
      found.push({ site, owner: nameOf(owner), whole, used: siteOf(owner), inside: nameOf(owner?._debugOwner ?? owner?.owner), types: isFiber(owner) ? [owner.type, owner.alternate?.type].filter(Boolean) : [] });
    }
    return found;
  };
  const pathTo = (element: Element) => {
    const steps: number[] = [];
    for (let each = element; each !== document.body && each.parentElement; each = each.parentElement) steps.unshift(Array.prototype.indexOf.call(each.parentElement.children, each));
    return steps;
  };
  const shown = (element: Element) => element.getBoundingClientRect().width > 0;
  const alike = (level: number, element: Element) => {
    const like = levels(element)[level];
    if (!like) return { at: 0, paths: [pathTo(element)] };
    // React keeps two records of a part. After the code changed, one of them can still hold the component as it was.
    const sameComponent = (a: unknown[], b: unknown[]) => (a.length && b.length ? a.some((type) => b.includes(type)) : a.length === b.length);
    const matches = Array.from(document.body.querySelectorAll("*")).filter((each) => each === element || (fiberOf(each) && shown(each) && levels(each).some((other) =>
      like.whole
        ? other.whole && other.owner === like.owner && sameComponent(other.types, like.types)
        : other.site.url === like.site.url && other.site.line === like.site.line && other.site.column === like.site.column)));
    return { at: matches.indexOf(element), paths: matches.map(pathTo) };
  };
  // Counting looks at the whole page, and the pointer moves faster than that.
  let counted = { at: -Infinity, uses: new Map<string, number>() };
  const uses = () => {
    if (performance.now() - counted.at < 5000) return counted.uses;
    const uses = new Map<string, number>();
    document.body.querySelectorAll("*").forEach((each) => {
      if (fiberOf(each) && shown(each)) levels(each).forEach(({ whole, owner }) => { if (whole && owner) uses.set(owner, (uses.get(owner) ?? 0) + 1); });
    });
    counted = { at: performance.now(), uses };
    return uses;
  };
  /** A Button can be drawn by an inner part and used through a SaveButton. The one that shows most is the one people mean, and the outer one if they tie. */
  const best = (found: ReturnType<typeof levels>) => {
    const count = ({ whole, owner }: (typeof found)[number]) => (whole && owner ? uses().get(owner) ?? 1 : 0);
    return found.reduce((top, level, at) => (count(level) >= Math.max(1, count(found[top]!)) ? at : top), 0);
  };
  /** After the code changed or the page loaded again, the component is still there by name. */
  const named = (owner: string) => ({ at: -1, paths: Array.from(document.body.querySelectorAll("*")).filter((each) => fiberOf(each) && shown(each) &&
    levels(each).some((level) => level.whole && level.owner === owner)).map(pathTo) });
  const answer = (value: unknown) => window.dispatchEvent(new CustomEvent("studio-os-answer", { detail: stringify(value) }));
  window.addEventListener("studio-os-ask", (event) => {
    const element = event.target;
    if (!(element instanceof Element)) return;
    event.stopImmediatePropagation();
    try {
      const { ask, level, owner } = parse((event as CustomEvent).detail);
      if (ask === "alike") return answer(alike(level, element));
      if (ask === "named") return answer(named(owner));
      const found = levels(element);
      answer({
        levels: found.map(({ types, ...level }) => { void types; return level; }), best: found.length ? best(found) : 0, tag: element.tagName.toLowerCase(),
        text: ((element as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 80), classes: (element.getAttribute("class") ?? "").slice(0, 200),
      });
    } catch {
      answer(null);
    }
  }, true);
  /* eslint-enable @typescript-eslint/no-explicit-any */
}

export type Place = { file: string; line?: number };

type Sources = {
  root: string;
  /** The page's own address. Its files are only fetched from the same computer. */
  page: string;
  fetchText: (url: string) => Promise<string | null>;
  /** Every file Git knows in the repo. */
  files: () => string[];
};

/** Turns what the browser reports into a file of the repo. Says nothing when that is not certain. */
export function codeFinder({ root, page, fetchText, files }: Sources) {
  const texts = new Map<string, Promise<{ text: string; map: SourceMap | null } | null>>();

  const inRepo = (name: string): string | null => {
    let file = decodeURIComponent(name).replace(/[?#].*$/, "").replace(/^file:\/\//, "").replace(/^\/@fs(?=\/)/, "");
    if (path.isAbsolute(file) && file.startsWith(`${root}${path.sep}`)) file = path.relative(root, file).split(path.sep).join("/");
    // Bundlers put their own words in front, such as turbopack:///[project]/ or webpack://app/./
    file = file.replace(/^[a-z-]+:\/\/\/?/, "").replace(/^\([a-z-]+\)\//, "").replace(/^\[project\]\//, "").replace(/^(\.{0,2}\/)+/, "");
    if (!file || /(^|\/)node_modules\//.test(file)) return null;
    const known = files();
    if (known.includes(file)) return file;
    const ends = known.filter((each) => each.endsWith(`/${file}`));
    return ends.length === 1 ? ends[0]! : null;
  };

  const load = (url: string) => {
    let loading = texts.get(url);
    if (!loading) {
      loading = (async () => {
        const get = async (at: string) => {
          if (at.startsWith("file://")) {
            const file = decodeURIComponent(new URL(at).pathname);
            return path.resolve(file).startsWith(`${root}${path.sep}`) ? readFileSync(file, "utf8") : null;
          }
          return new URL(at).hostname === new URL(page).hostname ? fetchText(at) : null;
        };
        const text = await get(url).catch(() => null);
        if (text === null) return null;
        const link = [...text.matchAll(/\/[/*][#@] sourceMappingURL=(\S+)/g)].at(-1)?.[1];
        const inline = link && /^data:[^,]*;base64,(.+)$/.exec(link)?.[1];
        const json = inline ? Buffer.from(inline, "base64").toString("utf8") : link ? await get(new URL(link, url).href).catch(() => null) : null;
        return { text, map: json ? new SourceMap(JSON.parse(json)) : null };
      })().catch(() => null);
      texts.set(url, loading);
    }
    return loading;
  };

  return async (site: Site | undefined): Promise<Place | null> => {
    // The page says where its code is, so none of it is certain.
    if (typeof site?.url !== "string" || site.url.length > 2000) return null;
    const [line, column] = [site.line, site.column].map((each) => (Number.isInteger(each) && each! > 0 ? each : undefined));
    // A server component reports the file the server ran, behind a made-up address.
    const url = site.url.replace(/^(about|rsc):\/\/React\/[^/]+\//, "");
    if (!/^(https?|file):/.test(url)) {
      const file = inRepo(url);
      // webpack-internal names the file but counts lines in what it made of it.
      return file ? { file, ...(line && !url.startsWith("webpack-internal:") ? { line } : {}) } : null;
    }
    const loaded = await load(url.replace(/\?\d+$/, ""));
    if (loaded?.map && line) {
      const entry = loaded.map.findEntry(line - 1, (column ?? 1) - 1) as { originalSource?: string; originalLine?: number };
      if (entry?.originalSource) {
        // Vite names only the file itself. Its folder is in the address.
        const file = inRepo(entry.originalSource.includes("/") ? entry.originalSource : new URL(url).pathname);
        return file ? { file, line: entry.originalLine! + 1 } : null;
      }
    }
    const file = inRepo(new URL(url).pathname);
    return file ? { file } : null;
  };
}
