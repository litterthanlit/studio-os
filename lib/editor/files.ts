// Designs kept in a folder on this computer, one file each, for a Studio that runs next to the code.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { EditorDoc } from "./document";
import { DesignError, type DesignRecord, type DesignStore } from "./session";

export function fileStore(app: string, home = join(homedir(), ".studio-os", "designs")): DesignStore & { key: string } {
  const folder = join(home, createHash("sha256").update(app).digest("hex").slice(0, 16));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const at = (id: string) => join(folder, `${id}.json`);
  const read = (id: string) => (existsSync(at(id)) ? (JSON.parse(readFileSync(at(id), "utf8")) as DesignRecord) : undefined);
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
      // Reopening an unchanged design does not touch its file. Modification
      // times cannot tell a chat which of several designs the person chose.
      let found: string | undefined;
      for (const file of readdirSync(folder)) {
        if (!file.endsWith(".json")) continue;
        const id = file.slice(0, -5);
        if (about) {
          const entry = (read(id)?.doc as unknown as EditorDoc | undefined)?.source?.entry;
          if (entry?.file !== about.file || entry.name !== about.name) continue;
        }
        if (found) throw new DesignError("Several local designs match. Use the designId from the selected editor or ask which design to use.", 409);
        found = id;
      }
      return found;
    },
    head: async (id) => read(id),
    read: async (id) => read(id),
    async write(record, expected) {
      if ((read(record.designId)?.revision ?? 0) !== expected) return false;
      save(at(record.designId), JSON.stringify(record));
      return true;
    },
    async select(id, selection) {
      const record = read(id);
      if (record) save(at(id), JSON.stringify({ ...record, selection }));
    },
  };
}
