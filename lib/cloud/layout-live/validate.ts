import { z } from "zod";
import type { CloudOption, RenderInput } from "../types";
import { exactEdits } from "../edits";
import { layoutSlots, policy } from "./extract.mjs";

type Node = [parent: number, tag: string, attrs: Record<string, string> | string];
type Binding = {
  id: string;
  index: number[];
  selector?: string;
  name: string;
  prefix: string;
  suffix: string;
  min: number;
  max: number;
  step: number;
  value: number;
};

export type LayoutLive = {
  width: 1280;
  height: 800;
  scrollY: number;
  nodes: Node[];
  styles: string[];
  ids: string[];
  bindings: Binding[];
};

// A small agent edit may start in the middle of a rule. Recover its selector
// only from an unambiguous exact replacement in the confirmed candidate. This
// private context never travels to the view or back into a session record.
export function layoutOptionForSource(files: RenderInput["files"], option: CloudOption): CloudOption {
  const resolved = exactEdits(option);
  const edits = option.edits.map((edit, i) => {
    const bytes = files[edit.path];
    const needle = resolved[i].replace;
    if (!bytes || bytes.byteLength > 4_000_000 || !needle || !edit.replace.includes("{{")) return edit;
    const source = Buffer.from(bytes).toString("utf8");
    const start = source.indexOf(needle);
    if (start < 0 || start !== source.lastIndexOf(needle)) return edit;
    const end = start + needle.length;
    const before = source.slice(Math.max(start - 2048, 0), start);
    const after = source.slice(end, end + 128);
    // Do not mistake unrelated template expressions for controls.
    if ([before, after].some(s => /\{\{[\w-]+\}\}/.test(s))) return edit;
    return { ...edit, replace: before + edit.replace + after };
  });
  return { ...option, edits };
}

const input = z.strictObject({
  width: z.literal(1280),
  height: z.literal(800),
  scrollY: z.number().int().min(0).max(40_000),
  styles: z.array(z.string()).max(100),
  nodes: z.array(z.tuple([z.number().int(), z.string(), z.unknown()])).min(2).max(policy.maxNodes),
  locations: z.array(z.array(z.number().int().min(0).max(policy.maxNodes)).min(1).max(24).nullable()).max(32),
});

const unsafe = new RegExp(policy.unsafe, "i");
const png = /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/;

function pixels(src: string) {
  if (!png.test(src)) return Infinity;
  const header = Buffer.from(src.slice(22, 54), "base64");
  if (header.length !== 24 || header.toString("ascii", 12, 16) !== "IHDR") return Infinity;
  const width = header.readUInt32BE(16);
  const height = header.readUInt32BE(20);
  return width && height && width <= 1600 && height <= 1600 ? width * height : Infinity;
}

// Treat all sandbox output as untrusted. Only inert tags, raster pixels and
// CSS data enter the opaque frame. Controls are re-derived from the approved
// option, never taken from a page-supplied expression.
export function validateLayoutLive(raw: unknown, option: CloudOption): LayoutLive | null {
  if (!raw || typeof raw !== "object" || Buffer.byteLength(JSON.stringify(raw)) > policy.max) return null;
  const parsed = input.safeParse(raw);
  if (!parsed.success) return null;
  const { nodes: source, styles, width, height, scrollY, locations } = parsed.data;
  if (styles.some(css => unsafe.test(css))) return null;
  const states = new Set<string>();
  const selector = new RegExp(policy.selector, "g");
  for (const style of styles)
    for (const [, key, value] of style.matchAll(selector)) states.add(key + "=" + (value ?? ""));

  const nodes: Node[] = [];
  const depth: number[] = [];
  let total = 0;
  for (const [i, [parent, tag, rawAttrs]] of source.entries()) {
    if (i < 2) {
      if (parent !== i - 1 || tag !== (i === 0 ? "html" : "body")) return null;
    } else if (parent < 1 || parent >= i || nodes[parent][1] === "#" || ["html", "body"].includes(tag)) {
      return null;
    }
    depth.push(parent < 0 ? 0 : depth[parent] + 1);
    if (depth[i] > 128) return null;
    if (tag === "#") {
      if (typeof rawAttrs !== "string") return null;
      nodes.push([parent, tag, rawAttrs]);
      continue;
    }
    const svg = tag.startsWith("s:");
    if (svg ? !policy.svg.includes(tag.slice(2)) : !policy.html.includes(tag)) return null;
    if (!rawAttrs || typeof rawAttrs !== "object" || Array.isArray(rawAttrs)) return null;
    const attrs: Record<string, string> = {};
    for (const [key, value] of Object.entries(rawAttrs)) {
      if (typeof value !== "string") return null;
      if (key === "src" && tag === "img") {
        total += pixels(value);
        if (total > 2_000_000) return null;
      } else {
        if (!policy.attrs.includes(key) && !(svg && policy.svgAttrs.includes(key)) &&
            !states.has(key + "=" + value)) return null;
        if (unsafe.test(value) || value.length > 16_384) return null;
      }
      attrs[key] = value;
    }
    nodes.push([parent, tag, attrs]);
  }

  const sites = layoutSlots(option);
  if (sites.length !== locations.length) return null;
  // The inert view cannot run a project's JS. A custom property alone can
  // change its computed value without anything on the screen using it.
  const unused = new Set(sites.map(s => s.name).filter(name => name.startsWith("--")));
  if (unused.size) {
    const scan = (css: string) => {
      for (const [, name] of css.matchAll(/\bvar\(\s*(--[a-z][\w-]{0,70})\s*[,)]/gi)) unused.delete(name);
    };
    for (const css of styles) scan(css);
    for (const [, tag, attrs] of nodes) {
      if (typeof attrs === "string") continue;
      if (attrs.style) scan(attrs.style);
      if (tag.startsWith("s:")) for (const key of policy.svgAttrs) if (attrs[key]) scan(attrs[key]);
    }
  }
  const supported = new Set(sites.map(site => site.id));
  const bindings: Binding[] = [];
  const seen = new Set<string>();
  for (const [i, site] of sites.entries()) {
    const index = locations[i];
    if (!index || unused.has(site.name)) {
      supported.delete(site.id);
      continue;
    }
    if ("selector" in site) {
      if (index.length < 2 || index[0] >= styles.length) return null;
    } else {
      const node = nodes[index[0]];
      if (index.length !== 1 || node?.[1] !== site.tag || typeof node[2] !== "object") return null;
      const attrs = node[2];
      if (Object.entries(site.attrs).some(([key, value]) => attrs[key] !== value)) return null;
    }
    const key = index.join(".") + "/" + site.name;
    if (seen.has(key)) return null;
    seen.add(key);
    const control = option.controls.find(c => c.id === site.id);
    if (!control) return null;
    bindings.push({
      id: site.id, name: site.name, prefix: site.prefix, suffix: site.suffix,
      min: control.min, max: control.max, step: control.step, value: control.value, index,
      ...("selector" in site ? { selector: site.selector } : {}),
    });
  }
  if (!supported.size) return null;
  const layout = {
    width, height, scrollY, nodes, styles, ids: [...supported],
    bindings: bindings.filter(binding => supported.has(binding.id)),
  };
  return Buffer.byteLength(JSON.stringify(layout)) <= policy.max ? layout : null;
}
