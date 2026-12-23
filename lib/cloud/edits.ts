import { createHash } from "node:crypto";
import { isBlockedSecretPath } from "../repo/repo-file-filter";
import { schema } from "./schema";
import type { CloudEdit, CloudOption, CloudRequest, CloudSession, RenderInput } from "./types";

export class CloudError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

export function parseCloudRequest(body: unknown): CloudRequest {
  const result = schema.safeParse(body);
  if (!result.success) throw new CloudError("Invalid cloud request. Check the action and its fields.");
  return result.data;
}

export function editable(path: string, root: string) {
  return (
    !isBlockedSecretPath(path) &&
    (!root || path.startsWith(root + "/")) &&
    /\.(?:[jt]sx?|css|scss|less|glsl|frag|vert|wgsl|html)$/i.test(path) &&
    !/\.config\.[^.]+$/i.test(path) &&
    path
      .split("/")
      .every((p) => /^[a-zA-Z0-9_@()\[\] .-]+$/.test(p) && !p.startsWith(".") && p !== "node_modules")
  );
}

export function exactEdits(option: CloudOption): CloudEdit[] {
  const values = new Map<string, number>();
  for (const c of option.controls) {
    const ticks = (c.value - c.min) / c.step;
    if (
      values.has(c.id) ||
      c.value < c.min ||
      c.value > c.max ||
      c.max <= c.min ||
      Math.abs(ticks - Math.round(ticks)) > 1e-6 ||
      (c.unit === "scale" && (c.min < 0.1 || c.max > 3))
    )
      throw new CloudError("Invalid tuning range or value.");
    values.set(c.id, c.value);
  }
  const unused = new Set(values.keys());
  const edits = option.edits.map((edit) => ({
    ...edit,
    replace: edit.replace.replace(/\{\{([A-Za-z0-9_-]+)\}\}/g, (_, key: string) => {
      if (!values.has(key)) throw new CloudError("Unknown control binding.");
      unused.delete(key);
      return String(values.get(key));
    }),
  }));
  if (unused.size) throw new CloudError("Every control must change the source.");
  return edits;
}

/** All spans resolve against the same immutable bytes. Never search an earlier replacement. */
export function applyEdits(
  input: RenderInput["files"],
  scope: Pick<CloudSession, "rootPath" | "paths">,
  edits: CloudEdit[],
) {
  const files = { ...input };
  for (const path of new Set(edits.map((e) => e.path))) {
    if (!editable(path, scope.rootPath) || !scope.paths.includes(path) || !Object.hasOwn(input, path)) {
      throw new CloudError("The change is outside the confirmed files.", 403);
    }
    const source = Buffer.from(input[path]).toString("utf8");
    if (source.includes("\0") || !Buffer.from(source).equals(input[path]))
      throw new CloudError("Expected UTF-8 source.");
    const spans = edits
      .filter((e) => e.path === path)
      .map((e) => {
        const start = source.indexOf(e.find);
        if (start < 0 || start !== source.lastIndexOf(e.find))
          throw new CloudError("Match each edit to a unique source location.", 409);
        return { ...e, start };
      })
      .sort((a, b) => a.start - b.start);
    let at = 0,
      out = "";
    for (const span of spans) {
      if (span.start < at) throw new CloudError("Overlapping edits.");
      out += source.slice(at, span.start) + span.replace;
      at = span.start + span.find.length;
    }
    files[path] = Buffer.from(out + source.slice(at));
  }
  return files;
}
