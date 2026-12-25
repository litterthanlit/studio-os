import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Problem } from "../../connect/src/problem";

const FIRST_LINE = "#!/usr/bin/env node\n";
const FAILED = "Studio couldn’t add its command to your computer. Check the .studio-os folder in your home folder.";

const within = (folder: string, file: string) => file === folder || file.startsWith(folder + path.sep);

/** What is at `file` now, following it, or nothing. A link that leads out of Studio's folder is refused. */
function present(own: string, file: string): boolean {
  try {
    lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (!within(own, realpathSync(file))) throw new Problem(FAILED);
  return true;
}

export function installCommand(home: string, source: string): string {
  const folder = path.join(home, ".studio-os");
  const bin = path.join(folder, "bin");
  const target = path.join(bin, "studio-os");
  try {
    const text = FIRST_LINE + readFileSync(source, "utf8").replace(/^(#!.*(\r?\n|$))+/, "");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const own = realpathSync(folder);
    if (!present(own, bin)) mkdirSync(bin, { mode: 0o700 });
    for (const each of [folder, bin]) chmodSync(each, 0o700);
    if (!present(own, target) || readFileSync(target, "utf8") !== text) {
      const beside = `${target}.${process.pid}`;
      rmSync(beside, { force: true });
      writeFileSync(beside, text, { flag: "wx", mode: 0o700 });
      renameSync(beside, target);
    }
    chmodSync(target, 0o700);
    return target;
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(FAILED);
  }
}
