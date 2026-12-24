import { randomBytes } from "node:crypto";
import { z } from "zod";
import { lift, planFor, setupFor, type App } from "../../../packages/instrument/src/app";
import { cellsOf, valuesAt } from "../../../packages/instrument/src/control";
import { PROTOCOL } from "../../../packages/instrument/src/protocol";
import type { Cell, Control, Sheet } from "../../../packages/instrument/src/types";
import { readAppFromFiles } from "../adaptive/source";
import { isBlockedSecretPath } from "../../repo/repo-file-filter";
import { CloudError } from "../edits";
import type { RenderInput } from "../types";

/** The VM supplies the self-contained page, never paths, control ranges, edits, or source metadata. */
import type { AdaptiveBuild } from "../adaptive/types";
export type { AdaptiveBuild } from "../adaptive/types";
export type AdaptiveRequest = {
  paths: string[];
  recipe?: Pick<AdaptiveBuild, "sheet" | "cells">;
  receive: (result: AdaptiveBuild) => void;
};

const unsupported = () => new CloudError(
  "No live controls survived the visual check. Try a drawing or style file with adjustable numbers or colors.", 422,
);

function label(cell: Cell) {
  const name = cell.name.split(".").at(-1)!.replace(/^--?/, "").replace(/^[u_]+(?=[A-Z])/, "");
  const words = name === name.toUpperCase() ? name : name.replace(/([a-z])([A-Z])/g, "$1 $2");
  const plain = words.replace(/[-_]+/g, " ").toLowerCase().trim().slice(0, 40);
  return plain ? plain[0].toUpperCase() + plain.slice(1) : "Value";
}

// A full local discover can take minutes. Probe a bounded shortlist and show
// only candidates whose effect, reset and restart were measured in Chromium.
function candidates(app: App): Sheet {
  function rank(cell: Cell) {
    if (/(?:radius|spread|amplitude|scale|zoom|weight|speed|density|distance|strength|angle|depth|gravity|drift|glow|gap)$/i.test(cell.name)) return 5;
    if (cell.kind === "color") return 4;
    if (cell.lang === "css" || cell.clock) return 3;
    if (!cell.inside && cell.name !== "value" && cell.value !== 0) return 2;
    return cell.lang === "glsl" || typeof cell.value === "number" && cell.value % 1 !== 0 ? 1 : 0;
  }
  const eligible = [...app.cells.values()].filter(cell => cell.id.length <= 420 &&
    (cell.kind === "color" || Number.isFinite(cell.value) && Math.abs(Number(cell.value)) <= 4096 &&
      !/(?:count|length|rows|columns|steps|resolution|segments|iterations|index|capacity|seed)$/i.test(cell.name)));
  // Interleave modules so a long stylesheet can't crowd the entire sketch
  // out of the probe budget. Preserve order within equally ranked choices.
  const rounds = new Map<string, number>();
  const ordered = eligible.sort((a, b) => rank(b) - rank(a)).map(cell => {
    const round = rounds.get(cell.file) ?? 0;
    rounds.set(cell.file, round + 1);
    return { cell, round };
  }).sort((a, b) => a.round - b.round);
  const controls: Control[] = [];
  const labels = new Map<string, number>();
  const bindings: Sheet["bindings"] = {};
  for (const { cell } of ordered) {
    const title = cell.kind === "color" ? label(cell) + " hue" : label(cell);
    const nth = (labels.get(title) ?? 0) + 1;
    if (nth > 2 || title === "Value" && nth > 1) continue;
    labels.set(title, nth);
    const base = Number(cell.value);
    const reach = base === 0 ? 0.4 : Math.abs(base) * 0.45;
    controls.push({
      id: "c" + cell.slot,
      label: title + (nth > 1 ? " " + nth : ""),
      parts: [cell.kind === "color"
        ? { color: cell.id, low: { turn: -100 }, high: { turn: 100 } }
        : { cell: cell.id, low: base - reach, high: base + reach }],
    });
    bindings[cell.id] = { how: cell.lang === "js" ? "owner" : "live" };
    if (controls.length === 12) break;
  }
  return { version: 1, title: "Play", controls, bindings, limits: {} };
}

export function prepareAdaptive(input: RenderInput, request: AdaptiveRequest) {
  const app = readAppFromFiles(input.files, input.rootPath, request.paths);
  const sheet = request.recipe?.sheet ?? candidates(app);
  if (!sheet.controls.length) throw unsupported();
  const cellsFor = (controls: Control[]) => controls.flatMap(c => c.parts.flatMap(cellsOf)).map(id => {
    const cell = app.cells.get(id);
    if (!cell) throw new CloudError("A control has moved. Reopen this version.", 409);
    return { ...cell, code: "" };
  });
  const selected = cellsFor(sheet.controls);
  if (request.recipe && selected.some(({ id, slot, value }) =>
    !request.recipe!.cells.some(c => c.id === id && c.slot === slot && c.value === value)))
    throw new CloudError("The controls changed. Reopen this version.", 409);
  const plan = planFor(app, sheet);
  const key = randomBytes(24).toString("hex");
  const prefix = input.rootPath ? input.rootPath + "/" : "";
  const modules = Array.from(new Set(selected.map(c => c.file)), file => {
    const original = Buffer.from(input.files[prefix + file]).toString("utf8");
    return { file, code: lift(original, file, plan).code };
  });
  // Only an explicit local asset namespace can back fetch(). Files come
  // from the pinned input, never a URL or a path suggested by app code.
  const assets: [string, string][] = [];
  let size = 0;
  for (const [path, bytes] of Object.entries(input.files)) {
    if (!path.startsWith(prefix + "public/data/") || isBlockedSecretPath(path)) continue;
    const name = path.slice(prefix.length + "public/".length);
    if (!/^data\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:bin|json)$/.test(name)) continue;
    size += bytes.byteLength;
    if (size > 2_000_000 || assets.length >= 100)
      throw new CloudError("The app has too much local data for a self-contained preview.", 422);
    assets.push(["/" + name, Buffer.from(bytes).toString("base64")]);
  }
  const setup = setupFor(app, key, sheet);
  const tests = request.recipe ? [] : sheet.controls.map(control => {
    const at = (t: number) => Array.from(valuesAt(control, t, app.cells, sheet.limits),
      ([id, value]) => [app.cells.get(id)!.slot, value] as const);
    return { id: control.id, low: at(-1), high: at(1), reset: at(0) };
  });
  return {
    modules,
    probe: { setup, protocol: PROTOCOL, tests, assets },
    accept(raw: unknown) {
      const result = z.strictObject({
        html: z.string().min(1).max(5_500_000),
        ids: z.array(z.string().max(96)).max(8),
      }).parse(raw);
      const controls = request.recipe ? sheet.controls : sheet.controls.filter(c => result.ids.includes(c.id));
      if (!controls.length) throw unsupported();
      const cells = cellsFor(controls);
      const bindings = Object.fromEntries(cells.map(c => [c.id, sheet.bindings[c.id]]));
      const live = { key, html: result.html, cells, sheet: { ...sheet, controls, bindings } };
      if (Buffer.byteLength(JSON.stringify(live)) > 6_000_000)
        throw new CloudError("The app is too large for interactive playback.", 422);
      request.receive(live);
    },
  };
}
