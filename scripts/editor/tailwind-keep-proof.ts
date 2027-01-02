/**
 * Focused proof for Tailwind-aware Keep across Rules 1–7 and all 5 edit families
 * (padding, gap, corner radius, font size, color), plus real Vite+Tailwind builds
 * verifying Stage 1 compiled-CSS fallback, Stage 2 specificity `!` retry, and
 * non-Tailwind immunity.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Browser } from "playwright";
import { applyOps, newDoc, parseDoc, type Look } from "../../lib/editor/document";
import { cssOf } from "../../lib/editor/style";
import { lookOf } from "../../lib/editor/source/css";
import { folderWorkshop } from "../../lib/editor/source/folder";
import { designPart, readFile } from "../../lib/editor/source/read";
import { changedFiles, missingTailwindClasses, stylesFromHtml } from "../../lib/editor/source/rebuild";
import { compiledClassesOf, extractTailwindTheme } from "../../lib/editor/source/tailwind-theme";
import { changeFor, hashOf, type Change, type ChangeOptions, type EmittedTailwind, type Lost } from "../../lib/editor/source/write";

const root = process.cwd();
const temporary: string[] = [];

function tempDir(prefix: string) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  temporary.push(dir);
  return dir;
}

function makeViteApp(files: Record<string, string>) {
  const folder = tempDir("studio-tw-proof-");
  mkdirSync(path.join(folder, "node_modules"));
  for (const it of readdirSync(path.join(root, "node_modules"))) {
    if (!it.startsWith(".")) symlinkSync(path.join(root, "node_modules", it), path.join(folder, "node_modules", it));
  }
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(folder, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return folder;
}

function runEdit(
  code: string,
  look: Look,
  set: Record<string, unknown>,
  {
    file = "A.tsx",
    extraFiles = {},
    partIndex = 0,
    lost = [] as Lost[],
    options,
  }: { file?: string; extraFiles?: Record<string, string>; partIndex?: number; lost?: Lost[]; options?: ChangeOptions } = {},
) {
  const parsed = readFile(code, file);
  const part = parsed.parts[partIndex];
  assert.ok(part, `Expected part at index ${partIndex} in ${file}`);
  const files: Record<string, string> = { [file]: code, ...extraFiles };
  const hashes = Object.fromEntries(Object.entries(files).map(([f, t]) => [f, hashOf(t)]));
  const parts = Object.fromEntries(parsed.parts.map((p) => [p.id, designPart(p, look.tailwind)]));
  const doc = newDoc({ repo: null, root: "", commit: null, entry: { file, name: "A" }, files: hashes, look }, parts);
  const { doc: edited, refused } = applyOps(doc, { op: "style", part: part.id, set });
  assert.deepEqual(refused, [], `Unexpected op refusal: ${JSON.stringify(refused)}`);
  const emitted: EmittedTailwind[] = [];
  const res = changeFor(edited, files, lost, undefined, undefined, {
    ...options,
    onTailwindClass: (entry) => {
      emitted.push(entry);
      options?.onTailwindClass?.(entry);
    },
  });
  assert.ok(res.ok, `changeFor failed: ${JSON.stringify(res)}`);
  const change = res as Change;
  const after = change.edits.length ? changedFiles(files, change, "") : new Map(Object.entries(files));
  return { after: after.get(file) ?? code, all: after, change, emitted, partId: part.id, doc: edited };
}

const V4: Look = { tailwind: true, v4: true, step: 4, radii: {}, classes: {} };
const V3: Look = { tailwind: true, v4: false, step: 4, radii: {}, classes: {} };

/** Rule 1: Tailwind v4 + v3 detection, theme extraction, prefixes, resets, dynamic configs. */
function rule1ThemeAndDetection() {
  // Real studio-os app/globals.css: @theme inline overrides --radius-xl: 8px, --radius-dialog: 12px, --color-gray-700: #333333
  const studioTheme = extractTailwindTheme(root, "/*! tailwindcss v4.0.0 */", ["app/globals.css"]);
  assert.equal(studioTheme.tailwind, true);
  assert.equal(studioTheme.v4, true);
  assert.equal(studioTheme.radii.xl, 8);
  assert.equal(studioTheme.radii.dialog, 12);
  assert.equal(studioTheme.theme?.colors?.["gray-700"], "#333333");

  // v4 prefix(ui), --radius-*: initial, custom --spacing-card, and html { font-size: 62.5% }
  const v4Dir = tempDir("studio-tw-v4-");
  writeFileSync(
    path.join(v4Dir, "app.css"),
    `
@import "tailwindcss" prefix(ui);
@theme {
  --radius-*: initial;
  --radius-pill: 20px;
  --spacing-card: 18px;
}
html { font-size: 62.5%; }
`,
  );
  const v4Extracted = extractTailwindTheme(v4Dir, "/*! tailwindcss v4.1.0 */\nhtml{font-size:62.5%}", [path.join(v4Dir, "app.css")]);
  assert.equal(v4Extracted.tailwind, true);
  assert.equal(v4Extracted.v4, true);
  assert.equal(v4Extracted.theme?.prefix, "ui");
  assert.equal(v4Extracted.theme?.replaceRadii, true);
  assert.equal(v4Extracted.theme?.rootFontSize, 10);
  assert.equal(v4Extracted.radii.pill, 20);
  assert.equal(v4Extracted.theme?.spacing?.card, 18);

  const v4PrefixedLook: Look = { ...v4Extracted, classes: {} };
  // Default rounded-xl was cleared by --radius-*: initial, so 12px must emit arbitrary ui:rounded-[12px], 20px -> ui:rounded-pill
  const rReset = runEdit(
    `export function A(){ return <div className="ui:p-2 ui:rounded-pill">x</div>; }`,
    v4PrefixedLook,
    { borderRadius: 12, padding: 18 },
  );
  assert.equal(rReset.after, `export function A(){ return <div className="ui:p-card ui:rounded-[12px]">x</div>; }`);
  // Custom rootFontSize: 10px => text-base (1rem) = 10px, 16px is off-scale => ui:text-[16px]
  const rRoot = runEdit(
    `export function A(){ return <p className="ui:leading-6">x</p>; }`,
    v4PrefixedLook,
    { fontSize: 10 },
  );
  assert.equal(rRoot.after, `export function A(){ return <p className="ui:leading-6 ui:text-base">x</p>; }`);
  // v4 prefixed state + ! important order: ui:hover:bg-white!
  const rV4State = runEdit(
    `export function A(){ return <button className="ui:hover:bg-black!">x</button>; }`,
    v4PrefixedLook,
    { states: { hover: { background: "#FFFFFF" } } },
  );
  assert.equal(rV4State.after, `export function A(){ return <button className="ui:hover:bg-white!">x</button>; }`);

  // v3 tailwind.config.mjs: prefix "tw-", custom color leaf, corePlugins: { padding: false }
  const v3Dir = tempDir("studio-tw-v3-");
  writeFileSync(path.join(v3Dir, "app.css"), "@tailwind base;\n@tailwind components;\n@tailwind utilities;\n");
  writeFileSync(
    path.join(v3Dir, "tailwind.config.mjs"),
    `export default {
      prefix: "tw-",
      corePlugins: { padding: false },
      theme: { extend: { colors: { leaf: "#244a40" }, borderRadius: { badge: "10px" } } },
    };\n`,
  );
  const v3Extracted = extractTailwindTheme(v3Dir, "/*! tailwindcss v3.4.19 */", [path.join(v3Dir, "app.css")]);
  assert.equal(v3Extracted.tailwind, true);
  assert.equal(v3Extracted.v4, false);
  assert.equal(v3Extracted.theme?.prefix, "tw-");
  assert.equal(v3Extracted.theme?.colors?.leaf, "#244a40");
  assert.ok(v3Extracted.theme?.disabled?.includes("padding"));
  const v3Look: Look = { ...v3Extracted, classes: {} };
  // padding corePlugin disabled -> falls back to inline while color + borderRadius still emit tw-* Tailwind classes!
  const rCorePlugin = runEdit(
    `export function A(){ return <button className="tw-rounded-lg tw-bg-white">x</button>; }`,
    v3Look,
    { padding: 16, background: "#244a40", borderRadius: 10 },
  );
  assert.equal(
    rCorePlugin.after,
    `export function A(){ return <button className="tw-rounded-badge tw-bg-leaf" style={{ paddingTop: 16, paddingRight: 16, paddingBottom: 16, paddingLeft: 16 }}>x</button>; }`,
  );

  // v3 dynamic prefix -> unsafe: true -> falls back cleanly to inline styles
  const v3DynPrefix = tempDir("studio-tw-v3-dyn-");
  writeFileSync(path.join(v3DynPrefix, "app.css"), "@tailwind utilities;\n");
  writeFileSync(path.join(v3DynPrefix, "tailwind.config.js"), `module.exports = { prefix: process.env.TW_PREFIX };\n`);
  const dynPrefixTheme = extractTailwindTheme(v3DynPrefix, "/*! tailwindcss v3.4.19 */", [path.join(v3DynPrefix, "app.css")]);
  assert.equal(dynPrefixTheme.theme?.unsafe, true);
  const rUnsafe = runEdit(
    `export function A(){ return <div className="box">x</div>; }`,
    { ...dynPrefixTheme, classes: {} },
    { borderRadius: 12 },
  );
  assert.equal(rUnsafe.after, `export function A(){ return <div className="box" style={{ borderRadius: 12 }}>x</div>; }`);

  // v3 dynamic theme section -> preserves static keys / falls back to exact arbitrary values without crashing
  const v3DynTheme = tempDir("studio-tw-v3-dyntheme-");
  writeFileSync(path.join(v3DynTheme, "app.css"), "@tailwind utilities;\n");
  writeFileSync(
    path.join(v3DynTheme, "tailwind.config.js"),
    `module.exports = { theme: { colors: buildColors(), extend: { spacing: { ...moreSpacing, gutter: "18px" } } } };\n`,
  );
  const dynTheme = extractTailwindTheme(v3DynTheme, "/*! tailwindcss v3.4.19 */", [path.join(v3DynTheme, "app.css")]);
  assert.equal(dynTheme.theme?.replaceColors, true);
  assert.equal(dynTheme.theme?.spacing?.gutter, 18);
  const rDynTheme = runEdit(
    `export function A(){ return <div className="p-4 bg-[#000000]">x</div>; }`,
    { ...dynTheme, classes: {} },
    { padding: 18, background: "#2563EB" },
  );
  assert.equal(rDynTheme.after, `export function A(){ return <div className="p-gutter bg-[#2563EB]">x</div>; }`);

  // Saved EditorDoc with optional Look.theme survives parseDoc round-trip, and old Look without theme stays valid
  const parsedWithTheme = parseDoc(rCorePlugin.doc);
  assert.deepEqual(parsedWithTheme?.source.look.theme?.prefix, "tw-");
  const legacyDoc = { ...rCorePlugin.doc, source: { ...rCorePlugin.doc.source, look: { tailwind: true, v4: true, step: 4, radii: { card: 14 }, classes: {} } } };
  assert.equal(parseDoc(legacyDoc)?.source.look.theme, undefined);
}

