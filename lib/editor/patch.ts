/**
 * Changes to a design document as a list of paths and values. A hand edit and
 * an agent edit to different properties then combine, whatever the document
 * holds. Arrays whose items all have an `id` are matched by it, so a reorder
 * keeps edits on the right item. Every other array is one value.
 */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Step = { path: string[]; value?: Json };

type Obj = { [key: string]: Json };
type Item = Obj & { id: string };
const ORDER = "@";

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isKeyed = (v: unknown): v is Item[] =>
  Array.isArray(v) && v.every((x) => isObj(x) && typeof x.id === "string") && new Set(v.map((x) => x.id)).size === v.length;
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const unsafe = (key: string) => key === "__proto__" || key === "constructor" || key === "prototype";
const inEdits = (path: string[]) => (path[0] === "variants" || path[0] === "captures") && path[2] === "edits";

export function diff(from: Json | undefined, to: Json | undefined, path: string[] = []): Step[] {
  if (same(from, to)) return [];
  // Reset only the properties visible in this tab, even when the last one
  // disappears and the editor omits the entire part from its edits map.
  if (inEdits(path) && isObj(from) && (to === undefined || (isObj(to) && !Object.keys(to).length)))
    return Object.entries(from).flatMap(([key, value]) => diff(value, undefined, [...path, key]));
  // The empty style on a text-only edit is implicit. Sending it would replace
  // a style someone else added while the person was typing.
  if (inEdits(path) && path.length === 5 && path[4] === "style" && from === undefined && isObj(to) && !Object.keys(to).length)
    return [];
  // Clearing one of the document's own maps takes out what was in it, not what someone else puts there meanwhile.
  if (to === undefined) return path.length === 1 && isObj(from) ? Object.keys(from).map((key) => ({ path: [...path, key] })) : [{ path }];
  if (isKeyed(from) && isKeyed(to) && from.length + to.length > 0) {
    const steps: Step[] = [];
    const before = new Map(from.map((x) => [x.id, x]));
    const after = new Set(to.map((x) => x.id));
    for (const x of from) if (!after.has(x.id)) steps.push({ path: [...path, x.id] });
    for (const x of to) {
      const old = before.get(x.id);
      steps.push(...(old ? diff(old, x, [...path, x.id]) : [{ path: [...path, x.id], value: x }]));
    }
    const ids = to.map((x) => x.id);
    const reached = [...from.filter((x) => after.has(x.id)).map((x) => x.id), ...ids.filter((id) => !before.has(id))];
    if (!same(ids, reached)) steps.push({ path: [...path, ORDER], value: ids });
    return steps;
  }
  // A new object is recorded leaf by leaf, so two people can fill in different parts of it.
  if (isObj(to) && (isObj(from) || from === undefined) && Object.keys(to).length > 0) {
    const old = from ?? {};
    return [...new Set([...Object.keys(old), ...Object.keys(to)])].flatMap((key) => diff(old[key], to[key], [...path, key]));
  }
  return [{ path, value: to }];
}

/** Returns a new document. A step inside an item that no longer exists is dropped. */
export function patch<T>(doc: T, steps: readonly Step[]): T {
  const box: Obj = { doc: structuredClone(doc) as Json };
  const touched: [parent: Obj, key: string, part: boolean][] = [];
  for (const step of steps) {
    if (step.path.some(unsafe)) continue;
    let at: Json = box;
    const path = ["doc", ...step.path];
    const last = path.pop()!;
    for (const [depth, key] of path.entries()) {
      if (Array.isArray(at)) at = (at as Json[]).find((x) => isObj(x) && x.id === key) ?? null;
      else if (isObj(at)) {
        if (depth >= 4 && inEdits(step.path)) touched.push([at, key, depth === 4]);
        const next: Json | undefined = at[key];
        at = typeof next === "object" && next !== null ? next : step.value === undefined ? null : (at[key] = {});
      }
      if (at === null) break;
    }
    if (Array.isArray(at)) put(at, last, step.value);
    else if (isObj(at)) {
      if (step.value === undefined) delete at[last];
      else at[last] = structuredClone(step.value);
    }
  }
  // Remove empty style groups before their parent edits. Text-only edits
  // always carry a style map, even when the last style was just cleared.
  for (const [parent, key, part] of touched.reverse()) {
    const item = parent[key];
    if (!isObj(item)) continue;
    if (part && item.text !== undefined) item.style ??= {};
    else if (part && isObj(item.style) && !Object.keys(item.style).length) delete item.style;
    if (!Object.keys(item).length) delete parent[key];
  }
  return box.doc as T;
}

function put(list: Json[], id: string, value: Json | undefined) {
  if (id === ORDER) {
    const rank = new Map((Array.isArray(value) ? value : []).map((x, i) => [x, i]));
    const at = (x: Json) => rank.get(isObj(x) ? x.id : null) ?? rank.size;
    list.sort((a, b) => at(a) - at(b));
    return;
  }
  const index = list.findIndex((x) => isObj(x) && x.id === id);
  if (value === undefined) {
    if (index >= 0) list.splice(index, 1);
  } else if (isObj(value) && value.id === id) {
    if (index >= 0) list[index] = structuredClone(value);
    else list.push(structuredClone(value));
  }
}

/** True when one path is the other, or contains it. */
export const touches = (a: readonly string[], b: readonly string[]) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return false;
  return true;
};

/** Every property a step changes. Removing a part changes each thing that was set in it. */
export function reach(doc: Json, step: Step): string[][] {
  if (step.value !== undefined) return [step.path];
  let at: Json | undefined = doc;
  for (const key of step.path) at = Array.isArray(at) ? at.find((x) => isObj(x) && x.id === key) : isObj(at) ? at[key] : undefined;
  const leaves = (value: Json | undefined, path: string[]): string[][] =>
    isObj(value) && Object.keys(value).length ? Object.entries(value).flatMap(([key, v]) => leaves(v, [...path, key])) : [path];
  return [step.path, ...leaves(at, step.path)];
}
