import { posix } from "node:path";
import { parse } from "acorn";
import { isBlockedSecretPath } from "../../repo/repo-file-filter";
import { CloudError } from "../edits";
import type { RenderInput } from "../types";

// Only flat JS and CSS under the repository's shared/ directory are candidates.
// Never resolve specifiers against the host filesystem or evaluate a module.
export function sharedCandidate(path: string) {
  return /^shared\/[\w-]+\.(?:js|css)$/.test(path) && !isBlockedSecretPath(path);
}

function staticImports(bytes: Uint8Array) {
  const source = Buffer.from(bytes).toString("utf8");
  const imports: string[] = [];
  try {
    for (const node of parse(source, { ecmaVersion: "latest", sourceType: "module" }).body) {
      if (
        (node.type === "ImportDeclaration" ||
          node.type === "ExportNamedDeclaration" ||
          node.type === "ExportAllDeclaration") &&
        node.source
      ) {
        const path = source.slice(node.source.start + 1, node.source.end - 1);
        if (/^(?:\.\/|(?:\.\.\/)+)(?:[\w-]+\/)*[\w-]+\.(?:js|css)$/.test(path)) imports.push(path);
      }
    }
  } catch {
    // Unsupported syntax grants no access to additional files.
    return [];
  }
  return imports;
}

/** Follow static relative imports from the conventional Vite entry. An unused
 * source file, a dynamic import, or a reference in a comment cannot add files. */
export function sharedImports(files: RenderInput["files"], root: string) {
  const src = root + "/src/";
  const entry = src + "main.js";
  if (!root || root === "shared" || !Object.hasOwn(files, entry) || !Object.keys(files).some(sharedCandidate))
    return [];
  const queue = new Set([entry]);
  const shared = new Set<string>();
  let bytes = 0;
  for (const path of queue) {
    const data = files[path];
    bytes += data.byteLength;
    if (queue.size > 256 || bytes > 2_000_000 || data.byteLength > 512_000)
      throw new CloudError("Too many modules to inspect for shared imports.", 413);
    if (path.endsWith(".css")) continue;
    for (const specifier of staticImports(data)) {
      const target = posix.join(posix.dirname(path), specifier);
      if (!Object.hasOwn(files, target) || isBlockedSecretPath(target)) continue;
      if (sharedCandidate(target)) shared.add(target);
      else if (!path.startsWith(src) || !target.startsWith(src) || !target.endsWith(".js")) continue;
      queue.add(target);
    }
  }
  return [...shared].sort();
}
