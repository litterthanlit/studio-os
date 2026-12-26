import type { App } from "../../../packages/instrument/src/app";
import { readColor } from "../../../packages/instrument/src/color";
import { cellsOf } from "../../../packages/instrument/src/control";
import { HEX } from "../../../packages/instrument/src/lift";
import type { Cell, Control, Part, Sheet } from "../../../packages/instrument/src/types";
import { inlineDrawing } from "../adaptive/inline";

const motion = /\b(speed|rate|drift|twist|spin|gravity|swirl|decay|sway|flow|pulse|turbulence|attraction|velocity|rotation)$/;
const light = /\b(glow|bloom|brightness|intensity|exposure|contrast|blur|opacity|alpha|softness|shine|shade)$/;
const shape = /\b(spread|radius|size|width|height|amplitude|scale|zoom|weight|density|distance|strength|angle|depth|stretch|thickness|roughness)$/;
const space = /\b(gap|padding|spacing|margin)$/;
const typography = /\b(line height|letter spacing|font size|font weight)$/;
const generic = /^(settings|config|params|options|uniforms|style|value|values|data|main|scene|shader|vertex|fragment|frame|constructor|init|setup|run|animate|tick|loop)$/;

function words(name: string) {
  return name.replace(/^[uv]_?(?=[A-Z])/, "").replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").replace(/[^a-zA-Z]+/g, " ").trim().toLowerCase();
}