/** Rule 2: Replace conflicting classes in-place, never stack. */
function rule2ReplaceNeverStack() {
  // Padding: p-6 -> p-5
  assert.equal(
    runEdit(`export function A(){ return <div className="p-6 flex">x</div>; }`, V4, { padding: 20 }).after,
    `export function A(){ return <div className="p-5 flex">x</div>; }`,
  );
  // Padding: px-4 py-2 + full padding: 16 -> single p-4
  assert.equal(
    runEdit(`export function A(){ return <div className="flex px-4 py-2 bg-white">x</div>; }`, V4, { padding: 16 }).after,
    `export function A(){ return <div className="flex p-4 bg-white">x</div>; }`,
  );
  // Padding: p-4 px-6 + padding-inline: 32 keeps p-4 and replaces px-6 -> px-8
  assert.equal(
    runEdit(`export function A(){ return <div className="p-4 px-6">x</div>; }`, V4, { padding: { left: 32, right: 32 } }).after,
    `export function A(){ return <div className="p-4 px-8">x</div>; }`,
  );
  // Gap: gap-x-4 gap-y-1 + uniform gap: 16 -> single gap-4 (real send-feedback.tsx pattern)
  assert.equal(
    runEdit(`export function A(){ return <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">x</dl>; }`, V4, { gap: 16 }).after,
    `export function A(){ return <dl className="grid grid-cols-[auto_1fr] gap-4">x</dl>; }`,
  );
  // Corner radius: rounded-lg -> rounded-xl; logical rounded-ss-lg -> rounded-xl
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg border">x</div>; }`, V4, { borderRadius: 12 }).after,
    `export function A(){ return <div className="rounded-xl border">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-ss-lg rounded-ee-lg border">x</div>; }`, V4, { borderRadius: 12 }).after,
    `export function A(){ return <div className="rounded-xl border">x</div>; }`,
  );
  // Font size vs color (text-*): replaces ONLY text-3xl, preserves text-black, dark:text-zinc-50, text-center, text-balance
  assert.equal(
    runEdit(
      `export function A(){ return <h1 className="max-w-xs text-3xl font-semibold leading-10 text-center text-balance text-black dark:text-zinc-50">Hi</h1>; }`,
      V4,
      { fontSize: 36 },
    ).after,
    `export function A(){ return <h1 className="max-w-xs text-4xl font-semibold leading-10 text-center text-balance text-black dark:text-zinc-50">Hi</h1>; }`,
  );
  // Text color replaces ONLY text-gray-500, preserves text-[12px], text-center, text-balance, hover:text-white
  assert.equal(
    runEdit(
      `export function A(){ return <p className="text-[12px] text-center text-balance text-gray-500 transition-colors hover:text-white">Hi</p>; }`,
      V4,
      { foreground: "#2B3A67" },
    ).after,
    `export function A(){ return <p className="text-[12px] text-center text-balance text-[#2B3A67] transition-colors hover:text-white">Hi</p>; }`,
  );
  // Background disambiguation: keeps bg-cover, bg-center, bg-no-repeat; replaces ONLY bg-white
  assert.equal(
    runEdit(`export function A(){ return <div className="bg-cover bg-center bg-no-repeat bg-white">x</div>; }`, V4, { background: "#000000" }).after,
    `export function A(){ return <div className="bg-cover bg-center bg-no-repeat bg-black">x</div>; }`,
  );
  // Border disambiguation: keeps border, border-2, border-solid; replaces ONLY border-gray-200
  assert.equal(
    runEdit(`export function A(){ return <div className="border border-solid border-gray-200">x</div>; }`, V3, { borderColor: "#2563eb" }).after,
    `export function A(){ return <div className="border border-solid border-blue-600">x</div>; }`,
  );
}

