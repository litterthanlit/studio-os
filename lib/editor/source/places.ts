// Finds every place a component is used, from the code alone. Nothing is run. An app's own files are read once, and
// only the ones that lead to the changed component are looked at closely.
import { parse, type ParserPlugin } from "@babel/parser";
import type { PartId } from "../document";
import { keyOf, type Place, type Reach } from "../reach";
import { issues } from "./issues";
import { inspectComponents } from "./props";
import { readFile, type ReadPart } from "./read";

/** The app's own code by its path in the app. */
export type Sources = Record<string, string>;
export const readable = (file: string) => /(?:\.[cm]?[jt]sx?|(?:^|\/)[jt]sconfig\.json)$/.test(file) && !/\.(?:test|spec|stories|d)\.[cm]?[jt]sx?$/.test(file);

type Node = { type: string; start: number; end: number; [key: string]: unknown };
/** A file and one name declared at the top of it. */
type Top = { file: string; name: string };
type Link = { to: Top & { members?: string[] }; part?: ReadPart; spread?: boolean };
type Module = {
  file: string;
  parts: ReadPart[];
  tops: { name: string; start: number; end: number; links: Link[] }[];
  exports: Map<string, { local: string } | { file: string; name: string }>;
  stars: string[];
};

const node = (it: unknown) => (it && typeof (it as Node).type === "string" ? (it as Node) : undefined);
const nodes = (it: unknown) => (Array.isArray(it) ? it.filter((n): n is Node => !!node(n)) : []);
const nameOf = (it: unknown) => String(node(it)?.name ?? node(it)?.value ?? "");
const id = ({ file, name }: Top) => `${file}#${name}`;
const EVERY = "*";
const ENDS = ["", ".tsx", ".ts", ".jsx", ".js", ".mjs", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];

function join(from: string, step: string) {
  const path = from.split("/").filter(Boolean);
  for (const part of step.split("/")) {
    if (part === "..") {
      if (!path.length) return;
      path.pop();
    } else if (part && part !== ".") path.push(part);
  }
  return path.join("/");
}

/** Which of the app's files an import means. A package's own files aren't the app's. */
export function resolver(files: Sources) {
  const has = (path: string | undefined) => (path === undefined ? undefined : ENDS.map((end) => path + end).find((p) => Object.hasOwn(files, p) && !p.endsWith(".json")));
  const aliases: [string, string, string[]][] = [];
  let base: string | undefined;
  for (const config of ["tsconfig.json", "jsconfig.json"]) {
    if (!Object.hasOwn(files, config)) continue;
    const text = files[config].replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, s: string | undefined) => s ?? "").replace(/,(\s*[}\]])/g, "$1");
    try {
      const { baseUrl, paths = {} } = (JSON.parse(text) as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } }).compilerOptions ?? {};
      base = baseUrl === undefined ? undefined : join("", baseUrl);
      for (const [from, to] of Object.entries(paths)) {
        const [head, tail = ""] = from.split("*");
        aliases.push([head, tail, to.flatMap((t) => join(base ?? "", t) ?? [])]);
      }
    } catch {}
    break;
  }
  // The name most starters give their own folder, for a config that gets it from somewhere else.
  if (!aliases.length) aliases.push(["@/", "", ["*", "src/*"]]);
  const fileAt = (path: string | undefined) => has(path) ?? has(path?.replace(/\.[cm]?js$/, ""));
  return (from: string, spec: string) => {
    if (spec.startsWith(".")) {
      const at = from.split("/").slice(0, -1).join("/");
      return fileAt(join(at, spec));
    }
    for (const [head, tail, to] of aliases) {
      if (!spec.startsWith(head) || !spec.endsWith(tail)) continue;
      const rest = spec.slice(head.length, spec.length - tail.length);
      for (const t of to) {
        const found = has(t.replace("*", rest));
        if (found) return found;
      }
    }
    // Vite resolves a leading slash from the project root after applying aliases.
    if (spec.startsWith("/") && !spec.startsWith("//")) return fileAt(join("", spec));
    return base === undefined ? undefined : has(join(base, spec));
  };
}

