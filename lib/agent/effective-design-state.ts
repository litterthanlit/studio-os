// lib/agent/effective-design-state.ts
// Unified effective design state loader for agent routes (check-taste, submit-design,
// design-brief, critique-design). Resolves project/request taste + tokens, loads
// accepted user/project/screen preferences and the latest Design Memory brief, and
// compiles LayeredTaste so every agent tool sees identical palette, font, and knob targets.

import { createHash } from "node:crypto";
import type { Id } from "@/convex/_generated/dataModel";
import { BREAKPOINT_WIDTHS } from "@/lib/canvas/compose";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import type { CanvasItem, ReferenceItem } from "@/lib/canvas/unified-canvas-state";
import { createDesignMemoryClient } from "@/lib/design-memory/client";
import {
  DEFAULT_TOKEN_SET,
  tasteProfileFromLayers,
  type DesignMemorySnapshot,
  type Preference,
  type ReferenceAnalysisRecord,
} from "@/lib/design-memory/types";
import { ANALYZER_VERSION } from "@/lib/engine/types";
import { briefToDirectives, type BriefDirective } from "@/lib/intent/brief";
import type { ReferencePerception } from "@/lib/intent/perceive";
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

export type EffectiveReferenceHint = {
  id: string;
  url?: string;
  imageUrl?: string;
  contentHash?: string;
};

/** Extract reference lookup hints from canvas items so every agent tool resolves identical brief directives. */
export function extractEffectiveReferenceHints(
  items: readonly CanvasItem[] | null | undefined,
): EffectiveReferenceHint[] {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item): item is ReferenceItem => item.kind === "reference")
    .map((item) => ({
      id: item.id,
      imageUrl: item.imageUrl,
      contentHash: item.contentHash,
    }));
}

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

function hashForReferenceHint(hint: EffectiveReferenceHint): string | null {
  if (hint.contentHash && /^[a-f0-9]{64}$/.test(hint.contentHash)) {
    return hint.contentHash;
  }
  const url = (hint.url ?? hint.imageUrl ?? "").trim();
  return url ? createHash("sha256").update(url).digest("hex") : null;
}

function toReferencePerception(
  record: Pick<ReferenceAnalysisRecord, "assetHash" | "measured" | "perceived" | "confidence">,
  fallbackAssetId?: string,
): ReferencePerception | null {
  const raw = record.perceived as Partial<ReferencePerception> | null | undefined;
  const rawMeasured = (raw && typeof raw === "object" ? raw.measured : undefined) ?? (record.measured as ReferencePerception["measured"] | undefined);
  if ((!raw || typeof raw !== "object") && (!rawMeasured || typeof rawMeasured !== "object")) {
    return null;
  }
  const assetId =
    (raw && typeof raw.assetId === "string" && raw.assetId) ||
    fallbackAssetId ||
    record.assetHash;
  return {
    assetId,
    composition: raw?.composition ?? null,
    qualities: Array.isArray(raw?.qualities) ? raw!.qualities : [],
    ...(raw?.appUi ? { appUi: raw.appUi } : {}),
    measured: rawMeasured && typeof rawMeasured === "object" ? rawMeasured : {},
    mode: raw?.mode === "light" || raw?.mode === "dark" ? raw.mode : "unknown",
    confidence: typeof raw?.confidence === "number" ? raw.confidence : record.confidence,
  };
}

