/** Offline end-to-end edit equivalence. No account, Vite execution, or source writes. */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { adaptiveReadouts } from "../../app/cloud/adaptive-readout";
import { createAdaptiveOption, readAppFromFiles } from "../../lib/cloud/adaptive";
import { applyEdits, exactEdits } from "../../lib/cloud/edits";
import { cloudOptionSchema } from "../../lib/cloud/schema";
import { composeOption } from "../../lib/cloud/composition";
import { setValues } from "../../lib/cloud/moments";
import type { CloudSession } from "../../lib/cloud/types";
import { cellsOf, valuesOf } from "../../packages/instrument/src/control";
import { editsNow, applyEdits as localEdits } from "../../packages/instrument/src/keep";
import { readApp } from "../../packages/instrument/src/app";
import type { Cell, Sheet } from "../../packages/instrument/src/types";

function binding(cells: Map<string, Cell>, controls: Sheet["controls"]) {
  const used = controls.flatMap(c => c.parts.flatMap(cellsOf));
  const sheet: Sheet = {
    version: 1, title: "Test", controls,
    bindings: Object.fromEntries(used.map(id => [id, { how: "live" }])),
    limits: {},
  };
  return { id: "starter", sheet, cells: used.map(id => cells.get(id)!) };
}

const root = process.cwd() + "/scripts/fixtures/instrument";
const scope = {
  rootPath: "examples/lens",
  paths: ["examples/lens/little-lens/index.js", ...readdirSync(root + "/src").map(file => "examples/lens/src/" + file)],
};
const files = Object.fromEntries(scope.paths.map(path => [path, readFileSync(root + path.slice(scope.rootPath.length))]));
const read = readAppFromFiles(files, scope.rootPath, [...scope.paths].reverse());
const local = readApp(root);
assert.deepEqual(read.cells, local.cells, "Identical slots for package-relative lifted source");

const { sheet, cells, id } = binding(read.cells, [
  { id: "spread", label: "Spread", hint: "private source", parts: [{ cell: "src/look.js#SPREAD", low: 0.2, high: 1.1 }] },
  { id: "dots", label: "Dots", parts: [{ cell: "src/rows.js#rowsOf", low: 0.01, high: 0.09 }] },
  { id: "spin", label: "Spin", parts: [{ cell: "src/shaders.js#vertex.turn", low: 0.05, high: 3 }] },
  { id: "hue", label: "Hue", parts: [{ color: "src/look.js#PAINT.ink", low: { turn: -120 }, high: { turn: 120 } }] },
  { id: "zoom", label: "Zoom", parts: [
    { cell: "src/main.js#constructor.zoom", low: 0.4, high: 1.6 },
    { cell: "src/main.js#constructor.Lens", low: 0.5, high: 1.8 },
  ] },
  { id: "words", label: "Words", parts: [{ cell: "src/style.css##count letter-spacing", low: 0, high: 12 }] },
]);
const input = { ...scope, files, sheet, cells, id };
const option = createAdaptiveOption(input);
assert.ok(option.adaptive);
assert.ok(option.adaptive.cells.every(c => c.code === ""));
assert.ok(!JSON.stringify(option.adaptive).includes("private source"));
assert.deepEqual(createAdaptiveOption({ ...input, ...option.adaptive }), option, "Stable persisted recipe");
assert.deepEqual(applyEdits(files, scope, exactEdits(option)), files, "Zero means exact original bytes");
assert.equal(cloudOptionSchema.safeParse(option).success, false, "Cannot submit a private recipe");
assert.equal(cloudOptionSchema.safeParse({
  id, title: option.title, summary: option.summary, controls: option.controls, edits: exactEdits(option),
}).success, false, "Cannot submit private source digests as agent edits");
const take = { spread: 0.7, dots: 0.5, spin: 0.5, hue: -0.8, zoom: -0.4, words: 0.5 };
setValues(option, Object.entries(take).map(([id, value]) => ({ id, value })));
const values = Object.fromEntries(valuesOf(sheet, take, local.cells));
const readout = adaptiveReadouts(option.adaptive);
assert.equal(readout("hue", take.hue).swatch, values["src/look.js#PAINT.ink"]);
assert.equal(readout("words", take.words).text, values["src/style.css##count letter-spacing"] + "px");
assert.equal(readout("spread", 0).text, "1×");
assert.equal(readout("zoom", take.zoom).text, "-40%");
const from = Object.fromEntries(cells.map(c => [c.id, c.value]));
const { edits } = editsNow(root, { values, from });
assert.equal(edits.length, 7);
const ready = exactEdits(option);
const cloud = applyEdits(files, scope, ready);
for (const path of scope.paths) {
  const file = path.slice(scope.rootPath.length + 1);
  const own = edits.filter(e => e.file === file);
  if (file.startsWith("src/")) assert.ok(own.length);
  assert.deepEqual(cloud[path], Buffer.from(localEdits(files[path].toString(), own)), file);
}
assert.deepEqual(exactEdits(JSON.parse(JSON.stringify(option))), ready);
const fork = composeOption({ options: [option] } as CloudSession, {
  id: "variation", baseId: id, title: "Variation", summary: "Change one element",
  edits: [{ path: "examples/lens/src/look.js", find: "export const SPREAD", replace: "/* tuned */ export const SPREAD" }],
});
assert.ok(!fork.adaptive && !fork.controls.length);
assert.deepEqual(applyEdits(files, scope, exactEdits(fork)), {
  ...cloud, "examples/lens/src/look.js": Buffer.concat([Buffer.from("/* tuned */ "), cloud["examples/lens/src/look.js"]]),
}, "Agent variation keeps every hand-tuned value");
console.log("PASS • Seven changes across five files including color, a shader and a multi-value word. Local and cloud bytes match.");

