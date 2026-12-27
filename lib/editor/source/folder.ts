// A workshop over one app's folder on this computer. Keep builds in a copy. The person's files change only after an
// approval, and then only by exactly the change that was approved.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { ownFile } from "@/packages/instrument/src/app";
import { writeAll } from "@/packages/instrument/src/keep";
import type { EditorDoc } from "../document";
import type { Built, Found, Wanted, Workshop } from "../workshop";
import { componentsIn, openComponent } from "./open";
import { changedFiles, openChanged } from "./rebuild";
import { changeFor, pathIn, type Change, type Files } from "./write";

export type AppFolder = {
  folder: string;
  /** Where the app's folder is in the repo. */
  root?: string;
  repo?: string | null;
  commit?: () => string | null;
};
const MOST_FOUND = 40;
const SKIP = new Set(["node_modules", "dist", "build", "out", "coverage", "public"]);

export function folderWorkshop({ folder: at, root = "", repo = null, commit = () => null }: AppFolder): Workshop {
  const folder = realpathSync(at);
  const kept = new Map<string, { change: Change; files: Files }>();
  const approved = new Set<string>();
  const open = (wanted: Wanted): Promise<Built> => openComponent({ ...wanted, folder, root, repo, commit: commit() });
  const read = (doc: EditorDoc) => Object.keys(doc.source.files).filter((file) => ownFile(folder, join(folder, file)) === file && existsSync(join(folder, file)));

  return {
    async find(words) {
      const asked = words.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      const found: (Found & { score: number })[] = [];
      const look = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const path = join(dir, entry.name);
          if (entry.isDirectory()) {
            if (!SKIP.has(entry.name) && !entry.name.startsWith(".")) look(path);
            continue;
          }
          const file = ownFile(folder, path);
          if (!file || !/\.[jt]sx$/.test(file) || /\.(?:test|spec|stories)\./.test(file)) continue;
          const text = readFileSync(path, "utf8");
          const names = componentsIn(text);
          if (!names.length) continue;
          const [called, says] = [`${file} ${names.join(" ")}`.toLowerCase(), text.toLowerCase()];
          const score = asked.reduce((sum, word) => sum + (called.includes(word) ? 3 : says.includes(word) ? 1 : 0), 0);
          if (score || !asked.length) found.push({ file, names, score });
        }
      };
      look(folder);
      return found.sort((a, b) => b.score - a.score || a.file.length - b.file.length || a.file.localeCompare(b.file)).slice(0, MOST_FOUND).map(({ file, names }) => ({ file, names }));
    },
    open,
    code: async (doc) => Object.fromEntries(read(doc).map((file) => [file, readFileSync(join(folder, file), "utf8")])),
    async keep(doc, lost) {
      const files: Files = Object.fromEntries(read(doc).map((file) => [pathIn(root, file), readFileSync(join(folder, file))]));
      const change = changeFor(doc, files, lost);
      if (!change.ok || !change.edits.length) return change;
      const { entry, drawn } = doc.source;
      const { html } = await openChanged({ ...entry, ...drawn, folder, root, repo, commit: doc.source.commit }, files, change);
      kept.set(change.id, { change, files });
      for (const old of [...kept.keys()].slice(0, -20)) kept.delete(old);
      return { ...change, html };
    },
    async approve(id) {
      if (!kept.has(id)) return { ok: false, why: "Keep this version again first." };
      approved.add(id);
      return { ok: true, note: "Approved" };
    },
    async write(id) {
      const it = approved.has(id) ? kept.get(id) : undefined;
      if (!it) return { ok: false, why: "Approve this change first." };
      const after = changedFiles(it.files, it.change, root);
      const why = writeAll(folder, [...after].map(([path, text]) => {
        const file = relative(root || ".", path);
        return { file, path: join(folder, file), before: Buffer.from(it.files[path]).toString("utf8"), after: text };
      }));
      if (why) return { ok: false, why };
      approved.delete(id);
      return { ok: true, note: `Written to ${[...after.keys()].join(", ")}` };
    },
  };
}
