// A workshop over one app's folder on this computer. Keep builds in a copy. The person's files change only after an
// approval, and then only by exactly the change that was approved.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { ownFile } from "@/packages/instrument/src/app";
import { writeAll } from "@/packages/instrument/src/keep";
import type { EditorDoc } from "../document";
import type { Built, Found, Review, Wanted, Workshop } from "../workshop";
import type { Drawing, Entry } from "../reach";
import { componentsIn, openComponent } from "./open";
import { placesIn, readable, type Sources } from "./places";
import { changedFiles, inCopy, missingTailwindClasses, openChanged, stylesFromHtml } from "./rebuild";
import { changeFor, hashOf, pathIn, type Change, type EmittedTailwind, type Files } from "./write";

export type AppFolder = {
  folder: string;
  /** Where the app's folder is in the repo. */
  root?: string;
  repo?: string | null;
  commit?: () => string | null;
};
const MOST_FOUND = 40;
/** At a time. Each one is a build. */
export const MOST_DRAWN = 12;
const SKIP = new Set(["node_modules", "dist", "build", "out", "coverage", "public"]);

export function folderWorkshop({ folder: at, root = "", repo = null, commit = () => null }: AppFolder): Workshop {
  const folder = realpathSync(at);
  const local = { designId: crypto.randomUUID(), revision: 0 };
  const kept = new Map<string, { change: Change; files: Files; forwarding: Entry[]; review: Review; approved: boolean }>();
  const reviewed = (id: string, { designId, revision }: Review) => {
    const it = kept.get(id);
    return it && it.review.designId === designId && it.review.revision === revision ? it : undefined;
  };
  /** What the last write changed, to put it back in one step. */
  let written: { designId: string; receipt: string; files: Parameters<typeof writeAll>[1] } | undefined;
  let approvedFiles: Built["doc"]["approvedFiles"];
  const remember = (files: Parameters<typeof writeAll>[1]) => {
    approvedFiles = Object.fromEntries(files.map(({ file, before, after }) => [file, { before: hashOf(before), after: hashOf(after) }]));
  };
  const open = async (wanted: Wanted): Promise<Built> => {
    const built = await openComponent({ ...wanted, folder, root, repo, commit: commit() });
    return approvedFiles ? { ...built, doc: { ...built.doc, approvedFiles } } : built;
  };
  const read = (doc: EditorDoc) => Object.keys(doc.source.files).filter((file) => ownFile(folder, join(folder, file)) === file && existsSync(join(folder, file)));

  /** The app's own files, with nothing in them run. */
  const walk = (dir: string, each: (path: string, file: string) => void) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name) && !entry.name.startsWith(".")) walk(path, each);
        continue;
      }
      const file = ownFile(folder, path);
      if (file) each(path, file);
    }
  };
  const places = () => {
    const sources: Sources = {};
    walk(folder, (path, file) => { if (readable(file)) sources[file] = readFileSync(path, "utf8"); });
    return placesIn(sources);
  };

  return {
    async find(words) {
      const asked = words.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      const found: (Found & { score: number })[] = [];
      walk(folder, (path, file) => {
        if (!/\.[jt]sx$/.test(file) || /\.(?:test|spec|stories)\./.test(file)) return;
        const text = readFileSync(path, "utf8");
        const names = componentsIn(text);
        if (!names.length) return;
        const [called, says] = [`${file} ${names.join(" ")}`.toLowerCase(), text.toLowerCase()];
        const score = asked.reduce((sum, word) => sum + (called.includes(word) ? 3 : says.includes(word) ? 1 : 0), 0);
        if (score || !asked.length) found.push({ file, names, score });
      });
      return found.sort((a, b) => b.score - a.score || a.file.length - b.file.length || a.file.localeCompare(b.file)).slice(0, MOST_FOUND).map(({ file, names }) => ({ file, names }));
    },
    open,
    code: async (doc) => Object.fromEntries(read(doc).map((file) => [file, readFileSync(join(folder, file), "utf8")])),
    async keep(doc, lost, review = local) {
      const files: Files = Object.fromEntries(read(doc).map((file) => [pathIn(root, file), readFileSync(join(folder, file))]));
      const app = places();
      let forwarding: Entry[] = [];
      const emitted: EmittedTailwind[] = [];
      let change = changeFor(doc, files, lost, app, (component) => forwarding.push(component), {
        onTailwindClass: (entry) => emitted.push(entry),
      });
      if (!change.ok || !change.edits.length) return change;
      const { entry, drawn } = doc.source;
      const opening = { ...entry, ...drawn, folder, root, repo, commit: doc.source.commit };
      let rebuilt = await openChanged(opening, files, change);
      if (emitted.length) {
        const fallback = missingTailwindClasses(emitted, rebuilt.styles ?? stylesFromHtml(rebuilt.html));
        if (fallback.length) {
          forwarding = [];
          const retried = changeFor(doc, files, lost, app, (component) => forwarding.push(component), { fallback });
          if (!retried.ok || !retried.edits.length) return retried;
          change = retried;
          rebuilt = await openChanged(opening, files, change);
        }
      }
      // Two versions can have the same diff. Each review needs its own approval.
      const id = crypto.randomUUID();
      kept.set(id, { change, files, forwarding, review, approved: false });
      for (const old of [...kept.keys()].slice(0, -20)) kept.delete(old);
      return { ...change, id, html: rebuilt.html };
    },
    async approve(id, _reason, review = local) {
      const it = reviewed(id, review);
      if (!it) return { ok: false, why: "Keep this version again first." };
      it.approved = true;
      return { ok: true, note: "Approved" };
    },
    async write(id, review = local) {
      const it = reviewed(id, review);
      if (!it?.approved) return { ok: false, why: "Keep and approve the current version first." };
      // Another caller can start passing a style without changing either file in the patch.
      if (it.forwarding.length && !it.forwarding.every(places().canForwardStyle)) {
        it.approved = false;
        return { ok: false, why: "This style could now affect another place. Nothing was written. Keep and review the change again." };
      }
      const after = changedFiles(it.files, it.change, root);
      const files = [...after].map(([path, text]) => {
        const file = relative(root || ".", path);
        return { file, path: join(folder, file), before: Buffer.from(it.files[path]).toString("utf8"), after: text };
      });
      const why = writeAll(folder, files);
      if (why) return { ok: false, why };
      it.approved = false;
      const receipt = crypto.randomUUID();
      written = { designId: review.designId, receipt, files };
      remember(files);
      const unresolved = it.change.unresolved.map(({ part, field }) => ({ part, property: field }));
      return { ok: true, receipt, unresolved, note: `Written to ${[...after.keys()].join(", ")}` };
    },
    reach: async (parts, here) => places().reachOf(parts, here),
    async draw(entries, id) {
      const it = id === undefined ? undefined : kept.get(id);
      if (id !== undefined && !it) return entries.map(() => ({ ok: false, why: "Keep this version again first." }));
      const all = async (at: string) => {
        const drawn: Drawing[] = [];
        for (const { file, name } of entries.slice(0, MOST_DRAWN)) {
          try {
            drawn.push({ ok: true, html: (await openComponent({ folder: at, file, name, root, repo })).html });
          } catch (error) {
            drawn.push({ ok: false, why: `Studio couldn’t build it. ${(error as Error).message.split("\n")[0].replaceAll(at, "").slice(0, 200)}` });
          }
        }
        return drawn;
      };
      return it ? inCopy(folder, root, it.files, it.change, all) : all(folder);
    },
    async undo(designId, receipt) {
      if (!written || written.designId !== designId || written.receipt !== receipt)
        return { ok: false, why: "That change is no longer the last write. Nothing was taken back." };
      const reverse = written.files.map((it) => ({ ...it, before: it.after, after: it.before }));
      const why = writeAll(folder, reverse);
      if (why) return { ok: false, why: `Someone changed ${written.files.map((it) => it.file).join(" or ")} after Studio wrote it, so nothing was taken back.` };
      const files = written.files.map((it) => pathIn(root, it.file));
      remember(reverse);
      written = undefined;
      return { ok: true, note: `Taken back in ${files.join(", ")}` };
    },
  };
}
