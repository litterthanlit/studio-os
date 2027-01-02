// Draws a change before anyone approves it. The app is copied, the change is made in the copy, and the component is
// opened from there, so the person's own files stay as they are.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { applyEdits } from "@/lib/cloud/edits";
import { compiledClassesOf } from "./tailwind-theme";
import { pathIn, type Change, type EmittedTailwind, type Files, type Lost } from "./write";
import { openComponent, type Opened, type Opening } from "./open";

const HEAVY = new Set(["node_modules", ".git", ".next", ".turbo", ".vercel", "dist", "build", "out", "coverage"]);

/** Extracts `<style>` blocks from a built page's `<head>` without reading `<script>` bodies. */
export function stylesFromHtml(html: string): string {
  const headEnd = html.indexOf("</head>");
  const head = (headEnd >= 0 ? html.slice(0, headEnd) : html).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  const css: string[] = [];
  for (const match of head.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    css.push(match[1].replace(/<\\\/(style)/gi, "</$1"));
  }
  return css.join("\n");
}

/** Returns `{ part, property }` entries for emitted Tailwind classes absent from the rebuilt stylesheet. */
export function missingTailwindClasses(emitted: EmittedTailwind[], compiledOrCss: Set<string> | string): Lost[] {
  if (!emitted.length) return [];
  const compiled = compiledOrCss instanceof Set ? compiledOrCss : compiledClassesOf(compiledOrCss);
  const seen = new Set<string>();
  const missing: Lost[] = [];
  for (const entry of emitted) {
    if (compiled.has(entry.className)) continue;
    const property = entry.state ? `${entry.property} on ${entry.state}` : entry.property;
    const key = `${entry.part}\0${property}`;
    if (seen.has(key)) continue;
    seen.add(key);
    missing.push({ part: entry.part, property });
  }
  return missing;
}

/** What the files say with the change made. */
export function changedFiles(files: Files, change: Change, rootPath: string): Map<string, string> {
  const paths = [...new Set(change.edits.map((e) => e.path))];
  const after = applyEdits(Object.fromEntries(paths.map((path) => [path, Buffer.from(files[path])])), { rootPath, paths }, change.edits);
  return new Map(paths.map((path) => [path, Buffer.from(after[path]).toString("utf8")]));
}

export const openChanged = (opening: Opening, files: Files, change: Change): Promise<Opened> =>
  inCopy(opening.folder, opening.root ?? "", files, change, (folder) => openComponent({ ...opening, folder }));

/** Runs with the app's folder as it would be with the change made. The copy is gone once this is done. */
export async function inCopy<T>(at: string, root: string, files: Files, change: Change, run: (folder: string) => Promise<T>): Promise<T> {
  const folder = realpathSync(at);
  // The app may reach for a package or a config above its own folder, so the copy has the same neighbours.
  const depth = root ? root.split("/").length : 0;
  const top = depth ? join(folder, ...Array<string>(depth).fill("..")) : folder;
  const space = mkdtempSync(join(realpathSync(tmpdir()), "studio-check-"));
  const copy = join(space, basename(top) || "app", relative(top, folder));
  try {
    mkdirSync(copy, { recursive: true });
    for (let [from, to] = [dirname(folder), dirname(copy)]; to !== space; [from, to] = [dirname(from), dirname(to)]) neighbours(from, to);
    cpSync(folder, copy, { recursive: true, filter: (path) => path === folder || !HEAVY.has(basename(path)) || !/^(?:node_modules|\.git)$/.test(basename(path)) && relative(folder, path).includes(sep) });
    neighbours(folder, copy, "node_modules");
    for (const [path, text] of changedFiles(files, change, root)) writeFileSync(join(copy, relative(pathIn(root, "") || ".", path)), text);
    return await run(copy);
  } finally {
    rmSync(space, { recursive: true, force: true });
  }
}

function neighbours(from: string, to: string, only?: string) {
  for (const name of only ? [only] : readdirSync(from)) if (existsSync(join(from, name)) && !existsSync(join(to, name)) && name !== ".git") symlinkSync(join(from, name), join(to, name));
}
