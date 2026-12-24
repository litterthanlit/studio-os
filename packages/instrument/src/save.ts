import { closeSync, constants, mkdirSync, openSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Writes one of Studio's own files into the app's folder. */
export const save = (path: string, content: string | Buffer) => {
  const own = dirname(path);
  mkdirSync(own, { recursive: true });
  // An app from somewhere else can bring links that lead out of its folder.
  if (realpathSync(own) !== join(realpathSync(dirname(own)), basename(own))) throw new Error(`${own} is a link, so Studio didn’t write there.`);
  let file: number;
  try {
    file = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o644);
  } catch (error) {
    throw (error as NodeJS.ErrnoException).code === "ELOOP" ? new Error(`${path} is a link, so Studio didn’t write there.`) : error;
  }
  try {
    writeFileSync(file, content);
  } finally {
    closeSync(file);
  }
};
