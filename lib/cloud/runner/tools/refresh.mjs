// Runs as studioapp with no credentials. This is the only process that writes
// a warm project's files. The privileged SDK never writes into an app-owned
// directory after the project starts. Each replacement renames a fresh inode.
import { readFile, realpath, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, resolve, sep } from "node:path";

const root = await realpath(process.cwd());
const incoming = resolve(root, "../incoming");
for (const name of process.argv.slice(2)) {
  const dest = resolve(root, name);
  const source = resolve(incoming, name);
  if (!dest.startsWith(root + sep) || !source.startsWith(incoming + sep) ||
      await realpath(dest) !== dest || await realpath(source) !== source)
    throw new Error("Unexpected preview path");
  const temp = resolve(dirname(dest), ".studio-" + randomUUID());
  await writeFile(temp, await readFile(source), { flag: "wx" });
  await rename(temp, dest);
}
