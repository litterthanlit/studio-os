/**
 * Tracks whether the designer is in the middle of a pointer gesture (a drag, a resize, a marquee),
 * so a remote change can wait until it ends. No DOM here: the provider feeds it window events.
 */
export function createGestureHold(options: { now: () => number; maxHoldMs?: number }) {
  const maxHoldMs = options.maxHoldMs ?? 10_000;
  let downAt: number | null = null;
  let waiting = false;
  return {
    /** A pointer went down. */
    press() {
      downAt = options.now();
    },
    /** The pointer moved with a button still held. The gesture is alive, so the limit starts again. */
    touch() {
      if (downAt !== null) downAt = options.now();
    },
    /** True when a press was seen and no release yet. */
    isDown() {
      return downAt !== null;
    },
    /** True while a pointer is down and was pressed or moved within the limit. */
    active() {
      return downAt !== null && options.now() - downAt < maxHoldMs;
    },
    /** Remember that a remote change is waiting for the gesture to end. */
    hold() {
      waiting = true;
    },
    /** The gesture ended. Returns true when a remote change was waiting. */
    release() {
      downAt = null;
      const wasWaiting = waiting;
      waiting = false;
      return wasWaiting;
    },
  };
}

export type GestureHold = ReturnType<typeof createGestureHold>;
