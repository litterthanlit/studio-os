import sharp from "sharp";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { decodeStoredCanvasState } from "@/lib/canvas/canvas-state-codec";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import { resolveTree } from "@/lib/canvas/component-resolver";
import { MOBILE_MEDIA_MAX_WIDTH } from "@/lib/canvas/compose";
import { sanitizeTreeStyles } from "@/lib/canvas/design-tree-validator";
import { resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import { renderDesignTree } from "@/lib/render/render";

/** Render the same saved revision the builder is about to approve. */
export async function renderApprovalViewport(storedState: unknown, itemId: string, width: number, height: number) {
  const state = normalizeRemoteCanvasState(decodeStoredCanvasState(storedState));
  const item = state.items.find(i => i.id === itemId);
  const tree = item?.kind === "artboard" && getNodeTree(item);
  if (!tree) return null;
  const breakpoint = width <= MOBILE_MEDIA_MAX_WIDTH ? "mobile" : "desktop";
  const resolved = sanitizeTreeStyles(resolveBreakpointTree(resolveTree(tree, state.components ?? []), breakpoint));
  const rendered = await renderDesignTree(resolved, { width, height }, { variableStore: state.variables });
  const png = await sharp(Buffer.from(rendered.png.split(",")[1]!, "base64"))
    .extract({ left: 0, top: 0, width, height }).png().toBuffer();
  return png;
}
