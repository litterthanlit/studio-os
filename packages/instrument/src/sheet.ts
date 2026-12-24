import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { App } from "./app";
import { cellsOf } from "./control";
import type { Finding, Found } from "./discover";
import type { Cell, Part, Sheet } from "./types";

export const SHEET = ".studio-os/instrument.json";
/** More words than this stop being an instrument and become a settings panel. */
export const MOST = 8;

export function readSheet(app: App, path = join(app.folder, SHEET)): Sheet | undefined {
  if (!existsSync(path)) return;
  const sheet = JSON.parse(readFileSync(path, "utf8")) as Sheet;
  const wrong = problemsIn(sheet, app);
  if (wrong.length) throw new Error(`${path} doesn’t fit this app:\n${wrong.map((w) => `  ${w}`).join("\n")}`);
  return roomy(sheet, app);
}

export function problemsIn(sheet: Sheet, app: App): string[] {
  const wrong: string[] = [];
  const say = (ok: unknown, why: string) => void (ok || wrong.push(why));
  say(sheet?.version === 1 && Array.isArray(sheet.controls) && sheet.controls.length > 0, "It needs version 1 and at least one control.");
  if (wrong.length) return wrong;
  say(sheet.controls.length <= MOST, `It has ${sheet.controls.length} controls. ${MOST} is the most a hand can keep track of.`);
  const seen = new Map<string, string>();
  const ids = new Set<string>();
  for (const control of sheet.controls) {
    say(/^[a-z][a-z0-9-]*$/.test(control.id) && !ids.has(control.id), `“${control.id}” is used twice, or isn’t a short lowercase id.`);
    ids.add(control.id);
    say(control.label?.trim() && control.label.length <= 14, `${control.id} needs a label of 14 characters or fewer.`);
    say(control.parts?.length > 0, `${control.id} moves nothing.`);
    for (const part of control.parts ?? [])
      for (const id of cellsOf(part)) {
        const cell = app.cells.get(id);
        say(cell, `${control.id} names ${id}, which isn’t in the code.`);
        say(!seen.has(id), `${id} belongs to both ${seen.get(id)} and ${control.id}. One number answers to one control.`);
        seen.set(id, control.id);
        const binding = sheet.bindings?.[id];
        say(binding && binding.how !== "none", `${control.id} uses ${id}, which can’t change while the app runs.`);
        if (cell && "cell" in part) say(cell.kind === "number" && Number.isFinite(part.low) && Number.isFinite(part.high) && part.low !== part.high, `${id} needs two different numbers as its ends.`);
        if (cell && "color" in part) say(typeof part.color === "string" ? cell.kind === "color" : cell.kind === "number", `${id} isn’t a color.`);
      }
  }
  return wrong;
}

/** After a kept change the code can stand at, or past, one end. That end moves out so there is still room to play. */
function roomy(sheet: Sheet, app: App): Sheet {
  const room = (part: Part): Part => {
    if (!("cell" in part)) return part;
    const base = Number(app.cells.get(part.cell)!.value);
    const span = Math.abs(part.high - part.low);
    const up = Math.sign(part.high - part.low);
    const [least, most] = sheet.limits[part.cell] ?? [-Infinity, Infinity];
    const within = (x: number) => Math.min(most, Math.max(least, x));
    return { ...part, low: (base - part.low) * up < span * 0.15 ? within(base - up * span * 0.4) : part.low, high: (part.high - base) * up < span * 0.15 ? within(base + up * span * 0.4) : part.high };
  };
  return { ...sheet, controls: sheet.controls.map((c) => ({ ...c, parts: c.parts.map(room) })) };
}

/** What every control needs besides its name and its reach. */
export function bind(controls: Sheet["controls"], title: string, found: Pick<Found, "findings">): Sheet {
  const by = new Map(found.findings.map((f) => [f.cell.id, f]));
  const used = controls.flatMap((c) => c.parts.flatMap(cellsOf)).filter((id) => by.has(id));
  return {
    version: 1,
    title,
    controls,
    bindings: Object.fromEntries(used.map((id) => [id, by.get(id)!.binding])),
    limits: Object.fromEntries(used.flatMap((id) => (by.get(id)!.limits ? [[id, by.get(id)!.limits!]] : []))),
  };
}

const strength = (f: Finding) => (f.motion ? 0.25 : Math.max(...f.effect));

/** A first instrument without an agent: the numbers that change the most, named after the code. */
export function draft(found: Found, title: string): Sheet {
  const words = (cell: Cell) => {
    const last = cell.name.split(".").at(-1)!.replace(/^[u_]+(?=[A-Z])/, "");
    const text = last.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ").toLowerCase().slice(0, 14).trim();
    return text ? text[0].toUpperCase() + text.slice(1) : "Value";
  };
  const good = found.findings.filter((f) => f.binding.how !== "none" && f.cell.lang !== "css").sort((a, b) => strength(b) - strength(a));
  const colors = good.filter((f) => f.cell.kind === "color");
  const controls: Sheet["controls"] = [];
  if (colors.length) controls.push({ id: "hue", label: "Hue", parts: colors.map((f) => ({ color: f.cell.id, low: { turn: -140 }, high: { turn: 140 } })) });
  const labels = new Set(["Hue"]);
  for (const { cell, limits } of good.filter((f) => f.cell.kind === "number")) {
    if (controls.length >= MOST - 1) break;
    const label = words(cell);
    if (labels.has(label)) continue;
    labels.add(label);
    const base = Number(cell.value);
    const [least, most] = limits ?? [-Infinity, Infinity];
    const within = (x: number) => Math.min(most, Math.max(least, x));
    controls.push({ id: `c${controls.length}`, label, hint: cell.code, parts: [{ cell: cell.id, low: within(base === 0 ? -0.5 : base * 0.4), high: within(base === 0 ? 0.5 : base * 2.2) }] });
  }
  return bind(controls, title, found);
}
