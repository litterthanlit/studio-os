/**
 * Pure ES2021 POSIX path helpers with zero `node:path` dependency so analyzer
 * types, guards, and inventory integration helpers bundle cleanly for browsers,
 * Edge runtimes, and Convex functions.
 */

export function posixNormalize(input: string): string {
  const replaced = input.replace(/\\/g, "/");
  const isAbs = replaced.startsWith("/");
  const rawParts = replaced.split("/");
  const stack: string[] = [];

  for (const part of rawParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!isAbs) {
        stack.push("..");
      }
    } else {
      stack.push(part);
    }
  }

  const joined = stack.join("/");
  if (isAbs) return `/${joined}`;
  return joined || ".";
}

export function posixJoin(...parts: string[]): string {
  const nonEmpty = parts.filter((p) => p.length > 0);
  if (nonEmpty.length === 0) return ".";
  return posixNormalize(nonEmpty.join("/"));
}

export function posixDirname(input: string): string {
  const norm = posixNormalize(input);
  if (norm === "/" || norm === ".") return norm;
  const idx = norm.lastIndexOf("/");
  if (idx < 0) return ".";
  if (idx === 0) return "/";
  return norm.slice(0, idx);
}
