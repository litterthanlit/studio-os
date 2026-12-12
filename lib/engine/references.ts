// lib/engine/references.ts
// Canvas reference items → engine references. The editor (its reference
// selection) and agents (all canvas references) both go through this, so the
// same references produce the same brief and taste inputs.

import type { ReferenceItem, UnifiedCanvasState } from "@/lib/canvas/unified-canvas-state";
import { getEffectiveReferenceWeight } from "@/lib/canvas/unified-canvas-state";
import { getReferenceKind } from "@/lib/canvas/reference-selection";
import type { EngineReference } from "./types";

export function engineReferencesFromItems(items: ReferenceItem[]): EngineReference[] {
  return items
    .filter((ref) => Boolean(ref.imageUrl))
    .map((ref) => ({
      id: ref.id,
      url: ref.imageUrl,
      weight: getEffectiveReferenceWeight(ref),
      referenceKind: getReferenceKind(ref),
      ...(ref.isStyleRef ? { isStyleRef: true } : {}),
      ...(ref.annotation?.trim() ? { annotation: ref.annotation.trim() } : {}),
      ...(ref.contentHash ? { contentHash: ref.contentHash } : {}),
      ...(ref.roles && ref.roles.length > 0 ? { roles: ref.roles } : {}),
      ...(ref.regions && ref.regions.length > 0 ? { regions: ref.regions } : {}),
    }));
}

/** Canvas references as engine references (the editor builds its list with the same helper). */
export function engineReferencesFromCanvas(state: UnifiedCanvasState): EngineReference[] {
  return engineReferencesFromItems(state.items.filter((item): item is ReferenceItem => item.kind === "reference"));
}