// A bundler comment can precede the path. The parser below rules out interpolation.
const SPECS = /(?:\bfrom\s*|\b(?:import|require)\s*\(\s*|\bimport\s+)(?:\/\*(?:[^*]|\*(?!\/))*\*\/\s*)*["'`]([^"'`\n]+)["'`]/g;

function moduleOf(file: string, source: string, resolve: (from: string, spec: string) => string | undefined): Module {
  const plugins: ParserPlugin[] = /\.[cm]?tsx?$/.test(file) ? (/x$/.test(file) ? ["typescript", "jsx"] : ["typescript"]) : ["jsx"];
  const body = nodes((parse(source, { sourceType: "module", plugins }) as unknown as { program: Node }).program.body);
  const parts = /x$/.test(file) || plugins[0] === "jsx" ? readFile(source, file).parts : [];
  const local = new Map<string, { file: string; name: string }>();
  const exports: Module["exports"] = new Map();
  const stars: string[] = [];
  const tops: { name: string; it: Node }[] = [];
  const declare = (it: Node | undefined) => {
    if (!it) return [];
    const made = it.type === "VariableDeclaration" ? nodes(it.declarations).flatMap((d) => (node(d.id)?.type === "Identifier" ? [{ name: nameOf(d.id), it: d }] : []))
      : /^(?:Function|Class)Declaration$/.test(it.type) && it.id ? [{ name: nameOf(it.id), it }] : [];
    tops.push(...made);
    return made.map((m) => m.name);
  };
  for (const it of body) {
    const from = it.source ? resolve(file, nameOf(it.source)) : undefined;
    if (it.type === "ImportDeclaration") {
      if (from && it.importKind !== "type") for (const s of nodes(it.specifiers)) local.set(nameOf(s.local), { file: from, name: s.type === "ImportDefaultSpecifier" ? "default" : s.type === "ImportNamespaceSpecifier" ? EVERY : nameOf(s.imported) });
    } else if (it.type === "ExportAllDeclaration") from && stars.push(from);
    else if (it.type === "ExportNamedDeclaration") {
      for (const name of declare(node(it.declaration))) exports.set(name, { local: name });
      for (const s of nodes(it.specifiers)) if (!it.source) exports.set(nameOf(s.exported), { local: nameOf(s.local) });
      else if (from) exports.set(nameOf(s.exported), { file: from, name: s.type === "ExportNamespaceSpecifier" ? EVERY : nameOf(s.local) });
    } else if (it.type === "ExportDefaultDeclaration") {
      const [name] = declare(node(it.declaration));
      if (!name) tops.push({ name: "default", it: node(it.declaration)! });
      exports.set("default", { local: name ?? "default" });
    } else if (declare(it).length === 0) tops.push({ name: `run ${it.start}`, it });
  }
  for (const [name, at] of exports) if ("local" in at && local.has(at.local)) exports.set(name, local.get(at.local)!);

  const names = new Set(tops.map((t) => t.name));
  const drawn = new Map(parts.map((p) => [p.id, p]));
  // The place a tag starts is the same in both readings of the file.
  const opens = new Map([...drawn.values()].map((p) => [p.from, p]));
  const target = (name: string) => local.get(name) ?? (names.has(name) ? { file, name: `=${name}` } : undefined);
  const linksIn = (top: Node, own: string) => {
    const links: Link[] = [];
    const visit = (it: Node) => {
      if (/^TS(?!AsExpression|NonNull|Satisfies)/.test(it.type)) return;
      if (it.type === "JSXElement") {
        const open = it.openingElement as Node;
        let tag = open.name as Node;
        const members: string[] = [];
        while (tag.type === "JSXMemberExpression") {
          members.unshift(nameOf(tag.property));
          tag = tag.object as Node;
        }
        const to = target(nameOf(tag));
        if (to && (members.length || /^[A-Z_$]/.test(nameOf(tag)))) links.push({
          to: members.length ? { ...to, members } : to,
          part: opens.get(it.start),
          spread: nodes(open.attributes).some((a) => a.type === "JSXSpreadAttribute"),
        });
        for (const child of [...nodes(open.attributes), ...nodes(it.children)]) visit(child);
        return;
      }
      if (it.type === "Identifier") {
        const to = nameOf(it) !== own ? target(nameOf(it)) : undefined;
        if (to) links.push({ to });
        return;
      }
      if (it.type === "ImportExpression" || (it.type === "CallExpression" && (node(it.callee)?.type === "Import" || nameOf(it.callee) === "require"))) {
        const spec = node(it.source) ?? nodes(it.arguments)[0];
        const path = spec?.type === "StringLiteral" ? nameOf(spec)
          : spec?.type === "TemplateLiteral" && !nodes(spec.expressions).length ? source.slice(spec.start + 1, spec.end - 1) : undefined;
        const to = path && resolve(file, path);
        if (to) links.push({ to: { file: to, name: EVERY } });
      }
      for (const [key, value] of Object.entries(it)) {
        if (key === "loc" || key === "extra" || key.endsWith("Comments")) continue;
        // `card.Button` and `{ Button: 1 }` only share a name with it.
        if (!it.computed && ((it.type === "MemberExpression" && key === "property") || (/^Object(?:Property|Method)$/.test(it.type) && key === "key"))) continue;
        for (const child of Array.isArray(value) ? value : [value]) if (node(child)) visit(child as Node);
      }
    };
    visit(top);
    return links;
  };
  return { file, parts, exports, stars, tops: tops.map(({ name, it }) => ({ name, start: it.start, end: it.end, links: linksIn(it, name) })) };
}

/* Screens */

type Screen = { file: string; route: string; title: string };
const words = (step: string) => step.replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase());
const spaced = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);
function screenAt(file: string): Screen | undefined {
  const app = /^(?:src\/)?app\/(?:(.*)\/)?page\.[jt]sx?$/.exec(file);
  const old = app ? null : /^(?:src\/)?pages\/(?!api\/|_)(.*)\.[jt]sx$/.exec(file);
  if (!app && !old) return;
  const steps = (app ? (app[1] ?? "") : old![1].replace(/(?:^|\/)index$/, "")).split("/").filter((s) => s && !/^\(.*\)$|^@/.test(s));
  return { file, route: `/${steps.join("/")}`, title: steps.length ? steps.map(words).join(", ") : "Home" };
}
const FRAME = /^(?:src\/)?(?:app\/(?:.*\/)?(layout|template|loading|error|not-found|default)|pages\/(_app|_document))\.[jt]sx?$/;

const list = (all: string[]) => (all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`);
const titled = (file: string, name: string) => spaced(name === "default" ? file.split("/").pop()!.replace(/\.\w+$/, "").replace(/^./, (c) => c.toUpperCase()) : name);

/** Reads the app and answers for any set of parts. Keep one while the files stay the same.
 *  `framed` says that a page is drawn inside its own layouts, so a change to one can be shown on every page it holds. */
export function placesIn(files: Sources, framed = false) {
  const resolve = resolver(files);
  const modules = new Map<string, Module | null>();
  const read = (file: string) => {
    if (!modules.has(file)) {
      let it: Module | null = null;
      try {
        it = moduleOf(file, files[file], resolve);
      } catch {}
      modules.set(file, it);
    }
    return modules.get(file)!;
  };
  const code = Object.keys(files).filter((f) => !f.endsWith(".json"));
  const importers = new Map<string, Set<string>>();
  for (const file of code) for (const [, spec] of files[file].matchAll(SPECS)) {
    const to = resolve(file, spec);
    if (to) importers.set(to, (importers.get(to) ?? new Set()).add(file));
  }
  /** Which files could lead here, before any of them is read closely. */
  const nearby = (files: string[]) => {
    const near = new Set(files);
    for (const file of near) for (const by of importers.get(file) ?? []) near.add(by);
    return near;
  };
  /** Follows a name through files that only pass it on. */
  const found = ({ file, name, members = [] }: Link["to"], seen = new Set<string>()): Top[] => {
    // In <Kit.Actions.Pay />, each namespace selects just its next member.
    if (name === EVERY && members.length) return found({ file, name: members[0], members: members.slice(1) }, seen);
    if (name.startsWith("=")) return [{ file, name: name.slice(1) }];
    const key = `${file}#${name}#${members.join(".")}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const it = read(file);
    if (!it) return [];
    if (name === EVERY) {
      // A namespace also exposes named exports passed on by export *, but not their defaults.
      const names = new Set(it.exports.keys());
      const stars = new Set(it.stars);
      for (const star of stars) {
        const source = read(star);
        if (!source) continue;
        for (const n of source.exports.keys()) if (n !== "default") names.add(n);
        for (const next of source.stars) stars.add(next);
      }
      return [...names].flatMap((n) => found({ file, name: n }, seen));
    }
    const at = it.exports.get(name);
    if (at) return "local" in at ? [{ file, name: at.local }] : found({ ...at, members }, seen);
    return name === "default" ? [] : it.stars.flatMap((star) => found({ file: star, name, members }, seen));
  };
  const topOf = (part: PartId): Top | undefined => {
    const file = part.slice(0, part.indexOf("#"));
    const it = Object.hasOwn(files, file) ? read(file) : null;
    const at = it?.parts.find((p) => p.id === part)?.at;
    const top = at === undefined ? undefined : it!.tops.find((t) => t.start <= at && at <= t.end);
    return top && { file, name: top.name };
  };
  /** The component a use draws, when the app made it. */
  const usedBy = (part: PartId): Top | undefined => {
    for (const top of read(part.slice(0, part.indexOf("#")))?.tops ?? []) for (const link of top.links) if (link.part?.id === part) return found(link.to)[0];
  };
  /** Forwarding an ignored style is safe only when every use is known to omit it. */
  const canForwardStyle = (component: Top) => {
    const near = nearby([component.file]);
    for (const file of near) {
      const it = read(file);
      if (!it) return false;
      for (const top of it.tops) for (const { to, part, spread } of top.links) {
        if (!near.has(to.file) || (part?.inline.how === "none" && !spread)) continue;
        // A spread or a use outside JSX can supply a style that isn't visible here.
        if (found(to).some((used) => id(used) === id(component))) return false;
      }
    }
    return true;
  };
  const exportOf = ({ file, name }: Top) => {
    const names = [...(read(file)?.exports ?? [])].filter(([, at]) => "local" in at && at.local === name).map(([as]) => as);
    return names.includes("default") ? "default" : names[0];
  };

  /** Why this one can't be drawn by itself. */
  const reasons = new Map<string, string | undefined>();
  const whyNot = (top: Top, screen?: Screen) => {
    const key = screen ? keyOf({ file: screen.file, name: "default" }) : id(top);
    if (reasons.has(key)) return reasons.get(key);
    const name = exportOf(top);
    let why: string | undefined;
    if (!/\.[jt]sx$/.test(top.file) || !name || (name !== "default" && !/^[A-Z]/.test(name))) why = "It isn’t exported as a component, so Studio can’t draw it by itself.";
    else {
      const { props, issue } = inspectComponents(files[top.file], top.file)(name);
      const needs = props.filter((p) => p.required || (p.kind === "other" && !p.type)).map((p) => p.name).filter((p) => !/^(?:children|className|style|ref|on[A-Z].*)$/.test(p));
      if (issue) why = issue === "async" || issue === "server" ? "It loads its data on a server, which Studio doesn’t run here." : issues[issue];
      else if (screen && (/\[/.test(screen.route) || needs.length)) why = /\[/.test(screen.route) ? `It needs a real address, such as ${screen.route}.` : `It needs values from its address (${list(needs)}).`;
      else if (needs.length) why = `It needs values Studio doesn’t have (${list(needs)}).`;
    }
    reasons.set(key, why);
    return why;
  };

  function reachOf(parts: PartId[], here?: { file: string; name: string }): Reach {
    const seeds = new Map<string, Top>();
    for (const part of parts) for (const top of [topOf(part), usedBy(part)]) if (top) seeds.set(id(top), top);
    const near = nearby([...seeds.values()].map((s) => s.file));

    const users = new Map<string, { by: Top; part?: ReadPart }[]>();
    for (const file of near) for (const top of read(file)?.tops ?? []) for (const { to, part } of top.links) {
      if (!near.has(to.file)) continue;
      for (const used of found(to)) if (id(used) !== `${file}#${top.name}`) users.set(id(used), [...(users.get(id(used)) ?? []), { by: { file, name: top.name }, part }]);
    }
    const reached = new Map<string, { top: Top; down?: string }>([...seeds].map(([key, top]) => [key, { top }]));
    for (const [key] of reached) for (const { by } of users.get(key) ?? []) if (!reached.has(id(by))) reached.set(id(by), { top: by, down: key });

    /** Everything from here down to the change, the outermost first. */
    const chain = (key: string) => {
      const out: Top[] = [];
      for (let at: string | undefined = key; at !== undefined && !seeds.has(at); at = reached.get(at)!.down) out.push(reached.get(at)!.top);
      return out;
    };
    /** Every use of the change that shows up inside this one. */
    const usesUnder = (key: string) => {
      const inside = new Set([key]);
      for (const at of inside) {
        const { file, name } = reached.get(at)!.top;
        for (const link of read(file)?.tops.find((t) => t.name === name)?.links ?? []) for (const to of found(link.to)) if (reached.has(id(to)) && !seeds.has(at)) inside.add(id(to));
      }
      return [...seeds.keys()].filter((s) => inside.has(s)).flatMap((s) => (users.get(s) ?? []).filter(({ by, part }) => part && inside.has(id(by)) && !seeds.has(id(by))))
        .map(({ part }) => ({ part: part!.id, name: part!.name, file: part!.file, line: part!.line }));
    };

    const places: Place[] = [];
    const covered = new Set<string>();
    const cover = (key: string) => {
      const todo = [key];
      for (let at = todo.pop(); at !== undefined; at = todo.pop()) {
        if (covered.has(at)) continue;
        covered.add(at);
        const { file, name } = reached.get(at)!.top;
        for (const link of read(file)?.tops.find((t) => t.name === name)?.links ?? []) for (const to of found(link.to)) if (reached.has(id(to))) todo.push(id(to));
      }
    };
    const add = (place: Omit<Place, "id" | "uses">, key: string) => {
      const entry = place.file === reached.get(key)!.top.file ? key : keyOf({ file: place.file, name: "default" });
      const added = { id: place.draw && !place.route ? keyOf(place.draw) : entry, uses: usesUnder(key), ...place };
      places.push(added);
      cover(key);
      return added;
    };
    // A Next entry can re-export its default. Follow the declaration for uses and props,
    // but keep the entry file for its route, layout scope and identity.
    const reachedDefault = (file: string) => found({ file, name: "default" }).find((top) => reached.has(id(top)));
    const shown = new Set<string>();
    for (const file of near) {
      const screen = screenAt(file);
      const top = screen && reachedDefault(file);
      if (!screen || !top) continue;
      const key = id(top);
      shown.add(file);
      const why = whyNot(top, screen);
      const base = { title: screen.title, route: screen.route, file };
      if (!why) add({ ...base, draw: { file, name: "default", title: screen.title } }, key);
      else {
        const piece = chain(key).slice(1).find((t) => !whyNot(t));
        if (piece && here && keyOf({ file: piece.file, name: exportOf(piece)! }) === keyOf(here)) add({ ...base, why: `${why} The piece of it that changes is the one you have open.` }, key);
        else add({ ...base, ...(piece ? { draw: { file: piece.file, name: exportOf(piece)!, title: titled(piece.file, piece.name), because: why } } : { why }) }, key);
      }
    }
    const wrappers: { folder: string; place: Place; drawn: boolean }[] = [];
    for (const file of near) {
      const frame = FRAME.exec(file);
      const top = frame && reachedDefault(file);
      if (!frame || !top) continue;
      const kind = frame[1] ?? frame[2];
      const folder = file.slice(0, file.lastIndexOf("/"));
      const wraps = /^(layout|template|_app|_document)$/.test(kind);
      const place = add({ title: `${words(kind.replace("_", ""))} in ${folder}`, file, why: wraps ? "It wraps other screens, and Studio can’t draw what goes around a screen yet." : "The app only shows it in a certain moment, such as while loading." }, id(top));
      if (wraps) wrappers.push({ folder: folder + "/", place, drawn: framed && /^(?:layout|_app)$/.test(kind) && !inspectComponents(files[file], file)("default").issue });
    }
    // Next applies parent layouts even when the page never imports them. Match folders,
    // including route groups, before labelling a screen clear.
    const clear = new Map<string, Pick<Screen, "title" | "route">>();
    for (const file of code) {
      const screen = shown.has(file) || file === here?.file ? undefined : screenAt(file);
      if (!screen) continue;
      const holding = wrappers.filter(({ folder }) => file.startsWith(folder));
      const inherited = holding.map(({ place }) => place);
      if (inherited.length && holding.every((it) => it.drawn)) {
        const [top] = found({ file, name: "default" });
        const why = top ? whyNot(top, screen) : "Studio couldn’t read this screen.";
        places.push({ ...screen, id: keyOf({ file, name: "default" }), uses: inherited.flatMap((p) => p.uses), ...(why ? { why } : { draw: { file, name: "default", title: screen.title } }) });
      } else if (!inherited.length) clear.set(screen.route, { title: screen.title, route: screen.route });
      else places.push({
        ...screen, id: keyOf({ file, name: "default" }), uses: inherited.flatMap((p) => p.uses),
        why: `Studio can’t check what wraps this screen in ${list(inherited.map((p) => p.file))}.`,
      });
    }
    // The pages a layout holds say it all. The layout itself isn't one more place.
    for (const { folder, place, drawn } of wrappers) {
      if (!drawn || !code.some((file) => file.startsWith(folder) && screenAt(file))) continue;
      places.splice(places.indexOf(place), 1);
      // A page can also use it itself. The layout's use is on that page too.
      for (const page of places) if (page.route && page.file.startsWith(folder))
        page.uses = [...page.uses, ...place.uses.filter(({ part }) => !page.uses.some((use) => use.part === part))];
    }
    // A page and its parallel slots share one URL. An affected or unchecked slot
    // rules out a clear result for the whole route, regardless of file order.
    for (const place of places) if (place.route) clear.delete(place.route);
    // Used by something no screen leads to, or in an app without screens as files: the nearest thing that draws by itself.
    for (const seed of seeds.keys()) for (const { by } of users.get(seed) ?? []) {
      if (seeds.has(id(by)) || covered.has(id(by))) continue;
      let at = [id(by)];
      const seen = new Set(at);
      let drawn: string | undefined;
      while (at.length && !drawn) {
        drawn = at.find((key) => !whyNot(reached.get(key)!.top));
        at = drawn ? at : at.flatMap((key) => (users.get(key) ?? []).map((u) => id(u.by))).filter((key) => !seen.has(key) && seen.add(key));
      }
      const { file, name } = reached.get(drawn ?? id(by))!.top;
      if (drawn ? covered.has(drawn) : name.startsWith("run ")) continue;
      const title = titled(file, name);
      add({ title, file, ...(drawn ? { draw: { file, name: exportOf({ file, name })!, title } } : { why: whyNot({ file, name }) }) }, drawn ?? id(by));
    }
    const current = here && keyOf(here);
    const elsewhere = places.filter((p) => !p.draw || keyOf(p.draw) !== current);
    // An edit that stays on this page isn't in those other places, even when it was made along with one that is.
    const spread = new Set(elsewhere.flatMap((p) => p.uses).flatMap(({ part }) => { const top = usedBy(part); return top ? [id(top)] : []; }));
    return {
      parts: [...seeds.values()].flatMap(({ file, name }) => {
        const top = read(file)!.tops.find((t) => t.name === name)!;
        return read(file)!.parts.filter((p) => !p.use && top.start <= p.at && p.at <= top.end).map((p) => p.id);
      }),
      of: [...new Set([...seeds].filter(([key, { file }]) => !places.length || (spread.size ? spread.has(key) : users.has(key)) || (!!elsewhere.length && FRAME.test(file))).map(([, s]) => titled(s.file, s.name)))],
      places: elsewhere.sort((a, b) => Number(!!a.why) - Number(!!b.why) || a.title.localeCompare(b.title)),
      clear: [...clear.values()].sort((a, b) => a.route.localeCompare(b.route)),
    };
  }

  /** Whether another file's element also takes its look from this rule, so changing the rule would change that too. */
  const sharesRule = (part: ReadPart, sheet: string, name: string) => {
    const word = new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`);
    return code.some((file) => file !== part.file && word.test(files[file]) && !!read(file)?.parts.some((p) => p.classes.how === "written" &&
      (p.classes.modules.some((m) => m.file === sheet && m.name === name) || (!sheet.endsWith(".module.css") && p.classes.words.some((w) => w.text.split(/\s+/).includes(name))))));
  };
  /** The app's own components a file's default export draws, under the names other files import them by. */
  const drawnIn = (file: string) => {
    const [page] = found({ file, name: "default" });
    const top = page && read(page.file)?.tops.find((t) => t.name === page.name);
    return (top?.links ?? []).flatMap(({ to, part }) => (part ? found(to) : [])).flatMap((it) => { const name = exportOf(it); return name ? [{ file: it.file, name }] : []; });
  };
  return { reachOf, usedBy, topOf, sharesRule, canForwardStyle, drawnIn };
}
export type Places = ReturnType<typeof placesIn>;