/** Rule 3: Exact theme match vs exact arbitrary value — zero rounding. */
function rule3ExactValuesZeroRounding() {
  // v3 finite spacing: 16 -> p-4, 18 -> p-[18px] (NEVER p-4.5!), 52 -> p-[52px] (NEVER p-13!)
  assert.equal(
    runEdit(`export function A(){ return <div className="p-2">x</div>; }`, V3, { padding: 16 }).after,
    `export function A(){ return <div className="p-4">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="p-2">x</div>; }`, V3, { padding: 18 }).after,
    `export function A(){ return <div className="p-[18px]">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="p-2">x</div>; }`, V3, { padding: 52 }).after,
    `export function A(){ return <div className="p-[52px]">x</div>; }`,
  );

  // v4 spacing: 16 -> p-4, 17 -> p-[17px], 19 -> p-[19px], custom --spacing-gutter: 18 -> p-gutter
  assert.equal(
    runEdit(`export function A(){ return <div className="p-2">x</div>; }`, V4, { padding: 16 }).after,
    `export function A(){ return <div className="p-4">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="p-2">x</div>; }`, V4, { padding: 17 }).after,
    `export function A(){ return <div className="p-[17px]">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="p-2">x</div>; }`, V4, { padding: 19 }).after,
    `export function A(){ return <div className="p-[19px]">x</div>; }`,
  );
  const v4CustomSpacing: Look = { ...V4, theme: { spacing: { gutter: 18 } } };
  assert.equal(
    runEdit(`export function A(){ return <div className="p-2">x</div>; }`, v4CustomSpacing, { padding: 18 }).after,
    `export function A(){ return <div className="p-gutter">x</div>; }`,
  );

  // v3 vs v4 corner radius scale shift + 4-corner arbitrary
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, V3, { borderRadius: 4 }).after,
    `export function A(){ return <div className="rounded">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, V3, { borderRadius: 2 }).after,
    `export function A(){ return <div className="rounded-sm">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, V3, { borderRadius: 10 }).after,
    `export function A(){ return <div className="rounded-[10px]">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, V4, { borderRadius: 4 }).after,
    `export function A(){ return <div className="rounded-sm">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, V4, { borderRadius: 2 }).after,
    `export function A(){ return <div className="rounded-xs">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, V4, { borderRadius: 32 }).after,
    `export function A(){ return <div className="rounded-4xl">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, V4, { borderRadius: 10 }).after,
    `export function A(){ return <div className="rounded-[10px]">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, V4, { borderRadius: "8 8 0 0" }).after,
    `export function A(){ return <div className="rounded-[8px_8px_0_0]">x</div>; }`,
  );

  // Font size: exact scale vs off-scale, /6 preservation, coupled line-height preservation (v4 vs v3), bare when leading-* present
  assert.equal(
    runEdit(`export function A(){ return <h1 className="text-3xl leading-10">x</h1>; }`, V4, { fontSize: 36 }).after,
    `export function A(){ return <h1 className="text-4xl leading-10">x</h1>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <h1 className="text-3xl leading-10">x</h1>; }`, V4, { fontSize: 28 }).after,
    `export function A(){ return <h1 className="text-[28px] leading-10">x</h1>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <p className="text-sm/6">x</p>; }`, V4, { fontSize: 16 }).after,
    `export function A(){ return <p className="text-base/6">x</p>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <h1 className="text-xl font-semibold">x</h1>; }`, V4, { fontSize: 30 }).after,
    `export function A(){ return <h1 className="text-3xl/[1.4] font-semibold">x</h1>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <h1 className="text-xl font-semibold">x</h1>; }`, V3, { fontSize: 30 }).after,
    `export function A(){ return <h1 className="text-3xl/7 font-semibold">x</h1>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <p className="font-medium">x</p>; }`, V4, { fontSize: 24 }).after,
    `export function A(){ return <p className="font-medium text-2xl/[inherit]">x</p>; }`,
  );

  // Color: v4 never approximates sRGB hex to OKLCH; matches black/white & constant @theme hex; v3 exact sRGB hex palette + zero rounding
  const v4WithThemeColor: Look = { ...V4, theme: { colors: { "gray-700": "#333333" } } };
  assert.equal(
    runEdit(`export function A(){ return <p className="text-gray-500">x</p>; }`, v4WithThemeColor, { foreground: "#2B3A67" }).after,
    `export function A(){ return <p className="text-[#2B3A67]">x</p>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="bg-gray-100">x</div>; }`, v4WithThemeColor, { background: "#155DFC" }).after,
    `export function A(){ return <div className="bg-[#155DFC]">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="bg-gray-100">x</div>; }`, v4WithThemeColor, { background: "#FFFFFF" }).after,
    `export function A(){ return <div className="bg-white">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <p className="text-black">x</p>; }`, v4WithThemeColor, { foreground: "#333333" }).after,
    `export function A(){ return <p className="text-gray-700">x</p>; }`,
  );
  const v3Prefixed: Look = { ...V3, theme: { prefix: "tw-", colors: { leaf: "#244a40" } } };
  assert.equal(
    runEdit(`export function A(){ return <div className="bg-white">x</div>; }`, V3, { background: "#2563eb" }).after,
    `export function A(){ return <div className="bg-blue-600">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="tw-bg-white">x</div>; }`, v3Prefixed, { background: "#244a40" }).after,
    `export function A(){ return <div className="tw-bg-leaf">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="tw-bg-white">x</div>; }`, v3Prefixed, { background: "#244a41" }).after,
    `export function A(){ return <div className="tw-bg-[#244a41]">x</div>; }`,
  );
}

/** Rule 4: Keep breakpoints, dark mode, hover states, `!`, and exact class order. */
function rule4VariantsImportantAndOrder() {
  // Multi-property edit keeps every token in its exact original slot — never teleports!
  const multi = runEdit(
    `export function A(){ return <div className="rounded-md bg-white p-6 md:gap-8 dark:bg-black hover:bg-gray-100">x</div>; }`,
    V4,
    { borderRadius: 12, background: "#000000", padding: 20 },
  );
  assert.equal(
    multi.after,
    `export function A(){ return <div className="rounded-xl bg-black p-5 md:gap-8 dark:bg-black hover:bg-gray-100">x</div>; }`,
  );
  // Preserves `!` in-place (v3 leading `!`, v4 trailing `!`)
  const v3Tw: Look = { ...V3, theme: { prefix: "tw-" } };
  assert.equal(
    runEdit(`export function A(){ return <div className="!tw-p-3 tw-flex">x</div>; }`, v3Tw, { padding: 16 }).after,
    `export function A(){ return <div className="!tw-p-4 tw-flex">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="p-3! flex">x</div>; }`, V4, { padding: 16 }).after,
    `export function A(){ return <div className="p-4! flex">x</div>; }`,
  );
}

/** Rule 5: Safe `cn(...)` edits vs computed `className` fallback. */
function rule5ComputedClassFallback() {
  // Conditional object key in cn/clsx refuses conditional branch without corrupting object literal
  const objCond = runEdit(
    `export function A({ active }: { active: boolean }){ return <div className={cn("p-4", { "bg-blue-500": active })}>x</div>; }`,
    V4,
    { background: "#111111" },
  );
  assert.equal(objCond.change.edits.length, 0);
  assert.equal(objCond.change.unresolved.length, 1);
  assert.match(objCond.change.unresolved[0].why, /bg-blue-500/);

  // Computed classNames fall back cleanly to CSS module / inline styles (NOT unresolved!)
  for (const expr of [
    `cva({ intent: "primary" })`,
    `cardClass`,
    `active ? "p-4" : "p-6"`,
    "`card-${size}`",
  ]) {
    const r = runEdit(
      `export function A({ active, size, cardClass }: any){ return <div className={${expr}}>x</div>; }`,
      V4,
      { borderRadius: 12 },
    );
    assert.deepEqual(r.change.unresolved, [], `Expected fallback for ${expr}`);
    assert.match(r.after, /style=\{\{ borderRadius: 12 \}\}/, `Expected inline fallback for ${expr}`);
  }

  // CSS module className in a Tailwind app falls back to editing the single-use CSS module rule
  const cssMod = runEdit(
    `import styles from "./A.module.css";\nexport function A(){ return <h2 className={styles.title}>Spring harvest</h2>; }\n`,
    V3,
    { fontSize: 32 },
    { extraFiles: { "A.module.css": ".title { font-size: 24px; }\n" } },
  );
  assert.deepEqual(cssMod.change.unresolved, []);
  assert.equal(cssMod.all.get("A.module.css"), ".title { font-size: 32px; }\n");

  // Opaque expression beside static Tailwind words: replaces explicit static token in-place, falls back for brand-new property
  const opaque = runEdit(
    `export function A({ cardStyles }: any){ return <div className={cn(cardStyles, "gap-2")}>x</div>; }`,
    V4,
    { gap: 16, background: "#111111" },
  );
  assert.deepEqual(opaque.change.unresolved, []);
  assert.equal(
    opaque.after,
    `export function A({ cardStyles }: any){ return <div className={cn(cardStyles, "gap-4")} style={{ backgroundColor: "#111111" }}>x</div>; }`,
  );
}

/** Validate all 5 real-component before-and-after diffs from the codebase. */
function fiveRealComponentDiffs() {
  // 1. scripts/editor/next-workspace/apps/shop/src/ui/HarvestCard.jsx:27 (TW v3 prefix "tw-", padding: 18 -> tw-p-[18px])
  const harvestDir = path.join(root, "scripts/editor/next-workspace/apps/shop");
  const harvestTheme = extractTailwindTheme(harvestDir, "/*! tailwindcss v3.4.19 */", [path.join(harvestDir, "src/app/globals.css")]);
  const harvestCode = readFileSync(path.join(harvestDir, "src/ui/HarvestCard.jsx"), "utf8");
  const harvestParts = readFile(harvestCode, "src/ui/HarvestCard.jsx").parts;
  const buttonIdx = harvestParts.findIndex((p) => p.tag === "button");
  const d1 = runEdit(harvestCode, { ...harvestTheme, classes: {} }, { padding: 18 }, { file: "src/ui/HarvestCard.jsx", partIndex: buttonIdx });
  assert.ok(
    d1.after.includes(`<button className="tw-rounded-lg tw-p-[18px] tw-bg-leaf tw-text-white" onClick={() => setBags(bags + 1)}>`),
    d1.after,
  );

  // 2. components/modals/send-feedback.tsx:85 (gap-x-4 gap-y-1 + gap: 16 -> gap-4)
  const feedbackCode = readFileSync(path.join(root, "components/modals/send-feedback.tsx"), "utf8");
  const feedbackParts = readFile(feedbackCode, "components/modals/send-feedback.tsx").parts;
  const dlIdx = feedbackParts.findIndex((p) => p.tag === "dl");
  const d2 = runEdit(feedbackCode, V4, { gap: 16 }, { file: "components/modals/send-feedback.tsx", partIndex: dlIdx });
  assert.ok(d2.after.includes(`<dl className="grid grid-cols-[auto_1fr] gap-4">`), d2.after);

  // 3. components/ui/card.tsx:12-19 (cn(...) + studio-os app/globals.css @theme inline --radius-dialog: 12px)
  const studioTheme = extractTailwindTheme(root, "/*! tailwindcss v4.0.0 */", ["app/globals.css"]);
  const cardCode = readFileSync(path.join(root, "components/ui/card.tsx"), "utf8");
  const d3 = runEdit(cardCode, { ...studioTheme, classes: {} }, { borderRadius: 12 }, { file: "components/ui/card.tsx", partIndex: 0 });
  assert.ok(
    d3.after.includes(`"relative overflow-hidden rounded-dialog bg-card-bg text-text-primary transition-all duration-150 ease-out"`),
    d3.after,
  );
  assert.ok(d3.after.includes(`hover:bg-surface-hover`), "preserves conditional hover branch");

  // 4. scripts/editor/fresh-next/app/page.tsx:16 (text-3xl ... leading-10 text-black dark:text-zinc-50 + fontSize: 36 -> text-4xl)
  const freshCode = readFileSync(path.join(root, "scripts/editor/fresh-next/app/page.tsx"), "utf8");
  const freshParts = readFile(freshCode, "app/page.tsx").parts;
  const h1Idx = freshParts.findIndex((p) => p.tag === "h1");
  const d4 = runEdit(freshCode, V4, { fontSize: 36 }, { file: "app/page.tsx", partIndex: h1Idx });
  assert.ok(
    d4.after.includes(`<h1 className="max-w-xs text-4xl font-semibold leading-10 tracking-tight text-black dark:text-zinc-50">`),
    d4.after,
  );

  // 5. components/pinterest-import-dialog.tsx:273 (text-[12px] text-gray-500 ... hover:text-white + foreground: "#2B3A67")
  const pinCode = readFileSync(path.join(root, "components/pinterest-import-dialog.tsx"), "utf8");
  const pinParts = readFile(pinCode, "components/pinterest-import-dialog.tsx").parts;
  const pinIdx = pinParts.findIndex(
    (p) => p.classes.how === "written" && p.classes.words.some((w) => w.text.includes("text-[12px] text-gray-500 transition-colors hover:text-white")),
  );
  assert.ok(pinIdx >= 0, "Expected target element in pinterest-import-dialog.tsx");
  const d5 = runEdit(pinCode, { ...studioTheme, classes: {} }, { foreground: "#2B3A67" }, { file: "components/pinterest-import-dialog.tsx", partIndex: pinIdx });
  assert.ok(d5.after.includes(`className="text-[12px] text-[#2B3A67] transition-colors hover:text-white"`), d5.after);
}

/** Rule 7: Non-Tailwind apps (including generic `@layer theme`) stay completely unchanged. */
async function rule7NonTailwindUnchanged() {
  // Unit check: generic @layer theme without Tailwind markers never triggers tailwind: true
  const plainLook = lookOf(`@layer theme { :root { --brand: #123456; --radius-lg: 12px; } } .card { padding: 16px; }`, ["card"]);
  assert.equal(plainLook.tailwind, false);

  // Real Vite build check with generic @layer theme + CSS module
  const folder = makeViteApp({
    "package.json": `{"name":"plain-layer","private":true,"type":"module"}`,
    "index.html": `<!doctype html><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body>`,
    "src/main.jsx": `import "./app.css"; import { createRoot } from "react-dom/client"; import { Card } from "./Card"; createRoot(document.getElementById("root")).render(<Card />);`,
    "src/app.css": `@layer theme { :root { --surface: #fafafa; } }\n.box { border-radius: 8px; }\n`,
    "src/Card.module.css": `.panel { padding: 16px; background: #ffffff; }\n`,
    "src/Card.jsx": `import styles from "./Card.module.css";\nexport function Card() { return <section className={styles.panel}><h2 className="box">Hello</h2><p>Note</p></section>; }\n`,
  });
  const workshop = folderWorkshop({ folder });
  const opened = await workshop.open({ file: "src/Card.jsx" });
  assert.equal(opened.doc.source.look.tailwind, false, "Generic @layer theme must not flip tailwind: true");
  const { doc } = applyOps(opened.doc, [
    { op: "style", part: "src/Card.jsx#Card.section.1", set: { padding: 24 } },
    { op: "style", part: "src/Card.jsx#Card.h2.1", set: { fontSize: 28 } },
    { op: "style", part: "src/Card.jsx#Card.p.1", set: { fontSize: 18 } },
  ]);
  const kept = await workshop.keep(doc, []);
  assert.ok(kept.ok, JSON.stringify(kept));
  assert.match(kept.diff, /padding: 24px;/, "Edits CSS module rule as before");
  assert.match(kept.diff, /\.box \{ border-radius: 8px; font-size: 28px; \}/, "Edits single-use plain CSS rule as before");
  assert.match(kept.diff, /style=\{\{ fontSize: 18 \}\}/, "Writes inline style on bare element as before, never Tailwind");
  assert.doesNotMatch(kept.diff, /\bp-6\b|text-\[28px\]|text-lg/);
}

/** Rule 6: Real Vite+Tailwind rebuilds verifying Stage 1 compiled-CSS fallback, Stage 2 `!` retry, and all 5 families in Chromium. */
async function rule6RealBuildAndVerification(browser?: Browser) {
  // Helper to verify stylesFromHtml ignores `<style>` inside `<script>` tags
  const fakeHtml = `<!doctype html><html><head><script>const x = "<style>.p-6{padding:24px}</style>";</script><style>.p-4{padding:16px}</style></head><body></body></html>`;
  const extractedCss = stylesFromHtml(fakeHtml);
  assert.deepEqual(
    missingTailwindClasses(
      [
        { part: "a", property: "padding", className: "p-4" },
        { part: "a", property: "padding", className: "p-6" },
        { part: "a", property: "background-color", className: "hover:bg-[#111111]", state: "hover" },
      ],
      extractedCss,
    ),
    [
      { part: "a", property: "padding" },
      { part: "a", property: "background-color on hover" },
    ],
  );

  // 1) Stage 1 automatic fallback when a file is excluded by `@source not` (emitted utility does NOT compile)
  const stage1Folder = makeViteApp({
    "package.json": `{"name":"tw-stage1","private":true,"type":"module"}`,
    "postcss.config.mjs": `export default { plugins: { "@tailwindcss/postcss": {} } };\n`,
    "index.html": `<!doctype html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>`,
    "src/app.css": `@import "tailwindcss";\n@source not "./Excluded.tsx";\n`,
    "src/main.tsx": `import "./app.css"; import { createRoot } from "react-dom/client"; import { App } from "./App"; createRoot(document.getElementById("root")!).render(<App />);`,
    "src/Excluded.tsx": `export function Excluded() { return <section className="card">Outside scan</section>; }\n`,
    "src/App.tsx": `import { Excluded } from "./Excluded";\nexport function App() { return <main className="p-4 bg-white"><Excluded /></main>; }\n`,
  });
  const stage1Workshop = folderWorkshop({ folder: stage1Folder });
  const stage1Opened = await stage1Workshop.open({ file: "src/App.tsx" });
  assert.equal(stage1Opened.doc.source.look.tailwind, true);
  const { doc: stage1Doc } = applyOps(stage1Opened.doc, {
    op: "style",
    part: "src/Excluded.tsx#Excluded.section.1",
    set: { padding: 24 },
  });
  const stage1Kept = await stage1Workshop.keep(stage1Doc, []);
  assert.ok(stage1Kept.ok && stage1Kept.html, JSON.stringify(stage1Kept));
  // Because p-6 was NOT compiled for Excluded.tsx, Stage 1 automatically fell back to inline style!
  assert.doesNotMatch(stage1Kept.diff, /\bp-6\b/, "Uncompiled class must not be kept");
  assert.match(stage1Kept.diff, /style=\{\{ paddingTop: 24, paddingRight: 24, paddingBottom: 24, paddingLeft: 24 \}\}/);

  // 2) Stage 2 specificity loss -> `!` retry wins, AND 5-family live Tailwind v4 compilation check
  const stage2Folder = makeViteApp({
    "package.json": `{"name":"tw-stage2","private":true,"type":"module"}`,
    "postcss.config.mjs": `export default { plugins: { "@tailwindcss/postcss": {} } };\n`,
    "index.html": `<!doctype html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>`,
    "src/app.css": `@import "tailwindcss";\n@theme { --radius-card: 14px; --color-ink: #334455; }\n.hero { padding: 8px; min-height: 40px; }\n`,
    "src/main.tsx": `import "./app.css"; import { createRoot } from "react-dom/client"; import { Panel } from "./Panel"; createRoot(document.getElementById("root")!).render(<Panel />);`,
    "src/Panel.tsx": `export function Panel() {
  return (
    <section className="hero rounded-lg bg-white p-2 flex flex-col gap-x-4 gap-y-1">
      <h1 className="text-xl font-semibold text-black dark:text-white">Title</h1>
      <p className="text-sm text-gray-500">Body</p>
    </section>
  );
}\n`,
  });
  const stage2Workshop = folderWorkshop({ folder: stage2Folder });
  const stage2Opened = await stage2Workshop.open({ file: "src/Panel.tsx" });
  assert.equal(stage2Opened.doc.source.look.tailwind, true);
  assert.equal(stage2Opened.doc.source.look.v4, true);

  const { doc: stage2Doc } = applyOps(stage2Opened.doc, [
    { op: "style", part: "src/Panel.tsx#Panel.section.1", set: { padding: 24, gap: 16, borderRadius: 14, background: "#F4F1EA" } },
    { op: "style", part: "src/Panel.tsx#Panel.h1.1", set: { fontSize: 30, foreground: "#334455" } },
  ]);
  const pass1 = await stage2Workshop.keep(stage2Doc, []);
  assert.ok(pass1.ok && pass1.html, JSON.stringify(pass1));
  // Pass 1 replaces every conflicting class in-place without stacking
  assert.match(pass1.diff, /<section className="hero rounded-card bg-\[#F4F1EA\] p-6 flex flex-col gap-4">/);
  assert.match(pass1.diff, /<h1 className="text-3xl\/\[1\.4\] font-semibold text-ink dark:text-white">/);
  const compiledPass1 = compiledClassesOf(stylesFromHtml(pass1.html));
  for (const cls of ["rounded-card", "bg-[#F4F1EA]", "p-6", "gap-4", "text-3xl/[1.4]", "text-ink"]) {
    assert.ok(compiledPass1.has(cls), `Expected ${cls} to be compiled into rebuilt CSS`);
  }

  // Pass 2 simulates `checkChange` reporting `padding-top` lost to unlayered `.hero { padding: 8px; }`
  const pass2 = await stage2Workshop.keep(stage2Doc, [
    { part: "src/Panel.tsx#Panel.section.1", property: "padding-top" },
  ]);
  assert.ok(pass2.ok && pass2.html, JSON.stringify(pass2));
  assert.match(pass2.diff, /\bp-6!/, "Lost property retries with v4 trailing `!`");
  assert.ok(compiledClassesOf(stylesFromHtml(pass2.html)).has("p-6!"));

  if (browser) {
    // Each built HTML has its own sha256 script-src CSP, so open a fresh page per document.
    const checkPage = async <T,>(html: string, fn: (page: Awaited<ReturnType<Browser["newPage"]>>) => Promise<T>) => {
      const page = await browser.newPage();
      try {
        await page.setContent(html);
        await page.locator("section").waitFor();
        return await fn(page);
      } finally {
        await page.close();
      }
    };

    assert.equal(
      await checkPage(stage1Kept.html, (page) => page.locator("section").evaluate((el) => getComputedStyle(el).paddingTop)),
      "24px",
      "Stage 1 fallback wins in Chromium",
    );

    assert.equal(
      await checkPage(pass1.html, (page) => page.locator("section").evaluate((el) => getComputedStyle(el).paddingTop)),
      "8px",
      "Unlayered .hero beats @layer utilities p-6 on pass 1",
    );

    const computed = await checkPage(pass2.html, (page) =>
      page.evaluate(() => {
        const section = getComputedStyle(document.querySelector("section")!);
        const h1 = getComputedStyle(document.querySelector("h1")!);
        return {
          paddingTop: section.paddingTop,
          rowGap: section.rowGap,
          columnGap: section.columnGap,
          borderRadius: section.borderTopLeftRadius,
          backgroundColor: section.backgroundColor,
          fontSize: h1.fontSize,
          lineHeight: h1.lineHeight,
          color: h1.color,
        };
      }),
    );
    assert.deepEqual(computed, {
      paddingTop: "24px",
      rowGap: "16px",
      columnGap: "16px",
      borderRadius: "14px",
      backgroundColor: "rgb(244, 241, 234)",
      fontSize: "30px",
      lineHeight: "42px",
      color: "rgb(51, 68, 85)",
    });
  }

  // Sanity check cssOf matches expectations for 4-corner radius & split gap
  assert.deepEqual(cssOf({ borderRadius: "8 8 0 0", gap: "8 24" }), {
    "border-radius": "8px 8px 0 0",
    "row-gap": "8px",
    "column-gap": "24px",
  });
}

/** Regression tests for all adversarial audit findings (#1–#4, #6; #5 runs in next-proof.ts). */
function verifierRegressions() {
  // #1: Compiled look.classes takes precedence over static text-/bg-/border- guesses
  const customLook: Look = {
    ...V4,
    classes: {
      "bg-mesh": { base: ["background-image"] },
      "bg-panel": { base: ["background-color", "box-shadow"] },
      "border-hairline": { base: ["border-top-width", "border-right-width", "border-bottom-width", "border-left-width"] },
      "text-hero": { base: ["font-size", "line-height"] },
      "text-gray-500": { base: ["color"] },
    },
  };
  assert.equal(
    runEdit(`export function A(){ return <h1 className="text-hero text-gray-500">Hi</h1>; }`, customLook, { foreground: "#2B3A67" }).after,
    `export function A(){ return <h1 className="text-hero text-[#2B3A67]">Hi</h1>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <h1 className="text-hero text-gray-500">Hi</h1>; }`, customLook, { fontSize: 36 }).after,
    `export function A(){ return <h1 className="text-4xl/[inherit] text-gray-500">Hi</h1>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="bg-mesh bg-panel">x</div>; }`, customLook, { background: "#F4F1EA" }).after,
    `export function A(){ return <div className="bg-mesh bg-panel bg-[#F4F1EA]">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="border-hairline">x</div>; }`, customLook, { borderColor: "#2B3A67" }).after,
    `export function A(){ return <div className="border-hairline border-[#2B3A67]">x</div>; }`,
  );

  // #2: Plain :root vars outside @layer theme must never hijack v4 prefix or pollute @theme tokens
  const rootDir = tempDir("studio-tw-root-");
  const rootCss = path.join(rootDir, "app.css");
  writeFileSync(rootCss, `@import "tailwindcss";\n:root { --letter-spacing: 0.02em; --radius: 0.625rem; --color-brand: #ff0000; }\n`);
  const builtRootCss = [
    `/*! tailwindcss v4.1.0 */`,
    `@layer theme { :root, :host { --text-3xl: 1.875rem; } }`,
    `:root { --letter-spacing: 0.02em; --radius: 0.625rem; --color-brand: #ff0000; }`,
  ].join("\n");
  const rootTheme = extractTailwindTheme(rootDir, builtRootCss, [rootCss]);
  assert.equal(rootTheme.tailwind, true);
  assert.equal(rootTheme.theme?.prefix, undefined, "Plain :root --letter-spacing must not invent prefix 'letter'");
  assert.equal(rootTheme.radii.DEFAULT, undefined, "Plain :root --radius outside @theme must not set radii.DEFAULT");
  assert.equal(rootTheme.theme?.colors?.brand, undefined, "Plain :root --color-brand outside @theme must not invent bg-brand");

  // #3A: shadcn/ui Tailwind v4 @theme inline calc(var(--radius) ...) shadows built-in sm/md/xl
  const shadcnDir = tempDir("studio-tw-shadcn-");
  const shadcnCss = path.join(shadcnDir, "app.css");
  writeFileSync(
    shadcnCss,
    `
@import "tailwindcss";
:root { --radius: 0.625rem; }
@theme inline {
  --radius-sm: calc(var(--radius) - 4px);
  --radius-md: calc(var(--radius) - 2px);
  --radius-lg: var(--radius);
  --radius-xl: calc(var(--radius) + 4px);
}
`,
  );
  const shadcnTheme = extractTailwindTheme(shadcnDir, "/*! tailwindcss v4.1.0 */", [shadcnCss]);
  const shadcnLook: Look = { ...shadcnTheme, classes: {} };
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, shadcnLook, { borderRadius: 4 }).after,
    `export function A(){ return <div className="rounded-[4px]">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, shadcnLook, { borderRadius: 6 }).after,
    `export function A(){ return <div className="rounded-sm">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, shadcnLook, { borderRadius: 12 }).after,
    `export function A(){ return <div className="rounded-[12px]">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, shadcnLook, { borderRadius: 14 }).after,
    `export function A(){ return <div className="rounded-xl">x</div>; }`,
  );
  // Dynamic viewport calc() shadows default sm/md without guessing
  const dynCalcDir = tempDir("studio-tw-dyncalc-");
  const dynCalcCss = path.join(dynCalcDir, "app.css");
  writeFileSync(dynCalcCss, `@import "tailwindcss";\n@theme inline { --radius-sm: calc(1vw + 2px); --radius-md: clamp(4px, 1vw, 10px); }\n`);
  const dynCalcLook: Look = { ...extractTailwindTheme(dynCalcDir, "/*! tailwindcss v4.1.0 */", [dynCalcCss]), classes: {} };
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, dynCalcLook, { borderRadius: 4 }).after,
    `export function A(){ return <div className="rounded-[4px]">x</div>; }`,
  );
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-lg">x</div>; }`, dynCalcLook, { borderRadius: 6 }).after,
    `export function A(){ return <div className="rounded-[6px]">x</div>; }`,
  );

  // #3B: Individual default resets (`initial`) and v3 dynamic theme.extend overrides shadow built-in scales
  const resetDir = tempDir("studio-tw-unset-");
  const resetCss = path.join(resetDir, "app.css");
  writeFileSync(resetCss, `@import "tailwindcss";\n@theme { --radius-lg: initial; --text-xl: initial; }\n`);
  const resetLook: Look = { ...extractTailwindTheme(resetDir, "/*! tailwindcss v4.1.0 */", [resetCss]), classes: {} };
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-md leading-6">x</div>; }`, resetLook, { borderRadius: 8, fontSize: 20 }).after,
    `export function A(){ return <div className="rounded-[8px] leading-6 text-[20px]">x</div>; }`,
  );

  const v3ShadowDir = tempDir("studio-tw-v3shadow-");
  const v3ShadowCss = path.join(v3ShadowDir, "app.css");
  writeFileSync(v3ShadowCss, "@tailwind utilities;\n");
  writeFileSync(
    path.join(v3ShadowDir, "tailwind.config.js"),
    `module.exports = { theme: { extend: { borderRadius: { lg: "var(--radius)" }, colors: { blue: { 600: "var(--brand)" } } } } };\n`,
  );
  const v3ShadowLook: Look = { ...extractTailwindTheme(v3ShadowDir, "/*! tailwindcss v3.4.19 */", [v3ShadowCss]), classes: {} };
  assert.equal(
    runEdit(`export function A(){ return <div className="rounded-md bg-white">x</div>; }`, v3ShadowLook, { borderRadius: 8, background: "#2563eb" }).after,
    `export function A(){ return <div className="rounded-[8px] bg-[#2563eb]">x</div>; }`,
  );

  // #3C: Dynamic html { font-size: clamp(...) } prevents assuming 1rem === 16px
  const dynRootDir = tempDir("studio-tw-dynroot-");
  const dynRootCss = path.join(dynRootDir, "app.css");
  writeFileSync(dynRootCss, `@import "tailwindcss";\nhtml { font-size: clamp(14px, 1vw, 18px); }\n`);
  const dynRootLook: Look = { ...extractTailwindTheme(dynRootDir, "/*! tailwindcss v4.1.0 */\nhtml{font-size:clamp(14px,1vw,18px)}", [dynRootCss]), classes: {} };
  assert.equal(
    runEdit(`export function A(){ return <h1 className="p-2 text-3xl leading-10">x</h1>; }`, dynRootLook, { padding: 16, fontSize: 36 }).after,
    `export function A(){ return <h1 className="p-[16px] text-[36px] leading-10">x</h1>; }`,
  );

  // #4: Hosted Zod caps enforced by extractTailwindTheme (colors <= 512, lineHeight <= 64 chars)
  const capDir = tempDir("studio-tw-caps-");
  const capCss = path.join(capDir, "app.css");
  const manyColors = Array.from({ length: 600 }, (_, i) => `  --color-c${i}: #${(0x100000 + i).toString(16)};`).join("\n");
  const longLH = `calc(1rem + 2px + 3px + 4px + 5px + 6px + 7px + 8px + 9px + 10px + 11px + 12px)`;
  writeFileSync(capCss, `@import "tailwindcss";\n@theme {\n${manyColors}\n  --text-mega: 48px;\n  --text-mega--line-height: ${longLH};\n}\n`);
  const capped = extractTailwindTheme(capDir, "/*! tailwindcss v4.1.0 */", [capCss]);
  assert.ok(Object.keys(capped.theme?.colors ?? {}).length <= 512, "Colors must stay within hosted Zod cap (512)");
  const megaLH = capped.theme?.fontSizes?.mega?.lineHeight;
  assert.ok(megaLH === undefined || megaLH.length <= 64, "lineHeight must stay within hosted Zod cap (64 chars)");

  // #6: Deleting or replacing all tokens in a middle template quasi preserves separating space
  assert.equal(
    runEdit("export function A({ a, b }: any){ return <div className={`p-4 ${a} px-4 ${b}`}>x</div>; }", V4, { padding: 20 }).after,
    "export function A({ a, b }: any){ return <div className={`p-5 ${a} ${b}`}>x</div>; }",
  );
  assert.equal(
    runEdit("export function A({ a, b }: any){ return <div className={`${a} px-4 ${b}`}>x</div>; }", V4, { padding: { left: 24, right: 24 } }).after,
    "export function A({ a, b }: any){ return <div className={`${a} px-6 ${b}`}>x</div>; }",
  );
}

export async function tailwindKeepProof(browser?: Browser) {
  try {
    rule1ThemeAndDetection();
    rule2ReplaceNeverStack();
    rule3ExactValuesZeroRounding();
    rule4VariantsImportantAndOrder();
    rule5ComputedClassFallback();
    fiveRealComponentDiffs();
    verifierRegressions();
    await rule7NonTailwindUnchanged();
    await rule6RealBuildAndVerification(browser);
    console.log("ok Tailwind Keep rules 1–7, 5 families, 5 real diffs, verifier regressions, Stage 1 fallback & Stage 2 retry");
  } finally {
    for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
  }
}

const direct = process.argv[1] && path.resolve(process.argv[1]).endsWith("tailwind-keep-proof.ts");
if (direct) {
  (async () => {
    let browser: Browser | undefined;
    try {
      if (process.env.STUDIO_OS_DISABLE_SCREENSHOT !== "true") {
        const { chromium } = await import("playwright");
        browser = await chromium.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined });
      }
      await tailwindKeepProof(browser);
    } finally {
      await browser?.close();
    }
  })().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
