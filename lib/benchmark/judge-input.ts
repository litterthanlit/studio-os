import { isBenchmarkSlug } from "@/lib/benchmark/route-gate";
import type { DesignNode } from "@/lib/canvas/design-node";
import { sanitizeTreeStyles, validateAndNormalizeDesignTree } from "@/lib/canvas/design-tree-validator";
import { exceedsMaxTreeDepth, MAX_TREE_DEPTH } from "@/lib/canvas/tree-depth";

/** The two raw arms the harnessed tree is judged against (harness fix 5 adds "raw-designnode"). */
export type JudgePairing = "raw-html" | "raw-designnode";

/** The raw arm, prepared: caller HTML as given, or a caller tree validated and style-sanitized. */
export type JudgeRawArm = { pairing: "raw-html"; html: string } | { pairing: "raw-designnode"; tree: DesignNode };

export type JudgeInput = {
  set: string;
  caseId: string;
  runId: string | undefined;
  category: string;
  prompt: string;
  references: string[];
  raw: JudgeRawArm;
  /** The caller's harnessedTree after the same checks and preparation as rawTree. */
  harnessedTree: DesignNode;
};

/**
 * Largest accepted caller tree (`rawTree`, `harnessedTree`), measured as its JSON in UTF-8 bytes.
 * The largest committed benchmark tree is about 28 KB.
 */
export const CALLER_TREE_MAX_BYTES = 512 * 1024;

/**
 * The judge route's inputs, capped and typed as the raw route does: slugs for set, caseId,
 * runId and category; prompt as a string of at most 2000 characters; references an array of at
 * most 6 https: URLs (other entries dropped). A wrong type is a 400, never a thrown TypeError.
 *
 * The raw arm: `pairing` is "raw-html" (the default) or "raw-designnode". "raw-html" needs a
 * non-empty `rawHtml` and no `rawTree`; "raw-designnode" needs a `rawTree` and no `rawHtml`. The
 * tree must be a plain object of at most MAX_TREE_DEPTH levels and CALLER_TREE_MAX_BYTES and pass `prepareCallerTree`.
 * `harnessedTree` takes the same checks; the route renders and stores only the prepared trees.
 */
export function parseJudgeInput(body: unknown): { ok: true; input: JudgeInput } | { ok: false; error: string } {
  const record = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const { set, caseId, runId, category } = record;
  if (!isBenchmarkSlug(set) || !isBenchmarkSlug(caseId) || (runId !== undefined && !isBenchmarkSlug(runId))) {
    return { ok: false, error: "set, caseId and runId must be 1 to 64 letters, digits, dashes or underscores" };
  }
  if (!isBenchmarkSlug(category)) {
    return { ok: false, error: "category must be 1 to 64 letters, digits, dashes or underscores" };
  }
  if (record.references !== undefined && !Array.isArray(record.references)) {
    return { ok: false, error: "references must be an array of https: URLs" };
  }
  const prompt = String(record.prompt ?? "").trim().slice(0, 2000);
  if (!prompt) return { ok: false, error: "prompt is required" };
  const references = ((record.references as unknown[] | undefined) ?? []).filter(isHttpsUrl).slice(0, 6);
  const raw = parseRawArm(record);
  if (!raw.ok) return raw;
  const harnessed = parseCallerTree(record.harnessedTree, "harnessedTree");
  if (!harnessed.ok) return harnessed;
  return { ok: true, input: { set, caseId, runId, category, prompt, references, raw: raw.arm, harnessedTree: harnessed.tree } };
}

function parseRawArm(record: Record<string, unknown>): { ok: true; arm: JudgeRawArm } | { ok: false; error: string } {
  const pairing = record.pairing === undefined ? "raw-html" : record.pairing;
  if (pairing !== "raw-html" && pairing !== "raw-designnode") {
    return { ok: false, error: 'pairing must be "raw-html" or "raw-designnode"' };
  }
  const hasHtml = record.rawHtml !== undefined;
  const hasTree = record.rawTree !== undefined;
  if (pairing === "raw-html") {
    if (hasTree || typeof record.rawHtml !== "string" || !record.rawHtml) {
      return { ok: false, error: 'pairing "raw-html" takes a non-empty rawHtml string and no rawTree' };
    }
    return { ok: true, arm: { pairing, html: record.rawHtml } };
  }
  if (hasHtml || !hasTree) return { ok: false, error: 'pairing "raw-designnode" takes a rawTree and no rawHtml' };
  const prepared = parseCallerTree(record.rawTree, "rawTree");
  if (!prepared.ok) return prepared;
  return { ok: true, arm: { pairing, tree: prepared.tree } };
}

/** A caller tree field: a plain object, at most MAX_TREE_DEPTH levels and CALLER_TREE_MAX_BYTES, through prepareCallerTree. */
function parseCallerTree(value: unknown, field: "rawTree" | "harnessedTree"): { ok: true; tree: DesignNode } | { ok: false; error: string } {
  if (!isPlainObject(value)) return { ok: false, error: `${field} must be a JSON object` };
  if (exceedsMaxTreeDepth(value)) {
    return { ok: false, error: `${field} exceeds maximum nesting depth (${MAX_TREE_DEPTH} levels)` };
  }
  if (new TextEncoder().encode(JSON.stringify(value)).length > CALLER_TREE_MAX_BYTES) {
    return { ok: false, error: `${field} is larger than ${CALLER_TREE_MAX_BYTES / 1024} KB` };
  }
  const prepared = prepareCallerTree(value);
  if (!prepared.ok) return { ok: false, error: `${field} is not a valid DesignNode tree: ${prepared.reason}`.slice(0, 300) };
  return prepared;
}

/**
 * A caller-supplied DesignNode tree made safe to render and store, the way the agent ops treat an
 * agent's tree: the harness's validation (`validateAndNormalizeDesignTree`, which drops unknown
 * node types) on a copy, then `sanitizeTreeStyles` (no url(), expression() or javascript: in any
 * style). Link hrefs are filtered again at render time by `safeLinkHref`.
 */
export function prepareCallerTree(raw: unknown): { ok: true; tree: DesignNode } | { ok: false; reason: string } {
  if (exceedsMaxTreeDepth(raw)) {
    return { ok: false, reason: `exceeds maximum nesting depth (${MAX_TREE_DEPTH} levels)` };
  }
  const validated = validateAndNormalizeDesignTree(structuredClone(raw));
  if (!validated.ok) return validated;
  return { ok: true, tree: sanitizeTreeStyles(validated.tree) };
}

/** The labeling-queue id carries the pairing, so a case's two pairings read apart in the queue. */
export function pairIdForPairing(pairId: string, pairing: JudgePairing): string {
  return pairing === "raw-designnode" ? `${pairId}:designnode` : pairId;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
