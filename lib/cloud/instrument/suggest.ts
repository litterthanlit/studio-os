import { suggestMount } from "./mount";
import type { CloudControl, CloudOption } from "../types";
import { digest } from "../edits";
import { presetObject, sceneInfo } from "./scene";
import type { Files, InstrumentSession } from "./bindings";

// Playable ranges for literal numeric GradientConfig fields. Never infer
// editable properties from a shader uniform name, a label or rendered pixels.
const ranges = new Map<string, [number, number, number]>([
  ["brightness", [0, 2, 0.01]],
  ["saturation", [0, 2, 0.01]],
  ["hueShift", [-180, 180, 1]],
  ["grain", [0, 0.5, 0.005]],
  ["vignette", [0, 1, 0.01]],
  ["speed", [0, 2, 0.01]],
  ["complexity", [1, 8, 1]],
  ["scale", [0.1, 3, 0.01]],
  ["distortion", [0, 1, 0.01]],
  ["softness", [0, 1, 0.01]],
  ["opacity", [0, 1, 0.01]],
]);

/** Returns a private proposal without applying it. The initial bytes round-trip
 * exactly, including formatting. Only propose controls for a confirmed file. */
export function suggestInstrument(files: Files, session: InstrumentSession): CloudOption | null {
  if (session.activeId !== null) return null;
  try {
    if (!session.route.startsWith("/_studio/scene/")) return suggestMount(files, session);
    const { name, preset } = sceneInfo(files, session);
    if (!session.paths.includes(preset)) return null;
    const source = Buffer.from(files[preset]).toString("utf8");
    const object = presetObject(source, name);
    const find = source.slice(object.start, object.end);
    if (
      !find.startsWith("{") ||
      !find.endsWith("}") ||
      find.length > 10_000 ||
      source.indexOf(find) !== source.lastIndexOf(find) ||
      find.includes("{{")
    )
      return null;
    const controls: CloudControl[] = [];
    const spans: { id: string; start: number; end: number }[] = [];
    function fields(node: typeof object, layer?: number) {
      // A computed key, duplicate or object spread can silently overwrite a
      // value. Don't advertise a knob for an ambiguous object.
      const keys = new Set<string>();
      for (const p of node.properties) {
        if (
          p.type !== "Property" ||
          p.key.type !== "Identifier" ||
          p.computed ||
          p.kind !== "init" ||
          p.shorthand ||
          keys.has(p.key.name)
        )
          return;
        keys.add(p.key.name);
      }
      for (const p of node.properties) {
        if (p.type !== "Property" || p.key.type !== "Identifier" || controls.length >= 8) continue;
        const key = p.key.name;
        if (key === "layers" && p.value.type === "ArrayExpression" && layer === undefined) {
          p.value.elements.forEach((v, i) => {
            if (v?.type === "ObjectExpression") fields(v, i + 1);
          });
          continue;
        }
        const range = ranges.get(key);
        if (!range || p.value.type !== "Literal" || typeof p.value.value !== "number") continue;
        const value = p.value.value;
        const [min, max, step] = range;
        const ticks = (value - min) / step;
        if (
          value < min ||
          value > max ||
          Math.abs(ticks - Math.round(ticks)) > 1e-6 ||
          source.slice(p.value.start, p.value.end) !== String(value)
        )
          continue;
        const id = (layer ? "layer" + layer + "-" : "") + key;
        const label =
          (layer && layer > 1 ? "Layer " + layer + " · " : "") +
          key[0].toUpperCase() +
          key.slice(1).replace(/[A-Z]/g, (c) => " " + c.toLowerCase());
        controls.push({ id, label, min, max, step, value, unit: key === "hueShift" ? "deg" : "number" });
        spans.push({ id, start: p.value.start - object.start, end: p.value.end - object.start });
      }
    }
    fields(object);
    if (!controls.length) return null;
    let replace = find;
    for (const { id, start, end } of spans.reverse())
      replace = replace.slice(0, start) + "{{" + id + "}}" + replace.slice(end);
    const id = "studio-" + digest([session.route, find, preset]).slice(0, 20);
    if (session.options.some((o) => o.id === id)) return null;
    return {
      id,
      title: "Tune " + name,
      summary: "Adjust the original shader settings.",
      controls,
      edits: [{ path: preset, find, replace }],
    };
  } catch {
    return null;
  }
}
