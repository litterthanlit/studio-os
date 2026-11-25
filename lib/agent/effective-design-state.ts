// lib/agent/effective-design-state.ts
// Unified effective design state loader for agent routes (check-taste, submit-design,
// design-brief, critique-design). Resolves project/request taste + tokens, loads
// accepted user/project/screen preferences and the latest Design Memory brief, and
// compiles LayeredTaste so every agent tool sees identical palette, font, and knob targets.

import type { Id } from "@/convex/_generated/dataModel";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import { createDesignMemoryClient } from "@/lib/design-memory/client";
import type { DesignMemorySnapshot, Preference } from "@/lib/design-memory/types";
import { briefToDirectives, type BriefDirective } from "@/lib/intent/brief";
import {
  compileLayeredTaste,
  layeredTokens,
  type LayeredTaste,
  type LearnedRule,
} from "@/lib/taste/compile";
import type { TasteProfile } from "@/types/taste-profile";
import type { AgentConvexAuth, AgentDesignStateRow } from "./convex-agent-client";
import { resolveAgentDesignState, type ResolvedAgentDesignState } from "./agent-design-state";

export type EffectiveAgentDesignState = {
  design: ResolvedAgentDesignState;
  layeredTaste: LayeredTaste | null;
  effectiveTaste: TasteProfile | null;
  effectiveTokens: DesignSystemTokens;
};

function isBriefDirectiveArray(value: unknown): value is BriefDirective[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        Boolean(entry) &&
        typeof entry === "object" &&
        typeof (entry as BriefDirective).dimension === "string" &&
        typeof (entry as BriefDirective).rule === "string",
    )
  );
}

function extractBriefDirectives(snapshot: DesignMemorySnapshot | null): BriefDirective[] {
  if (!snapshot?.brief) return [];
  const rawBrief = snapshot.brief as unknown as { directives?: unknown };
  if (isBriefDirectiveArray(rawBrief.directives)) {
    return rawBrief.directives;
  }
  try {
    return briefToDirectives(snapshot.brief, {});
  } catch {
    return [];
  }
}

export async function loadEffectiveAgentDesignState(args: {
  auth: AgentConvexAuth;
  projectId: Id<"projects"> | string;
  screenId?: string;
  tasteProfile?: TasteProfile | null;
  designTokens?: DesignSystemTokens | null;
  fidelityMode?: FidelityMode;
  /** Optional seams for unit proofs without a live Convex deployment. */
  loadDesignState?: (auth: AgentConvexAuth, projectId: Id<"projects">) => Promise<AgentDesignStateRow>;
  loadPreferences?: (projectId: string) => Promise<Preference[]>;
  loadSnapshot?: (projectId: string) => Promise<DesignMemorySnapshot | null>;
}): Promise<EffectiveAgentDesignState> {
  const projectIdStr = String(args.projectId);
  const projectId = args.projectId as Id<"projects">;

  const defaultLoadPreferences = async (pid: string): Promise<Preference[]> => {
    try {
      return await createDesignMemoryClient(args.auth).listPreferences(pid, "accepted", {
        includeUserScope: true,
      });
    } catch {
      return [];
    }
  };

  const defaultLoadSnapshot = async (pid: string): Promise<DesignMemorySnapshot | null> => {
    try {
      return await createDesignMemoryClient(args.auth).getSnapshot(pid);
    } catch {
      return null;
    }
  };

  const [design, rawPreferences, snapshot] = await Promise.all([
    resolveAgentDesignState({
      auth: args.auth,
      projectId,
      tasteProfile: args.tasteProfile,
      designTokens: args.designTokens,
      load: args.loadDesignState,
    }),
    (args.loadPreferences ?? defaultLoadPreferences)(projectIdStr).catch(() => [] as Preference[]),
    (args.loadSnapshot ?? defaultLoadSnapshot)(projectIdStr).catch(() => null),
  ]);

  const learned: LearnedRule[] = rawPreferences
    .filter((pref) => pref.status === "accepted")
    .map((pref) => ({
      id: pref.id,
      dimension: pref.dimension,
      rule: pref.rule,
      value: pref.value,
      scope: pref.scope,
      confidence: pref.confidence,
    }));

  const briefDirectives = extractBriefDirectives(snapshot);
  const hasAnyTasteLayer =
    Boolean(design.tasteProfile) || learned.length > 0 || briefDirectives.length > 0;

  const layeredTaste: LayeredTaste | null = hasAnyTasteLayer
    ? compileLayeredTaste({
        derived: design.tasteProfile,
        learned,
        briefDirectives,
        scope: {
          projectId: projectIdStr,
          ...(args.screenId ? { screenId: args.screenId } : {}),
        },
      })
    : null;

  const effectiveTaste = layeredTaste?.tasteProfile ?? design.tasteProfile;
  const effectiveTokens =
    layeredTaste && design.source.designTokens === "default"
      ? layeredTokens(design.designTokens, layeredTaste)
      : design.designTokens;

  return {
    design,
    layeredTaste,
    effectiveTaste,
    effectiveTokens,
  };
}