const path = ready[0].path;
const appended = { ...files, [path]: Buffer.concat([files[path], Buffer.from("\n")]) };
assert.throws(() => applyEdits(appended, scope, ready), /source changed/);
assert.throws(() => applyEdits(files, { ...scope, paths: scope.paths.filter(p => p !== path) }, ready), /outside/);
assert.throws(() => createAdaptiveOption({ ...input, rootPath: "examples/l" }), /confirmed/);
for (const patch of [{ slot: -1 }, { start: 0, end: 0 }, { file: "a" }, { value: 999 }, { tight: "any" as const }]) {
  assert.throws(() => createAdaptiveOption({ ...input, cells: [{ ...cells[0], ...patch }, ...cells.slice(1)] }), /match/);
}
assert.throws(() => createAdaptiveOption({ ...input, cells: [...cells, cells[0]] }), /match/);
assert.throws(() => createAdaptiveOption({ ...input, sheet: { ...sheet, controls: [...sheet.controls, sheet.controls[0]] } }), /match/);
assert.throws(() => createAdaptiveOption({ ...input, sheet: { ...sheet, bindings: {} } }), /match/);
assert.throws(() => readAppFromFiles({ "x.ts": Buffer.alloc(2_000_001) }, "", ["x.ts"]), /MB/);
assert.throws(() => readAppFromFiles({ "x.ts": Buffer.from("x += 1.2;\n".repeat(4097)) }, "", ["x.ts"]), /many values/);
const collision = 'const x = { size: [0.1, 0.2], "size.2": 0.3 }';
assert.throws(() => readAppFromFiles({ "x.ts": Buffer.from(collision) }, "", ["x.ts"]), /identity/);
for (const value of [2, Number.NaN, Number.POSITIVE_INFINITY, 0.12345]) {
  assert.throws(() => setValues(structuredClone(option), [{ id: "zoom", value }]), /range/);
}
console.log("PASS • Refused stale sources, invalid slots, changed control ranges, duplicate bindings and unconfirmed files.");

const style = "body {margin: 4px 4px 4px 4px; background: #e48;}\n";
const example = { "src/site.css": Buffer.from(style) };
const sites = readAppFromFiles(example, "", ["src/site.css"]);
const margins = [...sites.cells.values()].filter(c => c.value === 4);
assert.equal(margins.length, 4);
const multiple = createAdaptiveOption({
  ...binding(sites.cells, margins.slice(1, 3).map((c, i) => ({
    id: "side" + i, label: "Margin", parts: [{ cell: c.id, low: 1, high: 8 }],
  }))),
  files: example, rootPath: "", paths: ["src/site.css"],
});
setValues(multiple, [{ id: "side0", value: -1 }, { id: "side1", value: 1 }]);
assert.equal(applyEdits(example, { paths: ["src/site.css"], rootPath: "" }, exactEdits(multiple))["src/site.css"].toString(),
  style.replace("4px 4px 4px 4px", "4px 1px 8px 4px"));
console.log("PASS • Identical adjacent literals stay distinct in a grouped source edit.");

for (const [file, text] of [
  ["x.js", "  const x = 1.2;\r\n  const y = 2.4;"],
  ["x.css", "body {\r\n  margin: 4px;\n  opacity: 0.6 }"],
]) {
  const source = "\r\n".repeat(16_384) + text;
  const { cells } = readAppFromFiles({ [file]: Buffer.from(source) }, "", [file]);
  assert.equal(cells.size, 2);
  for (const cell of cells.values()) {
    assert.equal(cell.line, source.slice(0, cell.start).split("\n").length);
    assert.equal(cell.code, source.split("\n")[cell.line - 1].trim());
  }
}
console.log("PASS • Large scripts and sheets preserve original line numbers and snippets.");
