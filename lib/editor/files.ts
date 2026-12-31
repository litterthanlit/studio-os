// Designs kept in a folder on this computer, one file each, for a Studio that runs next to the code.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { EditorDoc } from "./document";
import type { DesignRecord, DesignStore } from "./session";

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
      const ids = readdirSync(folder).filter((f) => f.endsWith(".json")).map((f) => ({ id: f.slice(0, -5), when: statSync(join(folder, f)).mtimeMs })).sort((a, b) => b.when - a.when);
      if (!about) return ids[0]?.id;
      return ids.find(({ id }) => {
        const entry = (read(id)?.doc as unknown as EditorDoc | undefined)?.source?.entry;
        return entry?.file === about.file && entry.name === about.name;
      })?.id;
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
