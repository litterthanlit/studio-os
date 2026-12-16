import { getFunctionName } from "convex/server";
import type { RemoteCanvasDocument } from "../../lib/canvas/canvas-convex-sync";
import type { UnifiedCanvasState } from "../../lib/canvas/unified-canvas-state";

type Ref = Parameters<typeof getFunctionName>[0];
type Save = { state: UnifiedCanvasState; expectedRevision?: number };

export const server = {
  doc: undefined as RemoteCanvasDocument | null | undefined,
  writes: [] as (Save & { at: number })[],
  failure: "",
  hold: null as Promise<void> | null,
};

export function useQuery(query: Ref, args: unknown) {
  if (args === "skip") return undefined;
  switch (getFunctionName(query)) {
    case "users:current": return { _id: "user" };
    case "projects:getBySlug": return { _id: "project" };
    case "projects:loadCanvas": return server.doc;
    default: throw new Error(`Unexpected query ${getFunctionName(query)}`);
  }
}

async function save(input: Save) {
  server.writes.push({ ...structuredClone(input), at: Date.now() });
  const revision = server.doc?.revision ?? 0;
  if (input.expectedRevision !== undefined && input.expectedRevision !== revision) {
    throw new Error("CANVAS_REVISION_CONFLICT");
  }
  // The subscription may publish the committed revision before the response.
  if (server.hold) await server.hold;
  if (server.failure) throw new Error(server.failure);
  if ((server.doc?.revision ?? 0) === revision) {
    server.doc = {
      state: structuredClone(input.state),
      revision: revision + 1,
      lastSavedAt: Date.now(),
      updatedAt: Date.now(),
    };
  }
  return { revision: revision + 1 };
}

export function useMutation(mutation: Ref) {
  if (getFunctionName(mutation) !== "projects:saveCanvas") throw new Error("Unexpected mutation");
  return save;
}
