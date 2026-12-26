import { parse, type Expression } from "acorn";
import { applyEdits, digest, editable, exactEdits } from "../edits";
import type { CloudControl, CloudOption } from "../types";
import { unsupported, type Binding, type Files, type InstrumentSession } from "./bindings";
import type { InstrumentProgram } from "./types";

type Scope = Pick<InstrumentSession, "paths" | "rootPath" | "route">;
function properties(node?: Expression | null) {
  if (node?.type !== "ObjectExpression") unsupported();
  const result = new Map<string, Expression>();
  for (const p of node.properties) {
    if (
      p.type !== "Property" ||
      p.key.type !== "Identifier" ||
      p.computed ||
      p.shorthand ||
      p.kind !== "init" ||
      p.method ||
      result.has(p.key.name)
    )
      unsupported();
    result.set(p.key.name, p.value);
  }
  return result;
}

function literal(node?: Expression) {
  if (node?.type !== "Literal") unsupported();
  return node.value;
}
function numeric(node?: Expression | null) {
  if (!node) unsupported();
  const negative = node.type === "UnaryExpression" && node.operator === "-";
  const value = literal(negative ? node.argument : node);
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 10_000) unsupported();
  return negative ? -value : value;
}

/** Never resolve a module from the filesystem. Only the exact confirmed file
 * and route are eligible, and its manifest must be static on the pinned base. */
function readMount(files: Files, { paths, rootPath, route }: Scope) {
  const root = rootPath ? rootPath + "/" : "";
  const matches = paths.filter((p) => p === root + "studio.live.js" || p === root + "src/studio.live.js");
  const path = matches[0];
  if (
    matches.length !== 1 ||
    !editable(path, rootPath) ||
    !Object.hasOwn(files, path) ||
    !/^\/(?!\/)[\w/.-]{0,255}$/.test(route) ||
    route.startsWith("/_studio/")
  )
    unsupported();
  const data = Buffer.from(files[path]);
  const source = data.toString("utf8");
  if (data.length > 200_000 || data.includes(0) || !data.equals(Buffer.from(source))) unsupported();
  const { body } = parse(source, { ecmaVersion: "latest", sourceType: "module" });
  if (
    body.length !== 2 ||
    body[0].type !== "ExportNamedDeclaration" ||
    body[0].declaration?.type !== "VariableDeclaration" ||
    body[0].declaration.kind !== "const" ||
    body[0].declaration.declarations.length !== 1 ||
    body[1].type !== "ExportNamedDeclaration" ||
    body[1].declaration?.type !== "FunctionDeclaration"
  )
    unsupported();
  const declaration = body[0].declaration.declarations[0];
  const fn = body[1].declaration;
  if (
    declaration.id.type !== "Identifier" ||
    declaration.id.name !== "instrument" ||
    fn.id.name !== "mountStudio" ||
    fn.async ||
    fn.generator ||
    fn.params.length !== 2 ||
    fn.params.some((p) => p.type !== "Identifier")
  )
    unsupported();
  const entry = properties(declaration.init);
  const selector = literal(entry.get("canvas"));
  const width = literal(entry.get("width"));
  const height = literal(entry.get("height"));
  const seekable = literal(entry.get("seekable"));
  if (
    entry.size !== 8 ||
    literal(entry.get("version")) !== 1 ||
    literal(entry.get("route")) !== route ||
    typeof selector !== "string" ||
    !/^#[A-Za-z][\w-]{0,80}$/.test(selector) ||
    (width !== 640 && width !== 1280) ||
    height !== (width * 5) / 8 ||
    typeof seekable !== "boolean"
  )
    unsupported();
  const values = entry.get("controls");
  if (!values || values.end - values.start > 10_000) unsupported();
  const fields = properties(values);
  const ranges = properties(entry.get("ranges"));
  if (!fields.size || fields.size > 8 || fields.size !== ranges.size) unsupported();
  const controls: CloudControl[] = [];
  let at = values.start;
  let replace = "";
  for (const [id, node] of fields) {
    const range = ranges.get(id);
    if (
      !/^[a-zA-Z][\w]{0,42}$/.test(id) ||
      id === "constructor" ||
      id === "prototype" ||
      range?.type !== "ArrayExpression" ||
      range.elements.length !== 3
    )
      unsupported();
    const [min, max, step] = range.elements.map((n) => numeric(n?.type === "SpreadElement" ? unsupported() : n));
    const value = numeric(node);
    const ticks = (value - min) / step;
    if (
      value < min ||
      value > max ||
      min >= max ||
      step < 0.0001 ||
      step > max - min ||
      Math.abs(ticks - Math.round(ticks)) > 1e-6 ||
      source.slice(node.start, node.end) !== String(value)
    )
      unsupported();
    const label = (id[0].toUpperCase() + id.slice(1).replace(/[A-Z]/g, (c) => " " + c.toLowerCase())).slice(0, 60);
    controls.push({ id, label, min, max, step, unit: "number", value });
    replace += source.slice(at, node.start) + "{{" + id + "}}";
    at = node.end;
  }
  const renderer = source.slice(fn.start, fn.end);
  if (/\b(?:import|window|document|requestAnimationFrame|fetch|__studioValues)\b/.test(renderer)) unsupported();
  if (seekable && /\b(?:performance|Date|crypto|random)\b/.test(renderer)) unsupported();
  const find = source.slice(values.start, values.end);
  replace += source.slice(at, values.end);
  const signature = source.slice(0, values.start) + replace + source.slice(values.end);
  return {
    path,
    source,
    selector,
    width,
    height,
    seekable,
    controls,
    find,
    replace,
    signature,
    renderer,
    manifest: source.slice(declaration.init!.start, declaration.init!.end),
    start: values.start,
    end: values.end,
  };
}

