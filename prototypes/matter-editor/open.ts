// Opens a component from an app on this computer in the editor.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { serveEditor } from "../../lib/editor/source/serve";
import { editorPage } from "./page.mjs";

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args.splice(at, 2)[1];
};
const port = Number(option("port") ?? 0);
const props = JSON.parse(option("props") ?? "{}") as Record<string, unknown>;
const exampleFile = option("example");
const [folderArg, fileArg, name] = args;

async function main() {
  if (!folderArg || !fileArg) {
    console.log(`Edit a component from your own code by hand.

  npm run editor:open -- <app folder> <component file> [export]

  --props '{"title":"Hello"}'   Plain values to draw it with
  --example <file>              Code that shows it in use, when plain values aren't enough
  --port 4100                   Where to open it`);
    return;
  }
  const folder = resolve(folderArg);
  const file = relative(folder, resolve(folder, fileArg)).split(sep).join("/");
  const git = (...command: string[]) => {
    try {
      return execFileSync("git", command, { cwd: folder, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    } catch {
      return null;
    }
  };
  const top = git("rev-parse", "--show-toplevel");
  const html = await editorPage({ entry: "code.jsx", title: name ?? file.split("/").pop()!.replace(/\.\w+$/, ""), connect: "'self'" });
  const { url, close } = await serveEditor(
    { folder, file, name, props, example: exampleFile && readFileSync(exampleFile, "utf8"), root: top ? relative(top, folder).split(sep).join("/") : "", commit: git("rev-parse", "HEAD") },
    () => html,
    { port },
  );
  console.log(`Open ${url}`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void close().then(() => process.exit(0)));
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
