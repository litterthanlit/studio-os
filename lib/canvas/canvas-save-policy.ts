/**
 * Canvas Convex write / snapshot policy.
 *
 * Before (Sep 2026 prod): every reducer change scheduled `saveCanvas` after
 * ~3.5s, and `persistCanvasState` inserted a `canvasSnapshots` row on every
 * revision. That produced ~1:1 save/load thrash and snapshot storage growth.
 *
 * After:
 * - CanvasSaveQueue checks the persist fingerprint before a Convex save.
 * - Trailing debounce (8s) after the last meaningful change; drag/pan bursts
 *   collapse to one save. Remote APPLY never schedules a save.
 * - Server no-ops when the fingerprint matches the stored `contentHash`
 *   (no revision bump, no query invalidation, no snapshot).
 * - Snapshots: every agent write, or every 20th user revision, or 10 minutes
 *   since the last snapshot. Keep the newest 20 per document; prune the rest.
 */
import { type CanvasPersistWriter } from "./canvas-content-hash";

export {
  hashCanvasPersistState,
  meaningfulCanvasPersistPayload,
  type CanvasPersistWriter,
} from "./canvas-content-hash";

export const LOCAL_CANVAS_SAVE_DEBOUNCE_MS = 500;
export const CONVEX_SAVE_DEBOUNCE_MS = 8_000;

export const CANVAS_SNAPSHOT_EVERY_N_REVISIONS = 20;
export const CANVAS_SNAPSHOT_MIN_INTERVAL_MS = 10 * 60 * 1000;
export const CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT = 20;
export const CANVAS_SNAPSHOT_PRUNE_BATCH = 200;

export function shouldWriteCanvasSnapshot({
  writer,
  isInsert,
  nextRevision,
  lastSnapshotAt,
  lastSnapshotRevision,
  now,
}: {
  writer: CanvasPersistWriter;
  isInsert: boolean;
  nextRevision: number;
  lastSnapshotAt: number | null | undefined;
  lastSnapshotRevision: number | null | undefined;
  now: number;
}): boolean {
  if (isInsert) return true;
  if (writer === "agent") return true;
  if (nextRevision <= 1) return true;
  if (lastSnapshotRevision == null || lastSnapshotAt == null) return true;
  if (nextRevision - lastSnapshotRevision >= CANVAS_SNAPSHOT_EVERY_N_REVISIONS) {
    return true;
  }
  if (now - lastSnapshotAt >= CANVAS_SNAPSHOT_MIN_INTERVAL_MS) return true;
  return false;
}
