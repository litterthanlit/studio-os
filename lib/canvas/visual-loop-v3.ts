// Visual loop v3 (master plan 2.6): deterministic auto-fixes, then region repair judged by an
// independent model. Only flagged sections are regenerated; a repair is kept only when the
// judge prefers it in both image orders.
import type { DesignNode } from "./design-node";
import { tryRenderDesignTree, type RenderResult } from "@/lib/render/render";
import { applyFixes, runChecks } from "@/lib/verify/scan";
import { compare, critique as critiqueDesign, JudgeOutputError, type JudgeVerdict } from "@/lib/verify/judge";
import type { ScanIssue } from "@/lib/verify/types";

export type LoopV3Round = {
  round: number;
  autoFixes: number;
  flaggedSections: string[];
  repairedSections: string[];
  judge: Pick<JudgeVerdict, "winner" | "confidence" | "swapConsistent"> | null;
  accepted: boolean;
};

export type LoopV3Stop = "pass" | "regression" | "cap" | "deadline" | "no-render" | "no-repair";

export type LoopV3Result = {
  tree: DesignNode;
  rounds: LoopV3Round[];
  stopped: LoopV3Stop;
};

export type LoopV3Args = {
  tree: DesignNode;
  prompt: string;
  references: Array<{ url: string; label?: string }>;
  generatorModel: string;
  viewportWidth: number;
  /** Regenerate one top-level section from a critique; null when it fails. */
  regenerateSection: (section: DesignNode, critique: string, siblings: { above: DesignNode | null; below: DesignNode | null }) => Promise<DesignNode | null>;
  deadlineAtMs?: number;
  maxRounds?: number;
  /** Sections repaired per round (each is a model call). */
  maxSectionsPerRound?: number;
  /** Seams for proofs. */
  render?: (tree: DesignNode) => Promise<Pick<RenderResult, "png" | "nodes" | "viewport" | "document"> | null>;
  judge?: typeof compare;
  critique?: typeof critiqueDesign;
};

/** Render + section regeneration + two judge samples, measured on Vercel. */
const ROUND_MIN_REMAINING_MS = 100_000;
/** Extra time round 1's visual critique needs on top of a round (one judge call). */
const CRITIQUE_MIN_REMAINING_MS = 30_000;

/** The top-level section (child of the root) that contains a node, by id. */
function sectionOf(tree: DesignNode, nodeId: string): DesignNode | null {
  for (const section of tree.children ?? []) {
    const stack: DesignNode[] = [section];
    while (stack.length) {
      const node = stack.pop()!;
      if (node.id === nodeId) return section;
      stack.push(...(node.children ?? []));
    }
  }
  return null;
}

/** Sections a judge region (fractions of the full page) overlaps by at least a third of the region. */
function sectionsUnderRegion(tree: DesignNode, render: Pick<RenderResult, "nodes" | "document">, bbox: [number, number, number, number]): string[] {
  const top = bbox[1] * render.document.height;
  const bottom = (bbox[1] + bbox[3]) * render.document.height;
  return (tree.children ?? []).flatMap((section) => {
    const box = render.nodes[section.id]?.box;
    if (!box) return [];
    const overlap = Math.min(bottom, box.y + box.height) - Math.max(top, box.y);
    return overlap > (bottom - top) / 3 ? [section.id] : [];
  });
}

function critiqueFor(sectionId: string, issues: ScanIssue[], judgeNotes: string[]): string {
  const lines = [
    ...issues.filter((issue) => issue.severity === "error").map((issue) => `- ${issue.message}`),
    ...judgeNotes.map((note) => `- ${note}`),
  ];
  return `Fix these problems in this section and keep everything that works:\n${lines.join("\n") || `- Section ${sectionId} needs more polish.`}`;
}

function replaceSection(tree: DesignNode, sectionId: string, replacement: DesignNode): DesignNode {
  return { ...tree, children: (tree.children ?? []).map((section) => (section.id === sectionId ? { ...replacement, id: sectionId } : section)) };
}

