import { createHash } from "node:crypto";
import { Sandbox } from "@vercel/sandbox";
import { z } from "zod";
import { newDoc, type Part } from "../../editor/document";
import { componentsIn } from "../../editor/source/exports";
import { readFile as readParts } from "../../editor/source/read";
import { writePage, type PageParts } from "../../editor/lock";
import type { Built, Wanted } from "../../editor/workshop";
import { CloudError, editable } from "../edits";
import { KEY_FILE } from "../../repo/repo-file-filter";
import { validPath } from "./plan";
import { runIsolated, type Create } from "./sandbox";

export type EditorBuildInput = {
  files: Record<string, Uint8Array>;
  rootPath: string;
  repo: string;
  commit: string;
  wanted: Wanted;
  signal?: AbortSignal;
};

const properties = z.array(z.string().max(128)).max(256).optional();
const result = z.object({
  page: z.object({ html: z.string(), body: z.string(), styles: z.array(z.string()), runtime: z.string(), scripts: z.array(z.string()).max(64), main: z.string().min(1) }),
  doc: z.object({
    source: z.object({
      entry: z.object({ file: z.string(), name: z.string() }),
      files: z.record(z.string(), z.string()),
      look: z.object({
        tailwind: z.boolean(), v4: z.boolean(), step: z.number().finite(),
        radii: z.record(z.string().regex(/^[\w-]{1,128}$/), z.number().nonnegative().finite()),
        classes: z.record(z.string(), z.object({ base: properties, screen: properties, state: properties })),
      }),
    }),
    parts: z.record(z.string(), z.object({ file: z.string() })),
  }),
});

function checked(input: EditorBuildInput, entry: { file: string; name: string }, raw: unknown, props?: Wanted["props"]): Built {
  const { repo, commit, rootPath: root, files } = input;
  const { page, doc } = result.parse(raw);
  if (Buffer.byteLength(JSON.stringify(page)) > 5_500_000 || Buffer.byteLength(JSON.stringify(doc)) > 250_000)
    throw new CloudError("Choose a smaller component to open.", 413);
  const mismatch = () => new CloudError("The component doesn't match its pinned source. Reopen it from the project.", 409);
  const source = doc.source;
  if (source.entry.file !== entry.file || source.entry.name !== entry.name || !Object.hasOwn(source.files, entry.file))
    throw mismatch();

  // Reread the JSX at the pin. The VM cannot supply an arbitrary file path,
  // description, line number, or even one pending edit to the stored design.
  const parts: Record<string, Part> = {};
  let size = 0;
  for (const [file, hash] of Object.entries(source.files)) {
    const path = root ? root + "/" + file : file;
    if (!validPath(file) || !editable(path, root) || !/\.(?:[jt]sx|css)$/.test(file) || !Object.hasOwn(files, path))
      throw mismatch();
    const bytes = files[path];
    if ((size += bytes.byteLength) > 4_000_000 || createHash("sha256").update(bytes).digest("hex") !== hash)
      throw mismatch();
    if (file.endsWith(".css")) continue;
    for (const p of readParts(Buffer.from(bytes).toString("utf8"), file).parts) {
      if (doc.parts[p.id]?.file !== file) continue;
      parts[p.id] = { name: p.name, tag: p.tag, file, line: p.line, parent: p.parent,
        ...(p.copy ? { words: true } : {}),
        ...(source.look.tailwind && p.classes.how === "code" ? { made: true } : {}) };
    }
  }
  if (!Object.keys(parts).length || Object.keys(parts).length !== Object.keys(doc.parts).length) throw mismatch();
  const design = newDoc({ repo, commit, root, entry, files: source.files, look: source.look,
    // As the owner asked for it. What the VM says it drew is never stored.
    ...(props ? { drawn: { props } } : {}) }, parts);
  if (Buffer.byteLength(JSON.stringify(design)) > 250_000)
    throw new CloudError("Choose a smaller component to open.", 413);
  return {
    doc: design,
    // The app can replace the build process and every byte of its answer, so its page is written out here.
    html: safePage(page),
  };
}

function safePage(page: PageParts) {
  try {
    return writePage(page);
  } catch (error) {
    throw new CloudError((error as Error).message, 422);
  }
}

/** A fresh offline VM for each owner-authorized build, including the rebuild at Keep.
 * Access checks, the usage reservation and fetching the pinned bytes precede this step. */
export async function buildHostedComponent(
  input: EditorBuildInput,
  create: Create = options => Sandbox.create(options),
): Promise<Built> {
  if (process.env.STUDIO_CLOUD_RUNNER !== "vercel")
    throw new CloudError("Private preview is not configured for this environment.", 503);
  const { wanted, repo, commit, signal } = input;
  const rootPath = input.rootPath === "." ? "" : input.rootPath;
  const prefix = rootPath ? rootPath + "/" : "";
  const { file } = wanted;
  const path = prefix + file;
  if (!repo || !/^[a-f0-9]{40}$/.test(commit) || !validPath(file) || !editable(path, rootPath)
      || !/\.[jt]sx$/.test(file) || !Object.hasOwn(input.files, path) || wanted.example !== undefined)
    throw new CloudError("Choose an exported JSX or TSX component from this app.", 422);

  const names = componentsIn(Buffer.from(input.files[path]).toString("utf8"));
  const name = wanted.name ?? (names.includes("default") ? "default" : names.length === 1 ? names[0] : undefined);
  if (!name || !names.includes(name)) throw new CloudError("Choose which component to open in this file.", 422);
  const props = Object.keys(wanted.props ?? {}).length ? wanted.props : undefined;
  const component = { file, name, ...(props ? { props } : {}) };
  // Keep assets such as fonts but omit hidden directories, credentials, and
  // shared files outside the selected app even if the snapshot includes them.
  const files = Object.fromEntries(Object.entries(input.files).filter(([path]) =>
    path.startsWith(prefix) && !/(^|\/)\./.test(path) && !KEY_FILE.test(path)));
  let built: Built | undefined;
  await runIsolated({ files, rootPath, signal, route: "/", theme: "light", reducedMotion: true },
    create, undefined, undefined, {
      component,
      accept(raw) { built = checked({ ...input, rootPath, files }, { file, name }, raw, props); },
    });
  if (!built) throw new CloudError("The app did not return an editable component.", 422);
  return built;
}
