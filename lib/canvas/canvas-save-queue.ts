import { prepareCanvasDocumentSave, type CanvasDocumentSavePayload } from "./canvas-document";
import type { ReconcileResult, RemoteCanvasDocument } from "./canvas-convex-sync";
import { CONVEX_SAVE_DEBOUNCE_MS, hashCanvasPersistState } from "./canvas-save-policy";
import type { UnifiedCanvasState } from "./unified-canvas-state";

type SaveCallbacks = {
  save: (payload: CanvasDocumentSavePayload, expectedRevision: number) => Promise<{ revision: number }>;
  onSaved: () => void;
  onConflict: () => void;
};

// The reducer replaces changed collections. Compare only inputs to
// meaningfulCanvasPersistPayload so panning never walks a document or delays a save.
export function samePersistInputs(a: UnifiedCanvasState, b: UnifiedCanvasState): boolean {
  return a.items === b.items &&
    a.components === b.components &&
    a.schemaVersion === b.schemaVersion &&
    a.activeBreakpoint === b.activeBreakpoint &&
    a.exportArtifact === b.exportArtifact &&
    a.prompt.value === b.prompt.value &&
    a.prompt.siteType === b.prompt.siteType &&
    a.prompt.history === b.prompt.history;
}

/**
 * One queue per signed-in project. Only a remote load or an acknowledged write
 * moves the baseline. The latest edit can change independently of that write.
 */
export class CanvasSaveQueue {
  revision: number;
  private latest: UnifiedCanvasState;
  private prepared: CanvasDocumentSavePayload | null = null;
  private savedHash: string | null;
  private inFlight: CanvasDocumentSavePayload | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  blocked = false;
  private closed = false;
  private retryDelay = 1500;

  constructor(
    result: ReconcileResult,
    remote: RemoteCanvasDocument | null,
    private readonly callbacks: SaveCallbacks,
  ) {
    this.latest = result.state;
    this.revision = result.appliedRevision ?? 0;
    if (result.pushLocalToRemote) {
      this.savedHash = remote ? remote.contentHash ?? hashCanvasPersistState(remote.state) : null;
    } else {
      this.savedHash = this.payload.contentHash;
    }
  }

  // Prepare once when the local cache settles or the write flushes, not on
  // every pointer move. A structurally identical undo is a no-op at flush.
  private get payload() {
    return this.prepared ??= prepareCanvasDocumentSave(this.latest);
  }

  get dirty() {
    return this.payload.contentHash !== this.savedHash;
  }

  get pending() {
    return this.inFlight !== null || this.dirty;
  }

  // Convex can deliver our own subscription update before the mutation resolves.
  isAcknowledgement(remote: RemoteCanvasDocument) {
    return this.inFlight !== null &&
      remote.revision === this.revision + 1 &&
      (remote.contentHash ?? hashCanvasPersistState(remote.state)) === this.inFlight.contentHash;
  }

  update(state: UnifiedCanvasState) {
    if (samePersistInputs(this.latest, state)) return;
    this.latest = state;
    this.prepared = null;
    if (this.blocked) this.callbacks.onConflict();
    else this.schedule(CONVEX_SAVE_DEBOUNCE_MS);
  }

  adopt(state: UnifiedCanvasState, revision: number) {
    this.cancelTimer();
    this.inFlight = null; // Ignore an outstanding response after explicit reload.
    this.blocked = false;
    this.retryDelay = 1500;
    this.latest = state;
    this.prepared = null;
    this.savedHash = this.payload.contentHash;
    this.revision = revision;
  }

  block() {
    this.cancelTimer();
    this.blocked = true;
    this.callbacks.onConflict();
  }

  private cancelTimer() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(delay: number) {
    if (this.blocked || this.closed) return;
    this.cancelTimer();
    this.timer = setTimeout(() => void this.flush(), delay);
  }

  close() {
    this.closed = true;
    void this.flush();
  }

  async flush(): Promise<void> {
    this.cancelTimer();
    if (this.blocked || this.inFlight || !this.dirty) return;

    const sent = this.payload;
    this.inFlight = sent;
    let result: { revision: number };
    try {
      result = await this.callbacks.save(sent, this.revision);
    } catch (error) {
      if (this.inFlight !== sent) return;
      this.inFlight = null;
      if (String(error).includes("CANVAS_REVISION_CONFLICT")) {
        this.block();
      } else {
        console.warn("[canvas] Convex save failed", error);
        if (!this.timer && this.dirty) {
          this.schedule(this.retryDelay);
          this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
        }
      }
      return;
    }

    if (this.inFlight !== sent) return;
    this.inFlight = null;
    this.revision = result.revision;
    this.savedHash = sent.contentHash;
    this.retryDelay = 1500;
    this.callbacks.onSaved();

    // If the debounce expired (or we navigated away) during the request,
    // drain the newest edit now. Otherwise leave its deadline untouched.
    if (!this.timer && this.dirty) await this.flush();
  }
}
