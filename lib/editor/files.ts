// Designs kept in a folder on this computer, one file each, for a Studio that runs next to the code.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { component } from "./component";
import { rememberKept, type EditorDoc } from "./document";
import { DesignError, type DesignRecord, type DesignStore } from "./session";

type LocalRecord = DesignRecord & { editedAt?: number };

export function fileStore(app: string, home = join(homedir(), ".studio-os", "designs")): DesignStore & { key: string } {
  const folder = join(home, createHash("sha256").update(app).digest("hex").slice(0, 16));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const at = (id: string) => join(folder, `${id}.json`);
  const read = (id: string) => (existsSync(at(id)) ? (JSON.parse(readFileSync(at(id), "utf8")) as LocalRecord) : undefined);
  // Older saves have only their file time. Picking a layer must not count as an edit.
  const editedAt = (record: LocalRecord) => record.editedAt ?? statSync(at(record.designId)).mtimeMs;
  const save = (path: string, text: string) => {
    // A crash halfway leaves the last whole file.
    writeFileSync(`${path}.new`, text, { mode: 0o600 });
    renameSync(`${path}.new`, path);
  };
  const secret = join(folder, "key");
  if (!existsSync(secret)) save(secret, randomBytes(24).toString("base64url"));
  return {
    key: readFileSync(secret, "utf8"),
    async latest(about) {
      const matches = [];
      for (const file of readdirSync(folder)) {
        if (!file.endsWith(".json")) continue;
        const record = read(file.slice(0, -5));
        if (!record) continue;
        const doc = record.doc as unknown as EditorDoc;
        const entry = doc.source?.entry;
        if (about && (entry?.file !== about.file || entry.name !== about.name)) continue;
        matches.push({
          component: entry, title: entry ? component.title(doc) : record.kind,
          lastEdited: new Date(editedAt(record)), designId: record.designId,
        });
      }
      // Recency helps the person choose. It cannot tell us which design they opened.
      if (matches.length > 1) {
        matches.sort((a, b) => b.lastEdited.getTime() - a.lastEdited.getTime());
        const choices = matches.map((match) => JSON.stringify(match)).join("\n");
        throw new DesignError("Several local designs match. Ask which one to use, then pass its designId.\n" + choices, 409);
      }
      return matches[0]?.designId;
    },
    head: async (id) => read(id),
    read: async (id) => read(id),
    async write(record, expected) {
      const current = read(record.designId);
      if ((current?.revision ?? 0) !== expected) return false;
      // Keep runs against the same revision. An edit already in flight
      // must not erase the file hashes it just recorded.
      save(at(record.designId), JSON.stringify({ ...record, keptFiles: current?.keptFiles, editedAt: Date.now() }));
      return true;
    },
    async rememberKeep(id, revision, changes) {
      const record = read(id);
      if (!record || record.revision !== revision) return false;
      const keptFiles = rememberKept(component.parse(record.doc), record.keptFiles, changes);
      save(at(id), JSON.stringify({ ...record, keptFiles, editedAt: editedAt(record) }));
      return true;
    },
    async select(id, selection) {
      const record = read(id);
      if (record) save(at(id), JSON.stringify({ ...record, selection, editedAt: editedAt(record) }));
    },
  };
}