export async function runVisualLoopV3(args: LoopV3Args): Promise<LoopV3Result> {
  const render = args.render ?? ((tree: DesignNode) => tryRenderDesignTree(tree, { width: args.viewportWidth, height: 900 }));
  const judge = args.judge ?? compare;
  // In production (no mocked judge), round 1 runs an independent visual critique when deterministic checks are clean.
  const critique = args.critique ?? (args.judge ? undefined : critiqueDesign);
  const maxRounds = args.maxRounds ?? 2;
  const perRound = args.maxSectionsPerRound ?? 2;
  const remaining = () => (args.deadlineAtMs ?? Number.POSITIVE_INFINITY) - Date.now();
  const rounds: LoopV3Round[] = [];

  let current = args.tree;
  let currentRender = await render(current);
  if (!currentRender) return { tree: current, rounds, stopped: "no-render" };
  /** Judge notes about the current tree, per section id, from the last comparison. */
  let judgeNotes = new Map<string, string[]>();

  for (let round = 1; round <= maxRounds; round++) {
    if (remaining() < ROUND_MIN_REMAINING_MS) return { tree: current, rounds, stopped: "deadline" };

    // 1. Deterministic fixes.
    const report = runChecks({ tree: current, breakpoint: args.viewportWidth <= 480 ? "mobile" : "desktop", render: currentRender });
    const fixable = report.issues.filter((issue) => issue.fix);
    if (fixable.length > 0) {
      current = applyFixes(current, fixable);
      currentRender = (await render(current)) ?? currentRender;
    }
    const remainingIssues = fixable.length > 0
      ? runChecks({ tree: current, breakpoint: args.viewportWidth <= 480 ? "mobile" : "desktop", render: currentRender }).issues
      : report.issues;

    // 2. Flag sections: check errors that no fix covers, plus the judge's regions.
    const flagged = new Map<string, { issues: ScanIssue[]; notes: string[] }>();
    for (const issue of remainingIssues.filter((entry) => entry.severity === "error")) {
      const section = sectionOf(current, issue.nodeId);
      if (!section) continue;
      const entry = flagged.get(section.id) ?? { issues: [], notes: [] };
      entry.issues.push(issue);
      flagged.set(section.id, entry);
    }
    for (const [sectionId, notes] of judgeNotes) {
      const entry = flagged.get(sectionId) ?? { issues: [], notes: [] };
      entry.notes.push(...notes);
      flagged.set(sectionId, entry);
    }
    // Round 1 with zero deterministic errors still gets an independent visual critique so layout/taste flaws are caught.
    // The critique is an extra model call, so it only runs when there is time for it and a full round after it.
    if (round === 1 && flagged.size === 0 && critique && remaining() >= ROUND_MIN_REMAINING_MS + CRITIQUE_MIN_REMAINING_MS) {
      // The critique may use only the time above a round's budget; a slower call counts as a failure.
      // With no deadline there is nothing to bound it by (and setTimeout cannot take Infinity).
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const pending = critique(
          { id: "current", image: currentRender.png },
          { prompt: args.prompt, references: args.references, generatorModel: args.generatorModel },
        );
        const budgetMs = remaining() - ROUND_MIN_REMAINING_MS;
        const initial = Number.isFinite(budgetMs)
          ? await Promise.race([
            pending,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error("critique timed out")), Math.max(0, Math.min(budgetMs, 2 ** 31 - 1)));
            }),
          ])
          : await pending;
        for (const region of initial.regionIssues) {
          for (const sectionId of sectionsUnderRegion(current, currentRender, region.bbox)) {
            const entry = flagged.get(sectionId) ?? { issues: [], notes: [] };
            entry.notes.push(region.issue);
            flagged.set(sectionId, entry);
          }
        }
      } catch {
        // Critique failure or timeout should not fail generation; proceed with deterministic result.
      } finally {
        clearTimeout(timer);
      }
    }
    const flaggedIds = [...flagged.keys()].slice(0, perRound);
    const roundLog: LoopV3Round = { round, autoFixes: fixable.length, flaggedSections: flaggedIds, repairedSections: [], judge: null, accepted: false };
    rounds.push(roundLog);
    if (flaggedIds.length === 0) return { tree: current, rounds, stopped: "pass" };
    // Fixes and the critique take time too; do not start repairs that cannot finish before the deadline.
    if (remaining() < ROUND_MIN_REMAINING_MS) return { tree: current, rounds, stopped: "deadline" };

    // 3. Regenerate only the flagged sections.
    let candidate = current;
    const sections = current.children ?? [];
    for (const sectionId of flaggedIds) {
      const index = sections.findIndex((section) => section.id === sectionId);
      const section = sections[index];
      if (!section) continue;
      const entry = flagged.get(sectionId)!;
      const repaired = await args.regenerateSection(section, critiqueFor(sectionId, entry.issues, entry.notes), {
        above: sections[index - 1] ?? null,
        below: sections[index + 1] ?? null,
      });
      if (!repaired) continue;
      candidate = replaceSection(candidate, sectionId, repaired);
      roundLog.repairedSections.push(sectionId);
    }
    if (candidate === current) return { tree: current, rounds, stopped: "no-repair" };

    // 4. Keep the repair only if the independent judge prefers it in both orders.
    const candidateRender = await render(candidate);
    if (!candidateRender) return { tree: current, rounds, stopped: "no-render" };
    let verdict: JudgeVerdict;
    try {
      verdict = await judge(
        { id: "repaired", image: candidateRender.png },
        { id: "current", image: currentRender.png },
        { prompt: args.prompt, references: args.references, generatorModel: args.generatorModel },
      );
    } catch (error) {
      if (error instanceof JudgeOutputError) {
        return { tree: current, rounds, stopped: "regression" };
      }
      throw error;
    }
    roundLog.judge = { winner: verdict.winner, confidence: verdict.confidence, swapConsistent: verdict.swapConsistent };
    if (verdict.winner !== "repaired") return { tree: current, rounds, stopped: "regression" };

    roundLog.accepted = true;
    current = candidate;
    currentRender = candidateRender;
    judgeNotes = new Map();
    for (const region of verdict.regionIssues.filter((issue) => issue.candidateId === "repaired")) {
      for (const sectionId of sectionsUnderRegion(current, currentRender, region.bbox)) {
        judgeNotes.set(sectionId, [...(judgeNotes.get(sectionId) ?? []), region.issue]);
      }
    }
  }
  return { tree: current, rounds, stopped: "cap" };
}
