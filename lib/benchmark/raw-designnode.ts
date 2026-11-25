// lib/benchmark/raw-designnode.ts
// Benchmark v2's third arm (harness fix 5): the raw model writing DesignNode.
// Same model and the same DesignNode schema prompt (the cacheable prefix the
// harness uses) with only the brief: no intent brief, taste compile, knobs,
// archetype grammar or verify step. Comparing it with raw HTML prices the
// format; comparing the harness with it prices the harness.

import { defaultDesignTokens } from "@/lib/agent/default-design-tokens";
import { BREAKPOINT_WIDTHS } from "@/lib/canvas/compose";
import { buildDesignTreePromptParts } from "@/lib/canvas/design-tree-prompt";
import { parseDesignNodeResponse } from "@/lib/canvas/generate-design-core";
import { createSectionStreamParser } from "@/lib/engine/stream-parse";

export type RawMode = "html" | "designnode";

/** The raw route's `mode`: absent means "html"; anything but "html" or "designnode" is null (a 400). */
export function parseRawMode(value: unknown): RawMode | null {
  if (value === undefined) return "html";
  return value === "html" || value === "designnode" ? value : null;
}

/** The schema prefix plus a suffix that holds nothing but the brief and the viewport. */
export function rawDesignNodePrompt(args: { prompt: string; breakpoint: "desktop" | "mobile"; hasReferences: boolean }): { prefix: string; suffix: string } {
  const width = BREAKPOINT_WIDTHS[args.breakpoint];
  const { prefix } = buildDesignTreePromptParts(defaultDesignTokens(), args.prompt, "Site", { breakpoint: args.breakpoint });
  const suffix = `## Creative Brief
"${args.prompt}"

Design this for a ${width}px wide viewport.${args.hasReferences ? " Follow the reference images." : ""}

Return ONLY the root DesignNode JSON object for this brief.`;
  return { prefix, suffix };
}

/** Sections of the harness prompt that must never appear in the raw arm. */
export const HARNESS_ONLY_SECTIONS = [
  "## Compiled Design Directives",
  "HARD CONSTRAINTS",
  "## Design Knob Vector",
  "## SECTION GRAMMAR",
  "## Intent Profile",
  "## Design Tokens",
  "## BANNED STRUCTURAL PATTERNS",
  "COMPOSITION EXAMPLE",
] as const;

/**
 * Parses the raw arm's answer the way the harness's base call does. A truncated answer keeps its
 * complete top-level sections (the section parser the harness streams through), else the generic
 * repair; the generic repair alone fails on pretty-printed trees cut mid-property.
 */
export function parseRawDesignNodeAnswer(answer: string, finishReason: string | null): unknown {
  if (finishReason === "length") {
    const sections = createSectionStreamParser();
    sections.push(answer);
    const recovered = sections.recover();
    if (recovered) return JSON.parse(recovered);
  }
  return parseDesignNodeResponse(answer, finishReason);
}
