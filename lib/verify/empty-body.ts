// lib/verify/empty-body.ts
// A screen whose body is empty: the shell (header, navigation, tab bar) has
// content and the area it frames has almost none. Benchmark v2 case CC-1
// shipped exactly this: a checkout header over a blank page.

import type { DesignNode } from "@/lib/canvas/design-node";
import type { Breakpoint } from "./types";

/** Shell parts that frame a screen (a checkout's progress steps included); their content is not body content. */
const CHROME_NAME = /\b(header|nav|navbar|navigation|top ?bar|app ?bar|tab ?bar|bottom ?bar|footer|sidebar|side ?nav|toolbar|status ?bar|breadcrumbs?|progress ?(bar|steps|tracker|indicator)|stepper|step ?indicator|checkout ?steps)\b/i;

/** A screen's body ("screen" rule) needs at least this many content nodes (text with words, images, buttons). */
export const MIN_BODY_CONTENT = 3;

function visible(node: DesignNode, breakpoint: Breakpoint): boolean {
  return !node.hidden?.[breakpoint];
}

function isChrome(node: DesignNode): boolean {
  return CHROME_NAME.test(node.name.replace(/[-_]/g, " "));
}

/** Shell parts sit near the top of the tree; deeper nodes named "nav…" are content. */
const CHROME_MAX_DEPTH = 3;

/**
 * Text with words, images and buttons under `node`, skipping hidden subtrees and, when asked,
 * shell parts (never the root itself).
 */
export function contentCount(node: DesignNode, breakpoint: Breakpoint, skipChrome: boolean, depth = 0): number {
  if (!visible(node, breakpoint)) return 0;
  if (skipChrome && depth > 0 && depth <= CHROME_MAX_DEPTH && isChrome(node)) return 0;
  let own = 0;
  if (node.type === "image") own = 1;
  else if (node.type === "button") own = 1;
  else if (node.type === "input") own = 1;
  else if (node.type === "svg") own = 1;
  else if (node.type === "icon") own = 1;
  else if (node.type === "text") own = (node.content?.text ?? "").trim().length > 0 ? 1 : 0;
  return own + (node.children ?? []).reduce((sum, child) => sum + contentCount(child, breakpoint, skipChrome, depth + 1), 0);
}

/** True when the tree has a shell part (header, navigation, tab bar…) near its top. */
export function hasShell(tree: DesignNode): boolean {
  const visit = (node: DesignNode, depth: number): boolean =>
    (depth > 0 && isChrome(node)) || (depth < CHROME_MAX_DEPTH && (node.children ?? []).some((child) => visit(child, depth + 1)));
  return visit(tree, 0);
}

/**
 * Which rule decides that a body is empty.
 * - "screen": a screen in a screen set, or an answer cut at the token cap. A shell over fewer than
 *   MIN_BODY_CONTENT content nodes is empty: that is how a screen that came back as chrome only
 *   (or a cut-off answer recovered to its header) looks.
 * - "page": an ordinary single page. A 404 or a coming-soon page is sparse by design, so only a
 *   shell over no content at all is empty.
 */
export type BodyRule = "screen" | "page";

/**
 * Why this tree's body is empty under `rule`, or null when it has one: no content at all, or a
 * shell (nodes named like headers, navigation, tab bars, footers, sidebars, progress steps)
 * framing too little (see BodyRule).
 */
export function emptyBodyReason(tree: DesignNode, rule: BodyRule, breakpoint: Breakpoint = "desktop"): string | null {
  const total = contentCount(tree, breakpoint, false);
  if (total === 0) return "the screen has no content";
  // Without a shell there is no "body" to be empty: a sparse page is a design choice.
  if (!hasShell(tree)) return null;
  const body = contentCount(tree, breakpoint, true);
  const minimum = rule === "screen" ? MIN_BODY_CONTENT : 1;
  if (body >= minimum) return null;
  return `the screen body is empty (${body} content node${body === 1 ? "" : "s"} outside the header and navigation)`;
}