export function suggestMount(files: Files, session: InstrumentSession): CloudOption | null {
  const { path, source, controls, find, replace } = readMount(files, session);
  if (find.includes("{{") || source.indexOf(find) !== source.lastIndexOf(find)) return null;
  const id = "studio-" + digest([session.route, find, path]).slice(0, 20);
  if (session.options.some((o) => o.id === id)) return null;
  return {
    id,
    title: "Tune the artwork",
    summary: "Play the controls supplied by this project.",
    controls,
    edits: [{ path, find, replace }],
  };
}

// A submitted range may narrow an app's bounds but never extend them. Require
// direct numeric bindings so all slider positions represent legal source values.
function checkRanges(object: string, controls: CloudControl[], option?: CloudOption) {
  const [statement] = parse("(" + object + ")", { ecmaVersion: "latest" }).body;
  if (statement.type !== "ExpressionStatement") unsupported();
  const entries = properties(statement.expression);
  const onGrid = (n: number) => Math.abs(n - Math.round(n)) <= 1e-6;
  for (const { id, min, max, step } of controls) {
    const node = entries.get(id);
    if (node?.type !== "MemberExpression") {
      numeric(node);
      continue;
    }
    if (!node.computed || node.property.type !== "Literal") unsupported();
    const key = node.property.value;
    const range = option?.controls.find((c) => c.id === key);
    if (
      node.object.type !== "Identifier" ||
      node.object.name !== "__studioValues" ||
      !range ||
      range.min < min ||
      range.max > max ||
      !onGrid((range.min - min) / step) ||
      !onGrid(range.step / step)
    )
      unsupported();
  }
}

// A source edit may bind any control ID. The actual mounting function, schema,
// ranges, route and all other source stay byte-identical to the approved base.
export function mountProgram(binding: Binding, session: InstrumentSession, original: Files): InstrumentProgram {
  const base = readMount(original, session);
  const next = binding.exact === original ? base : readMount(binding.exact, session);
  const option = session.options.find((o) => o.id === session.activeId);
  if (base.signature !== next.signature || option?.edits.some((e) => e.path !== base.path)) unsupported();
  const marked = Buffer.from(binding.marked[base.path]).toString("utf8");
  if (!marked.startsWith(base.source.slice(0, base.start)) || !marked.endsWith(base.source.slice(base.end)))
    unsupported();
  const object = binding.bind(marked.slice(base.start, marked.length - (base.source.length - base.end)));
  checkRanges(object, base.controls, option);
  const source = `(canvas, __studioValues) => {
    "use strict";
    const instrument = ${next.manifest};
    ${next.renderer}
    const current = () => (${object});
    const values = current();
    const draw = mountStudio(canvas, values);
    return timeMs => {
      Object.assign(values, current());
      return draw(timeMs) === true;
    };
  }`;
  parse("(" + source + ")", { ecmaVersion: "latest" });
  return {
    kind: "canvas",
    source,
    controls: binding.controls,
    canvasSelector: next.selector,
    width: next.width,
    height: next.height,
    timeMs: 1000,
    isSeekable: next.seekable,
  };
}

export function mountSelector(files: Files, scope: Scope, option: CloudOption) {
  const mount = readMount(files, scope);
  if (!mount.seekable) return null;
  // A direct runtime request cannot introduce a fresh opt-in via an edit.
  // Only edits fully contained in the existing numeric controls are eligible.
  const inverse = exactEdits(option).map(({ path, find, replace }) => {
    if (path !== mount.path || !replace) unsupported();
    return { path, find: replace, replace: find };
  });
  const original = readMount(applyEdits(files, scope, inverse), scope);
  return original.signature === mount.signature ? mount.selector : null;
}
