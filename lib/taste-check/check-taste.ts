import type { TasteProfile } from "@/types/taste-profile";
import type { DesignNode } from "@/lib/canvas/design-node";
import { validateDesignNodeTaste } from "@/lib/canvas/design-node-taste-validator";
import { buildRenderDocument } from "@/lib/render/render";
import { measurePage } from "./load-page";
import { judgeTaste } from "./rules";
import { tasteTargets } from "./targets";
import { TasteCheckRefusal, type TasteCheckResult } from "./types";

const MAX_HTML_BYTES = 1024 * 1024;
const MAX_ROOT_SELECTOR_LEN = 100;
const DEFAULT_HTML_WIDTHS = [1440, 1024, 768, 390];
const MIN_WIDTH_PX = 320;
const MAX_WIDTH_PX = 2560;
const MAX_PREVIOUS_IDS = 200;
const MAX_PREVIOUS_ID_LEN = 300;

const SCRIPT_TAG_RE = /<script\b([^>]*)>/gi;
const SRC_ATTR_RE = /(?:^|[\s/])src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const META_REFRESH_RE = /<meta[^>]+http-equiv\s*=\s*["']?refresh/i;
const ID_ROOT_RE = /\bid\s*=\s*["']?root\b/;

const HTML_NOT_CHECKED = [
  "structure and avoid-list patterns (canvas designs only)",
  "type scale",
  "imagery",
  "colours with transparency or over images",
  "whether system fonts are installed",
];

const ARTBOARD_NOT_CHECKED = [
  "type scale",
  "colours with transparency or over images",
  "whether system fonts are installed",
];

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function usesTailwindCdnScript(html: string): boolean {
  SCRIPT_TAG_RE.lastIndex = 0;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = SCRIPT_TAG_RE.exec(html)) !== null) {
    const attrs = tagMatch[1] ?? "";
    SRC_ATTR_RE.lastIndex = 0;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = SRC_ATTR_RE.exec(attrs)) !== null) {
      const rawSrc = (attrMatch[1] ?? attrMatch[2] ?? attrMatch[3] ?? "").trim();
      if (!rawSrc) continue;
      if (rawSrc.includes("@tailwindcss/browser")) return true;
      try {
        const normalized = rawSrc.startsWith("//") ? `https:${rawSrc}` : rawSrc;
        const parsed = new URL(normalized, "https://example.invalid");
        if (
          parsed.hostname.toLowerCase() === "cdn.tailwindcss.com" ||
          parsed.pathname.includes("@tailwindcss/browser")
        ) {
          return true;
        }
      } catch {
        // Unparseable src; already checked raw @tailwindcss/browser substring above.
      }
    }
  }
  return false;
}

function validateHtmlWidths(widths: number[] | undefined): number[] {
  if (widths === undefined) return [...DEFAULT_HTML_WIDTHS];
  if (
    !Array.isArray(widths) ||
    widths.length < 1 ||
    widths.length > 4 ||
    !widths.every((w) => typeof w === "number" && Number.isInteger(w) && w >= MIN_WIDTH_PX && w <= MAX_WIDTH_PX)
  ) {
    throw new TasteCheckRefusal("widths must be 1 to 4 integers between 320 and 2560");
  }
  return [...widths];
}

function buildCompared(
  previousIssueIds: string[],
  allIssueIds: string[],
): { resolved: string[]; remaining: string[]; added: string[] } {
  const prevSet = new Set<string>();
  for (const id of previousIssueIds.slice(0, MAX_PREVIOUS_IDS)) {
    if (typeof id === "string" && id.length <= MAX_PREVIOUS_ID_LEN) {
      prevSet.add(id);
    }
  }
  const currentSet = new Set(allIssueIds);

  const resolved: string[] = [];
  const remaining: string[] = [];
  for (const id of prevSet) {
    if (currentSet.has(id)) remaining.push(id);
    else resolved.push(id);
  }
  const added = allIssueIds.filter((id) => !prevSet.has(id));

  resolved.sort(compareIds);
  remaining.sort(compareIds);
  added.sort(compareIds);

  return { resolved, remaining, added };
}

/**
 * Evaluate a static HTML page or a canvas DesignNode artboard against a project's stored TasteProfile.
 * Deterministic: no model call, no writes.
 */