async function extractBriefDirectives(
  snapshot: DesignMemorySnapshot | null,
  options: {
    references?: EffectiveReferenceHint[];
    loadReferenceAnalysis?: (key: { assetHash: string; analyzerVersion: string }) => Promise<{
      measured: unknown;
      perceived: unknown;
      confidence: number;
    } | null>;
  } = {},
): Promise<BriefDirective[]> {
  if (!snapshot?.brief) return [];
  const rawBrief = snapshot.brief as unknown as {
    directives?: unknown;
    perceptions?: Record<string, ReferencePerception | undefined>;
  };
  if (isBriefDirectiveArray(rawBrief.directives)) {
    return rawBrief.directives;
  }

  const perceptions: Record<string, ReferencePerception | undefined> = {};
  const snapshotWithPerceptions = snapshot as unknown as {
    perceptions?: Record<string, ReferencePerception | undefined>;
  };
  if (snapshotWithPerceptions.perceptions && typeof snapshotWithPerceptions.perceptions === "object") {
    Object.assign(perceptions, snapshotWithPerceptions.perceptions);
  }
  if (rawBrief.perceptions && typeof rawBrief.perceptions === "object") {
    Object.assign(perceptions, rawBrief.perceptions);
  }

  const byHash = new Map<string, ReferenceAnalysisRecord>();
  for (const analysis of snapshot.referenceAnalyses ?? []) {
    if (!analysis || typeof analysis !== "object") continue;
    // Prefer current ANALYZER_VERSION when multiple versions exist for the same hash.
    const prev = byHash.get(analysis.assetHash);
    if (!prev || analysis.analyzerVersion === ANALYZER_VERSION) {
      byHash.set(analysis.assetHash, analysis);
    }
    const perception = toReferencePerception(analysis);
    if (!perception) continue;
    if (perception.assetId && (!perceptions[perception.assetId] || analysis.analyzerVersion === ANALYZER_VERSION)) {
      perceptions[perception.assetId] = perception;
    }
    if (analysis.assetHash && !perceptions[analysis.assetHash]) {
      perceptions[analysis.assetHash] = perception;
    }
  }

  const hintById = new Map<string, EffectiveReferenceHint>();
  for (const hint of options.references ?? []) {
    if (hint?.id) hintById.set(hint.id, hint);
  }

  for (const ref of snapshot.brief.references ?? []) {
    if (ref.weight === "muted" || ref.roles?.includes("ignore")) continue;
    if (perceptions[ref.assetId]) continue;

    const hint = hintById.get(ref.assetId);
    const candidateHash =
      (hint ? hashForReferenceHint(hint) : null) ??
      (/^[a-f0-9]{64}$/.test(ref.assetId) ? ref.assetId : null);
    if (!candidateHash) continue;

    const fromSnapshot = byHash.get(candidateHash);
    if (fromSnapshot) {
      const reconstructed = toReferencePerception(fromSnapshot, ref.assetId);
      if (reconstructed) {
        perceptions[ref.assetId] = { ...reconstructed, assetId: ref.assetId };
        continue;
      }
    }

    if (options.loadReferenceAnalysis) {
      const fetched = await options
        .loadReferenceAnalysis({ assetHash: candidateHash, analyzerVersion: ANALYZER_VERSION })
        .catch(() => null);
      if (fetched) {
        const reconstructed = toReferencePerception(
          { assetHash: candidateHash, ...fetched },
          ref.assetId,
        );
        if (reconstructed) {
          perceptions[ref.assetId] = { ...reconstructed, assetId: ref.assetId };
        }
      }
    }
  }

  try {
    const targetWidth =
      snapshot.brief.outputType === "mobile-app-ui"
        ? BREAKPOINT_WIDTHS.mobile
        : BREAKPOINT_WIDTHS.desktop;
    return briefToDirectives(snapshot.brief, perceptions, { targetWidth });
  } catch {
    return [];
  }
}

/**
 * Derives the legacy `AgentDesignStateRow` shape directly from a Design Memory
 * snapshot (`tasteLayers` + `default` token set, or `legacyDesignState` when
 * returned by Convex) so `loadEffectiveAgentDesignState` avoids a separate
 * `designState.get*` round-trip.
 *
 * Returns `{ resolved: false, row: null }` on pre-deploy Convex snapshots where
 * `tasteLayers` and `default` token set are empty and `legacyDesignState` is absent,
 * signaling the caller to fall back to `designState.get*` cleanly.
 */
export function designStateRowFromSnapshot(
  snapshot: DesignMemorySnapshot | null,
): { resolved: true; row: AgentDesignStateRow } | { resolved: false; row: null } {
  if (!snapshot) return { resolved: false, row: null };
  const layers = snapshot.tasteLayers ?? [];
  const tokenSet = (snapshot.tokenSets ?? []).find((row) => row.name === DEFAULT_TOKEN_SET);
  if (layers.length > 0 || tokenSet) {
    const tasteLayers = layers.filter((row) => row.kind === "derived" || row.kind === "explicit");
    const tasteUpdatedAt =
      tasteLayers.reduce((max, row) => Math.max(max, row.updatedAt), 0) || null;
    return {
      resolved: true,
      row: {
        tasteProfile: tasteProfileFromLayers(tasteLayers),
        designTokens: tokenSet?.tokens ?? null,
        tasteUpdatedAt,
        tokensUpdatedAt: tokenSet?.updatedAt ?? null,
        updatedAt: Math.max(tasteUpdatedAt ?? 0, tokenSet?.updatedAt ?? 0),
        tasteCacheKey: tasteLayers.find((row) => row.kind === "derived")?.cacheKey ?? null,
      },
    };
  }
  if ("legacyDesignState" in snapshot) {
    const legacy = snapshot.legacyDesignState;
    if (!legacy) {
      return { resolved: true, row: null };
    }
    return {
      resolved: true,
      row: {
        tasteProfile: legacy.tasteProfile ?? null,
        designTokens: legacy.designTokens ?? null,
        tasteUpdatedAt: legacy.tasteUpdatedAt ?? null,
        tokensUpdatedAt: legacy.tokensUpdatedAt ?? null,
        updatedAt: legacy.updatedAt,
      },
    };
  }
  return { resolved: false, row: null };
}

