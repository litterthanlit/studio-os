import { isBenchmarkSlug } from "@/lib/benchmark/route-gate";

export type JudgeInput = {
  set: string;
  caseId: string;
  runId: string | undefined;
  category: string;
  prompt: string;
  references: string[];
};

/**
 * The judge route's scalar inputs, capped and typed as the raw route does: slugs for set, caseId,
 * runId and category; prompt as a string of at most 2000 characters; references an array of at
 * most 6 https: URLs (other entries dropped). A wrong type is a 400, never a thrown TypeError.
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
  return { ok: true, input: { set, caseId, runId, category, prompt, references } };
}

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
