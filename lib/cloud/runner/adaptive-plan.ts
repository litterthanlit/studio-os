import { randomBytes } from "node:crypto";
import { z } from "zod";
import { lift, planFor, setupFor } from "../../../packages/instrument/src/app";
import { cellsOf, valuesAt } from "../../../packages/instrument/src/control";
import { PROTOCOL } from "../../../packages/instrument/src/protocol";
import type { Control } from "../../../packages/instrument/src/types";
import { candidates } from "./adaptive-controls";
import { readAppFromFiles } from "../adaptive/source";
import { inlineParts } from "../adaptive/inline";
import { hitGrid, hitPattern } from "../adaptive/point";
import { staticEntry } from "./static";
import { isBlockedSecretPath } from "../../repo/repo-file-filter";
import { CloudError } from "../edits";
import type { RenderInput } from "../types";

/** The VM supplies the page and visual checks, never paths, ranges, edits or source metadata. */
import type { AdaptiveBuild } from "../adaptive/types";
export type { AdaptiveBuild } from "../adaptive/types";
export type AdaptiveRequest = {
  paths: string[];
  recipe?: Pick<AdaptiveBuild, "sheet" | "cells">;
  receive: (result: AdaptiveBuild) => void;
};

const maxHtml = 5_500_000;
const maxPlaybackBytes = 6_000_000;
export const playbackTooLarge = () => new CloudError("The app is too large for interactive playback.", 422);
const unsupported = () => new CloudError(
  "No live controls survived the visual check. Try a drawing or style file with adjustable numbers or colors.", 422,
);

export function prepareAdaptive(input: RenderInput, request: AdaptiveRequest) {
  const standalone = staticEntry(input.rootPath, input.route);
  if (standalone ? request.paths.length !== 1 || request.paths[0] !== standalone
      : request.paths.some(p => /\.html$/i.test(p)))
    throw new CloudError("Confirm the source of the open page before playing.", 422);
  const app = readAppFromFiles(input.files, input.rootPath, request.paths);
  const prefix = input.rootPath ? input.rootPath + "/" : "";
  const sources = new Map<string, string>();
  function sourceOf(file: string) {
    if (!sources.has(file)) sources.set(file, Buffer.from(input.files[prefix + file]).toString("utf8"));
    return sources.get(file)!;
  }
  const sheet = request.recipe?.sheet ?? candidates(app, sourceOf);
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
  const modules = Array.from(new Set(selected.map(c => c.file)), file => {
    const source = sourceOf(file);
    if (!standalone) return { file, code: lift(source, file, plan).code };
    const parts = inlineParts(source, file);
    if (!parts.length) throw unsupported();
    let code = source;
    // Work backwards to preserve the offsets into the original document.
    for (const part of parts.sort((a, b) => b.start - a.start)) {
      if (!selected.some(c => (c.lang === "css") === part.file.endsWith(".css"))) continue;
      const changed = lift(part.source, part.file, plan).code;
      if (/<\/(?:script|style)/i.test(changed)) throw unsupported();
      code = code.slice(0, part.start) + changed + code.slice(part.end);
    }
    return { file, code };
  });
  // Only an explicit local asset namespace can back fetch(). Files come
  // from the pinned input, never a URL or a path suggested by app code.
  const assets: [string, string][] = [];
  let size = 0;
  for (const [path, bytes] of Object.entries(standalone ? {} : input.files)) {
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
    probe: { setup, protocol: PROTOCOL, tests, assets, hitGrid, maxHtml, maxPlaybackBytes },
    accept(raw: unknown) {
      if (raw && typeof raw === "object" && (
        ("tooLarge" in raw && raw.tooLarge === true) ||
        ("html" in raw && typeof raw.html === "string" && raw.html.length > maxHtml)
      )) throw playbackTooLarge();
      const result = z.strictObject({
        html: z.string().min(1).max(maxHtml),
        ids: z.array(z.string().max(96)).max(8),
        grids: z.array(z.string().regex(hitPattern)).max(8).optional(),
      }).parse(raw);
      const controls = request.recipe ? sheet.controls : sheet.controls.filter(c => result.ids.includes(c.id));
      if (!controls.length) throw unsupported();
      const cells = cellsFor(controls);
      const bindings = Object.fromEntries(cells.map(c => [c.id, sheet.bindings[c.id]]));
      const live: AdaptiveBuild = { key, html: result.html, cells, sheet: { ...sheet, controls, bindings } };
      // Pair by the VM's verified order, then retain only server-known IDs.
      // On resume only the original recipe can supply the location hints.
      const { ids, grids } = result;
      if (!request.recipe && grids && grids.length === ids.length && new Set(ids).size === ids.length)
        live.hitMap = Object.fromEntries(controls.map(c => [c.id, grids[ids.indexOf(c.id)]]));
      if (Buffer.byteLength(JSON.stringify(live)) > maxPlaybackBytes) throw playbackTooLarge();
      request.receive(live);
    },
  };
}