function subject(cell: Cell, source: string) {
  if (cell.lang === "css") {
    // Only recognize known roles. Never copy arbitrary attribute values or
    // state tests into a label.
    if (/^h[1-6](?:,\s*h[1-6])+$/i.test(cell.inside)) return "heading";
    if (/^(?:input|select|textarea)(?:,\s*(?:input|select|textarea))+$/i.test(cell.inside)) return "field";
    if (cell.inside.includes(",")) return "";
    const role = /\[role\s*=\s*["']?(tab|tablist|tabpanel|menu|toolbar|button|dialog|listbox)["']?\](?:\[[^\]]*\])*$/i
      .exec(cell.inside)?.[1].toLowerCase();
    if (role) return role === "tablist" ? "tab bar" : role === "tabpanel" ? "tab panel" : role;
    const element = cell.inside.replace(/\[[^\]]*\]/g, "").split(/[\s>+~]+/).at(-1)?.split(":")[0] ?? "";
    if (/^h[1-6]$/i.test(element)) return element === "h1" ? "headline" : "subheading";
    if (/^textarea$/i.test(element)) return "text area";
    if (/^(?:body|html)$/i.test(element)) return element === "html" && cell.name === "font-size" ? "base" : "page";
    if (/^(a|p|ol|ul)$/i.test(element)) return element === "a" ? "link" : element === "p" ? "paragraph" : "list";
    return words(element.split(/[.#]/).at(-1)!);
  }
  if (cell.lang === "glsl" && /^(?:vertex|fragment)Shader$/.test(cell.inside)) {
    // Inside a shader literal the lifter knows the property, but a material
    // assignment can identify what owns an otherwise anonymous size or speed.
    const before = source.slice(Math.max(0, cell.start - 4096), cell.start);
    const declaration = before.slice(0, before.lastIndexOf("`"));
    const owner = /\b(\w+)\s*=\s*new\s+(?:\w+\.)?(?:Raw)?ShaderMaterial\s*\(\s*\{[^;`]*$/.exec(declaration);
    if (owner) return words(owner[1]).replace(/\bmaterial$/, "").trim();
  }
  const owner = words(cell.inside.split(".").at(-1)!).replace(/^(?:create|build|draw|paint|render|update|make|set)\b */, "")
    .replace(/\b(?:vertex|fragment) shader$/, "").trim();
  return generic.test(owner) || owner.length < 2 ? "" : owner;
}

function describe(cell: Cell, source: string) {
  const before = source.slice(Math.max(0, cell.start - 160), cell.start);
  if (cell.lang === "css" && (cell.inside.startsWith("@") ||
    (cell.kind === "number" && /\b\w+\([^;{}]*$/.test(before)))) return;
  const names = cell.name.split(".").map(words).filter(s => s.length > 1 && !generic.test(s));
  let effect = names.pop() ?? "";
  if (cell.lang === "css" && /\b\w$/.test(effect)) return;
  let score = 0;
  if (cell.lang === "glsl" && effect === "gl frag color") {
    // In a final color expression, prefer a named gain to constants in
    // pow(), clamp(), the alpha channel or the individual RGB coordinates.
    const gain = words(/\b(\w+)\s*\*\s*$/.exec(before)?.[1] ?? "");
    if (!light.test(gain)) return;
    effect = gain;
    score = 3;
  } else if (cell.lang === "glsl" && (/\b(?:pow|clamp|vec[234])\([^;]*$/.test(before) || /\bseed\.\w+\s*\*\s*$/.test(before))) {
    return;
  } else if (cell.lang === "js" && effect === "arc") {
    // Only a direct third argument is known to be a radius.
    if (!/\barc\(\s*[^,()]*,[^,()]*,\s*$/.test(before)) return;
    effect = "radius";
  }
  if (cell.clock) {
    if (!effect || /^(sin|cos|tan|time)$/.test(effect)) effect = names.pop() ?? "motion";
    if (effect === "breathe") effect = "breathing";
    if (!/\b(speed|rate)$/.test(effect)) effect += " speed";
  }
  if (cell.kind === "color") {
    effect = effect.replace(/\b(color|colour|style|hex)$/, "").trim();
    if (cell.lang === "css" && cell.name === "color") effect = "text";
    if (!effect) effect = names.pop() ?? "";
  } else if (!effect || /\b(count|length|rows|columns|steps|resolution|segments|iterations|index|capacity|seed)$/.test(effect)) {
    return;
  }

  const family = cell.kind === "color" ? "color" : light.test(effect) ? "light" : motion.test(effect) ? "motion"
    : typography.test(effect) ? "type" : space.test(effect) ? "spacing" : shape.test(effect) ? "shape" : "";
  if (family) score += family === "color" ? 4 : 6;
  else if (cell.lang === "css" && /^(?:--|(?:border|outline)-|(?:letter|word)-spacing|(?:margin|padding)-)/.test(cell.name)) score += 3;
  else if (cell.lang === "js" && !cell.inside && !/\w+\s*\([^;]*$/.test(before) &&
      !/\b(time|cursor|buffer|array|matrix|version|positions|vertices|pixels)$/.test(effect) &&
      !Number.isInteger(cell.value)) score += 1;
  else return;

  // Prefer an object such as halo.radius over a generic containing draw().
  // The slot and source identity always come from the lift, never the label.
  const owner = names.at(-1) ?? subject(cell, source);
  if (effect === "line width" || effect === "shadow blur") score++;
  if (cell.lang === "css" && /^(font size|gap|border radius|padding)$/.test(effect)) score++;
  if (cell.lang === "css") {
    if (/^(html|body)$/i.test(cell.inside)) score--;
    effect = effect.replace(/^(padding|margin) (left|right|top|bottom)$/, "$2 $1")
      .replace(/^box shadow$/, "shadow").replace(/^min /, "minimum ").replace(/^max /, "maximum ");
  }
  effect = effect.replace(/^gl point size$/, "point size").replace(/^border radius$/, "corner radius")
    .replace(/\bgap$/, "spacing").replace(/\balpha$/, "opacity").replace(/\bbg$/, "background");
  if (owner && effect === "font size") effect = "text size";
  const name = owner && !effect.startsWith(owner) ? owner + " " + effect : effect;
  if (/^(?:init|create|build|setup)/i.test(cell.inside)) score--;
  return { name: name.trim(), effect, score, family };
}

function amount(cell: Cell, effect: string): Part | undefined {
  const base = Number(cell.value);
  if (!Number.isFinite(base) || Math.abs(base) > 4096) return;
  const opacity = /\bopacity$/.test(effect);
  const fraction = motion.test(effect) ? 0.65 : /\b(?:font size|text size|zoom)$/.test(effect) ? 0.2 : 0.45;
  const reach = Math.abs(base) * fraction || 0.4;
  const low = Math.max(opacity ? 0 : -4096, base - reach);
  const high = Math.min(opacity ? (cell.unit === "%" ? 100 : 1) : effect === "font weight" ? 1000 : 4096, base + reach);
  // A slider rests in the middle. Both directions must do something and
  // a unitless CSS zero can't be safely turned into a non-zero length.
  if (!(low < base && high > base) || (base === 0 && !motion.test(effect))) return;
  return { cell: cell.id, low, high };
}

type Choice = { cell: Cell; control: Control; family: string; score: number };

// A standalone drawing may paint once, then never schedule another frame.
// Only retry a named synchronous painter that redraws the canvas, with its own
// last arguments inside the sandbox. Never replay a boot or event handler.
function painters(app: App, sourceOf: (file: string) => string) {
  const file = app.cells.values().next().value?.file;
  const replay = new Map<string, string>();
  if (!file || !/\.html$/i.test(file)) return replay;
  const script = inlineDrawing(sourceOf(file))?.source;
  if (!script || /\brequestAnimationFrame\b/.test(script)) return replay;
  for (const [, name] of script.matchAll(/(?:^|[;{}])[ \t]*function\s+((?:draw|render|paint)\w*)\s*\(/gim)) {
    const call = app.calls.get(file + "#" + name + "()");
    if (!call || !call.calls.some(c => /^(clearRect|fillRect|putImageData)$/.test(c))) continue;
    if (call.calls.some(c => /^(fetch|open|setTimeout|setInterval|addEventListener|postMessage|send|submit|appendChild)$/.test(c))) continue;
    replay.set(name, call.id);
  }
  return replay;
}

function choice(cell: Cell, source: string): Choice | undefined {
  if (cell.id.length > 420) return;
  const description = describe(cell, source);
  if (!description) return;
  const { effect, family, score } = description;
  let title = description.name;
  let part: Part;
  if (cell.kind === "color") {
    if (typeof cell.value === "string" && !HEX.test(cell.value)) return;
    const { rgb, alpha } = readColor(cell.value);
    if (alpha === "00") return;
    if (Math.max(...rgb) - Math.min(...rgb) < 0.08) {
      if (rgb[0] === 0 || rgb[0] === 1) return;
      title += " lightness";
      part = { color: cell.id, low: { light: 0.6 }, high: { light: 1.4 } };
    } else {
      title += " hue";
      part = { color: cell.id, low: { turn: -100 }, high: { turn: 100 } };
    }
  } else {
    const range = amount(cell, effect);
    if (!range) return;
    part = range;
  }
  title = title.trim();
  if (!title || title.length > 40) return;
  const label = title[0].toUpperCase() + title.slice(1);
  return { cell, control: { id: "c" + cell.slot, label, parts: [part] }, family, score };
}

/** A shortlist only. Chromium must still see both ends, a clean reset and
 * the same result after a fresh start before a control reaches the player. */
export function candidates(app: App, sourceOf: (file: string) => string): Sheet {
  const replay = painters(app, sourceOf);
  const choices: Choice[] = [];
  let previous: Cell | undefined;
  for (const cell of app.cells.values()) {
    const source = sourceOf(cell.file);
    const next = choice(cell, source);
    if (!next) continue;
    if (replay.has(cell.inside)) next.score += 5;
    const last = choices.at(-1);
    // Keep proportional sides of a single CSS shorthand together. Never
    // couple independent declarations just because they have the same name.
    if (cell.lang === "css" && /^(?:margin|padding|gap|border-radius)$/.test(cell.name) &&
      last && last.control.parts.length < 4 && previous?.file === cell.file &&
      previous.name === cell.name && previous.unit === cell.unit &&
      /^\s+$/.test(source.slice(previous.end + (cell.unit?.length ?? 0), cell.start))) {
      last.control.parts.push(...next.control.parts);
    } else choices.push(next);
    previous = cell;
  }

  // Give each effect and each styled target a turn before probing another
  // dimension of the same element. Within a tie keep stable source order.
  const labels = new Set<string>();
  const rounds = new Map<string, number>();
  const ordered = choices.sort((a, b) => b.score - a.score).flatMap(({ cell, control, family }) => {
    if (labels.has(control.label)) return [];
    labels.add(control.label);
    const key = (replay.get(cell.inside) ?? cell.file) + ":" + family + (cell.lang === "css" ? ":" + cell.inside : "");
    const round = rounds.get(key) ?? (replay.size && !replay.has(cell.inside) ? 3 : 0);
    rounds.set(key, round + 1);
    return [{ control, round }];
  }).sort((a, b) => a.round - b.round);
  const controls = ordered.slice(0, 12).map(c => c.control);
  const bindings: Sheet["bindings"] = {};
  for (const control of controls) for (const id of control.parts.flatMap(cellsOf)) {
    const cell = app.cells.get(id)!;
    const call = replay.get(cell.inside);
    bindings[id] = call ? { how: "replay", call } : { how: cell.lang === "js" ? "owner" : "live" };
  }
  return { version: 1, title: "Play", controls, bindings, limits: {} };
}
