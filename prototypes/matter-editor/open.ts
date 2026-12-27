// Opens a component from an app on this computer in the editor.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { openComponent } from "../../lib/editor/source/open";
import { serveEditor } from "../../lib/editor/source/serve";
import { pathIn } from "../../lib/editor/source/write";
import { editorPage } from "./page.mjs";

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args.splice(at, 2)[1];
};
const port = Number(option("port") ?? 0);
const props = JSON.parse(option("props") ?? "{}") as Record<string, unknown>;
const exampleFile = option("example");
const save = option("save");
const [folderArg, fileArg, name] = args;

async function main() {
  if (!folderArg || !fileArg) {
    console.log(`Edit a component from your own code by hand.

  npm run editor:open -- <app folder> <component file> [export]

  --props '{"title":"Hello"}'   Plain values to draw it with
  --example <file>              Code that shows it in use, when plain values aren't enough
  --port 4100                   Where to open it
  --save <file.html>            One page to try it from anywhere. Its Keep gives the change as a patch`);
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
  const title = name ?? file.split("/").pop()!.replace(/\.\w+$/, "");
  const opening = { folder, file, name, props, example: exampleFile && readFileSync(exampleFile, "utf8"), root: top ? relative(top, folder).split(sep).join("/") : "", commit: git("rev-parse", "HEAD") };
  if (save) {
    const { doc, html } = await openComponent(opening);
    const files = Object.fromEntries(Object.keys(doc.source.files).map((f) => [pathIn(opening.root, f), readFileSync(join(folder, f), "utf8")]));
    writeFileSync(save, await editorPage({ entry: "saved.jsx", title, opened: { doc, html, files } }));
    return console.log(`Saved ${save}. It holds the source of ${Object.keys(files).length} files.`);
  }
  const page = await editorPage({ entry: "code.jsx", title, connect: "'self'" });
  const { url, close } = await serveEditor(opening, () => page, { port });
  console.log(`Open ${url}`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void close().then(() => process.exit(0)));
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