export async function checkTaste(input: {
  taste: TasteProfile;
  layered?: import("@/lib/taste/compile").LayeredTaste | null;
  source:
    | { kind: "html"; html: string; rootSelector?: string; widths?: number[] }
    | { kind: "artboard"; tree: DesignNode; width: number; facts?: import("./types").PageFacts };
  previousIssueIds?: string[];
  /** Seam for proofs. */
  measure?: typeof measurePage;
}): Promise<TasteCheckResult> {
  const measure = input.measure ?? measurePage;
  const effectiveTaste = input.layered?.tasteProfile ?? input.taste;
  const { targets, knobs, directives } = tasteTargets(effectiveTaste, { layered: input.layered });

  let mode: "html" | "artboard";
  let widths: number[];
  let measured: Awaited<ReturnType<typeof measurePage>>;
  let structure: Array<{ severity: "hard" | "soft"; message: string }> = [];
  let responsive: TasteCheckResult["responsive"] = [];
  let notChecked: string[];

  if (input.source.kind === "html") {
    mode = "html";
    const { html, rootSelector: rawSelector } = input.source;

    if (Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) {
      throw new TasteCheckRefusal("html exceeds the 1 MB limit");
    }
    if (rawSelector !== undefined && rawSelector.length > MAX_ROOT_SELECTOR_LEN) {
      throw new TasteCheckRefusal("rootSelector exceeds 100 characters");
    }
    widths = validateHtmlWidths(input.source.widths);

    if (usesTailwindCdnScript(html)) {
      throw new TasteCheckRefusal(
        "this page relies on the Tailwind CDN script, which does not run here; send compiled CSS",
      );
    }
    if (META_REFRESH_RE.test(html)) {
      throw new TasteCheckRefusal("meta refresh is not allowed");
    }

    const rootSelector =
      rawSelector !== undefined ? rawSelector : ID_ROOT_RE.test(html) ? "#root" : "body";

    measured = await measure({ html, rootSelector, mode: "html", widths });
    responsive = measured.overflow;
    notChecked = [...HTML_NOT_CHECKED];
  } else {
    mode = "artboard";
    const { tree, width, facts: precollectedFacts } = input.source;
    widths = [width];

    if (precollectedFacts !== undefined) {
      if (precollectedFacts.truncated) {
        throw new TasteCheckRefusal("the page has more than 5,000 visible elements");
      }
      if (precollectedFacts.document.height > 20_000) {
        throw new TasteCheckRefusal("the page is taller than 20,000 px");
      }
      if (!precollectedFacts.elements.some((el) => el.textLength > 0 || el.isImage)) {
        throw new TasteCheckRefusal(
          "the page rendered empty; scripts do not run here, so send the built HTML with its CSS inline",
        );
      }
      measured = { facts: precollectedFacts, overflow: [] };
    } else {
      measured = await measure({
        html: buildRenderDocument(tree),
        rootSelector: "body > [data-node-id]",
        mode: "artboard",
        widths,
      });
    }
    responsive = [];

    const validation = validateDesignNodeTaste({
      tree,
      tasteProfile: effectiveTaste,
      intentProfile: null,
      knobVector: knobs,
      directives,
      fidelityMode: "balanced",
    });

    structure = validation.violations
      .filter((v) => {
        if (v.dimension === "intent" || v.dimension === "imagery" || v.dimension === "cta") {
          return true;
        }
        return (
          v.dimension === "structure" &&
          v.repair === "regenerate-section" &&
          !v.message.startsWith("Section count")
        );
      })
      .map((v) => ({ severity: v.severity, message: v.message }));

    notChecked = [...ARTBOARD_NOT_CHECKED];
  }

  const judged = judgeTaste(
    measured.facts,
    targets,
    mode,
    input.source.kind === "artboard" ? { tree: input.source.tree } : undefined,
  );

  const activeReadings = judged.readings.filter((r) => r.state !== "skipped");
  const allMatch = activeReadings.every((r) => r.state === "match");
  const anyOff = activeReadings.some((r) => r.state === "off");
  const anyHardStructure = structure.some((s) => s.severity === "hard");

  let verdict: TasteCheckResult["verdict"];
  if (allMatch && structure.length === 0) {
    verdict = "on-taste";
  } else if (!anyOff && !anyHardStructure) {
    verdict = "close";
  } else {
    verdict = "off-taste";
  }

  const result: TasteCheckResult = {
    resultVersion: 1,
    verdict,
    readings: judged.readings,
    issues: judged.issues,
    moreIssues: judged.moreIssues,
    structure,
    responsive,
    notChecked,
    targets,
    widths,
  };

  if (input.previousIssueIds !== undefined) {
    result.compared = buildCompared(input.previousIssueIds, judged.allIssueIds);
  }

  return result;
}
