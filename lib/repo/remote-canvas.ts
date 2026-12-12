// lib/repo/remote-canvas.ts
// Merge a change into a project's Convex canvas document outside the editor (onboarding, Re-sync
// from Settings): read it, merge, save at the revision it was read.

import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { prepareCanvasDocumentSave } from "@/lib/canvas/canvas-document";
import { isValidRemoteCanvasState, normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { encodeStoredCanvasState, withDecodedCanvasState } from "@/lib/canvas/canvas-state-codec";
import { isConvexErrorCode } from "@/lib/convex/convex-error";
import { createEmptyCanvas, type UnifiedCanvasState } from "@/lib/canvas/unified-canvas-state";

export const CANVAS_CHANGED_MESSAGE = "The canvas changed while re-syncing. Try again.";

/**
 * Loads the canvas document, applies `merge` and saves with `expectedRevision` set to the revision
 * it read; on a conflict it reads and merges once more. With no document yet, saves without a
 * revision (Convex inserts revision 1) on top of an empty canvas. `snapshot` first makes sure the
 * revision being replaced is in the snapshot history, so the change can be rolled back.
 * Returns the state it saved.
 */
export async function mergeIntoRemoteCanvas(
  convex: ConvexReactClient,
  projectId: Id<"projects">,
  merge: (canvas: UnifiedCanvasState) => UnifiedCanvasState,
  opts: { snapshot?: boolean } = {},
): Promise<UnifiedCanvasState> {
  for (let attempt = 0; ; attempt++) {
    const doc = withDecodedCanvasState(await convex.query(api.projects.loadCanvas, { projectId }));
    // A document this client cannot read is never overwritten (the editor holds back the same way).
    if (doc && !isValidRemoteCanvasState(doc.state)) throw new Error("This project's canvas could not be read, so it was not changed.");
    const merged = {
      ...merge(doc ? normalizeRemoteCanvasState(doc.state) : createEmptyCanvas()),
      updatedAt: new Date().toISOString(),
    };
    const payload = prepareCanvasDocumentSave(merged);
    try {
      if (doc && opts.snapshot) {
        await convex.mutation(api.projects.ensureCanvasSnapshot, { projectId, revision: doc.revision });
      }
      await convex.mutation(api.projects.saveCanvas, {
        projectId,
        state: encodeStoredCanvasState(payload.state),
        ...(doc ? { expectedRevision: doc.revision } : {}),
        schemaVersion: payload.schemaVersion,
      });
      return merged;
    } catch (error) {
      const conflict = isConvexErrorCode(error, "CANVAS_REVISION_CONFLICT");
      if (!conflict) throw error;
      if (attempt >= 1) throw Object.assign(new Error(CANVAS_CHANGED_MESSAGE), { action: "retry" as const });
    }
  }
}