export async function loadEffectiveAgentDesignState(args: {
  auth: AgentConvexAuth;
  projectId: Id<"projects"> | string;
  screenId?: string;
  tasteProfile?: TasteProfile | null;
  designTokens?: DesignSystemTokens | null;
  fidelityMode?: FidelityMode;
  /** Optional canvas references (id + url/contentHash) to resolve legacy cached referenceAnalyses by hash. */
  references?: EffectiveReferenceHint[] | Promise<EffectiveReferenceHint[]>;
  /** Optional seams for unit proofs without a live Convex deployment. */
  loadDesignState?: (auth: AgentConvexAuth, projectId: Id<"projects">) => Promise<AgentDesignStateRow>;
  loadPreferences?: (projectId: string) => Promise<Preference[]>;
  loadSnapshot?: (projectId: string) => Promise<DesignMemorySnapshot | null>;
  loadReferenceAnalysis?: (
    projectId: string,
    key: { assetHash: string; analyzerVersion: string },
  ) => Promise<{ measured: unknown; perceived: unknown; confidence: number } | null>;
}): Promise<EffectiveAgentDesignState> {
  const projectIdStr = String(args.projectId);
  const projectId = args.projectId as Id<"projects">;

  const defaultLoadPreferences = async (
    pid: string,
    fallback: Preference[] = [],
  ): Promise<Preference[]> => {
    try {
      return await createDesignMemoryClient(args.auth).listPreferences(pid, "accepted", {
        includeUserScope: true,
      });
    } catch {
      return fallback;
    }
  };

  const defaultLoadSnapshot = async (pid: string): Promise<DesignMemorySnapshot | null> => {
    try {
      return await createDesignMemoryClient(args.auth).getSnapshot(pid);
    } catch {
      return null;
    }
  };

  const defaultLoadReferenceAnalysis = async (
    pid: string,
    key: { assetHash: string; analyzerVersion: string },
  ) => {
    try {
      return await createDesignMemoryClient(args.auth).getReferenceAnalysis(pid, key);
    } catch {
      return null;
    }
  };

  const [snapshot, resolvedReferences, explicitDesign, explicitPreferences] = await Promise.all([
    (args.loadSnapshot ?? defaultLoadSnapshot)(projectIdStr).catch(() => null),
    Promise.resolve(args.references).catch(() => [] as EffectiveReferenceHint[]),
    args.loadDesignState
      ? resolveAgentDesignState({
          auth: args.auth,
          projectId,
          tasteProfile: args.tasteProfile,
          designTokens: args.designTokens,
          load: args.loadDesignState,
        })
      : Promise.resolve(null),
    args.loadPreferences
      ? args.loadPreferences(projectIdStr).catch(() => [] as Preference[])
      : Promise.resolve(null),
  ]);

  // Collapse the 3 overlapping Design Memory queries (designState.get, listPreferences,
  // getSnapshot) into the single getSnapshot round-trip when snapshot carries the data,
  // falling back cleanly on pre-deploy Convex skew or snapshot errors.
  const fromSnapshot = explicitDesign ? null : designStateRowFromSnapshot(snapshot);
  const needsDesignFallback = !explicitDesign && !fromSnapshot?.resolved;
  const hasSnapshotPreferences =
    explicitPreferences !== null || Boolean(snapshot && Array.isArray(snapshot.userPreferences));

  const [design, rawPreferences] = await Promise.all([
    explicitDesign
      ? Promise.resolve(explicitDesign)
      : resolveAgentDesignState({
          auth: args.auth,
          projectId,
          tasteProfile: args.tasteProfile,
          designTokens: args.designTokens,
          ...(needsDesignFallback ? {} : { load: async () => fromSnapshot!.row }),
        }),
    explicitPreferences !== null
      ? Promise.resolve(explicitPreferences)
      : hasSnapshotPreferences
        ? Promise.resolve([
            ...(snapshot?.preferences ?? []),
            ...(snapshot?.userPreferences ?? []),
          ])
        : defaultLoadPreferences(projectIdStr, snapshot?.preferences ?? []),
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

  const briefDirectives = await extractBriefDirectives(snapshot, {
    references: resolvedReferences,
    loadReferenceAnalysis: (key) =>
      (args.loadReferenceAnalysis ?? defaultLoadReferenceAnalysis)(projectIdStr, key),
  });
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

  const effectiveTaste = layeredTaste ? layeredTaste.tasteProfile : design.tasteProfile;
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
