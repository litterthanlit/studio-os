// Which part a click means, and how the full inspector reads and changes one. No DOM and no React.
import { same } from "../../lib/editor/document";

/** A part chosen in the layers list has no place on screen until the page says where it is. */
const box = (spot) => spot.box && [spot.box.x, spot.box.y, spot.box.w, spot.box.h].join();

/**
 * A button inside a screen is meant as that one button, not as the code every button shares. A second click goes in.
 * `path` runs from the innermost part outwards, and a component's use comes right after the element it draws.
 */
export function pick(all, parts, now, deeper = false) {
  // Only Studio knows about a lent one. The component is the same everywhere until someone says “Only here”.
  const path = all.filter((s) => !s.lent);
  if (!path.length) return null;
  const files = new Set([parts[path[0].part]?.file]);
  let at = 0;
  for (let i = 1; i < path.length - 1; i += 1) {
    const { file } = parts[path[i].part] ?? {};
    if (box(path[i]) === box(path[i - 1]) && isUse(path[i].part) && !files.has(file)) {
      at = i;
      break;
    }
    files.add(file);
  }
  const held = path.findIndex((s) => s.part === now?.part && s.copy === now?.copy);
  if (deeper && held > 0) {
    let next = held - 1;
    while (next > 0 && box(path[next]) === box(path[held])) next -= 1;
    return path[next];
  }
  return path[at];
}
export const isUse = (id) => /^[A-Z]/.test(tagOf(id)) || tagOf(id).includes(".");
const tagOf = (id) => id.slice(id.indexOf("#") + 1).split(".").slice(1, -1).join(".");

/** The use of a component and the element it draws are one thing on screen, and two places in the code. */
export function scopesOf(path, id) {
  const at = path.findIndex((s) => s.part === id);
  if (at < 0) return null;
  const [use, own] = isUse(id) ? [at, at - 1] : [at + 1, at];
  if (!path[use] || !path[own] || !isUse(path[use].part) || isUse(path[own].part) || !path[use].box || box(path[use]) !== box(path[own])) return null;
  return { use: path[use], own: path[own] };
}

const merged = (look, edit) => ({
  ...look,
  ...edit,
  ...(edit.padding && typeof edit.padding === "object" ? { padding: { ...look.padding, ...edit.padding } } : {}),
});
export const nodeOf = (id, name, look, edit, text) => ({
  id,
  type: text ? "text" : "frame",
  name,
  style: merged(look, edit?.style ?? {}),
  ...(text ? { content: { text: edit?.text ?? text } } : {}),
});

/** Only the fields a hand changed. `null` goes back to what the code says. */
export function changed(before, after) {
  const set = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (same(before[key], after[key])) continue;
    const inner = ["padding", "states", "hover", "active", "focus"].includes(key) && isObject(after[key]);
    set[key] = inner ? changed(isObject(before[key]) ? before[key] : {}, after[key]) : (after[key] ?? null);
  }
  return set;
}
const isObject = (it) => typeof it === "object" && it !== null && !Array.isArray(it);
