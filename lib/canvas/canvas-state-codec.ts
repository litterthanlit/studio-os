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

/** A loaded canvas document with its `state` decoded. */
export function withDecodedCanvasState<D extends { state?: unknown } | null | undefined>(doc: D): D {
  if (!doc || typeof doc.state !== "string") return doc;
  return { ...doc, state: decodeStoredCanvasState(doc.state) };
}
