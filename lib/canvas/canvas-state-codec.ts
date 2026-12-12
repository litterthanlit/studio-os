// Convex caps stored values at 16 levels of nesting, and a generated page tree
// alone goes deeper (docs/proofs/convex-canvas-limits.json; on the preview,
// every save after a generation failed). So `canvasDocuments.state` is stored
// as a JSON string. Reads accept a legacy object as well.

export function encodeStoredCanvasState(state: unknown): string {
  return JSON.stringify(state);
}

export function decodeStoredCanvasState(stored: unknown): unknown {
  if (typeof stored !== "string") return stored;
  try {
    return JSON.parse(stored);
  } catch {
    return null;
  }
}

type CanvasDocument = { state?: unknown };
type DecodedDocument<D> = {
  [K in keyof D]: K extends "state" ? DecodedState<D[K]> : D[K];
};
type DecodedState<S> = S extends string ? unknown : S;

/** Preserve document metadata and nullability. Serialized JSON needs narrowing after decoding. */
export function withDecodedCanvasState<D extends CanvasDocument | null | undefined>(doc: D): DecodedDocument<D>;
export function withDecodedCanvasState(doc: CanvasDocument | null | undefined) {
  if (!doc || typeof doc.state !== "string") return doc;
  return { ...doc, state: decodeStoredCanvasState(doc.state) };
}
