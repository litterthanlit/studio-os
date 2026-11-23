/**
 * Decides whether a window `keydown` belongs to the canvas or to the control that has focus.
 * DOM-only (no React), so the proof can run it under happy-dom.
 *
 * Scopes, checked in this order:
 *   - "text-entry": input, textarea, select, contenteditable, or anything inside a dialog, menu,
 *     listbox, combobox, textbox, spinbutton or slider. The control owns every key.
 *   - "inspector": inside the right inspector root. Only undo/redo reach the canvas, so Cmd+Z right
 *     after clicking an inspector toggle (which focuses it) still undoes the toggle.
 *   - "canvas": body, the canvas, and rendered design content (`[data-node-id]`). Design button
 *     nodes render as real `<button>` elements, so this check runs before the control check.
 *   - "control": any other button, link, tab, radio, checkbox, switch or tree row. Unless it was
 *     focused by a pointer, it keeps the keys it uses itself (Escape, Tab, Enter, Space, arrows,
 *     Home, End). After a mouse click (Chrome leaves focus on the clicked button) those keys go to
 *     the canvas as before. Tool letters, Delete/Backspace and Cmd/Ctrl shortcuts always do.
 *
 * Focus modality is tracked here (`installFocusModalityTracking`), not read from `:focus-visible`:
 * Chrome turns `:focus-visible` on for the focused element when any key is pressed, before keydown
 * listeners run, so it is always true inside the handler.
 */

export const STUDIO_INSPECTOR_ATTRIBUTE = "data-studio-inspector";
export const STUDIO_INSPECTOR_SELECTOR = `[${STUDIO_INSPECTOR_ATTRIBUTE}]`;
/** Spread on the inspector root element. */
export const STUDIO_INSPECTOR_ROOT_PROPS = { [STUDIO_INSPECTOR_ATTRIBUTE]: "" } as const;

/** Rendered DesignNode content on the canvas (ComposeDocumentViewV6 puts this on every node). */
export const DESIGN_CONTENT_SELECTOR = "[data-node-id]";

const TEXT_ENTRY_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[role="dialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="combobox"]',
  '[role="textbox"]',
  '[role="spinbutton"]',
  '[role="slider"]',
].join(", ");

/** Fallback for DOMs without `isContentEditable`; misses `contenteditable="false"` islands. */
const CONTENTEDITABLE_SELECTOR = '[contenteditable]:not([contenteditable="false"])';

const CONTROL_SELECTOR = [
  "button",
  "a[href]",
  '[role="button"]',
  '[role="radio"]',
  '[role="radiogroup"]',
  '[role="tab"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="treeitem"]',
  '[role="tree"]',
].join(", ");

const CONTROL_OWNED_KEYS = new Set([
  "Escape",
  "Tab",
  "Enter",
  " ",
  "Spacebar",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
]);

export type CanvasKeyboardScope = "text-entry" | "inspector" | "canvas" | "control";

type ClosestCapable = { closest(selector: string): unknown; isContentEditable?: boolean };

function isElementLike(value: unknown): value is ClosestCapable {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { closest?: unknown }).closest === "function"
  );
}

function isDocumentRoot(el: ClosestCapable): boolean {
  const tag = (el as { tagName?: string }).tagName;
  return tag === "BODY" || tag === "HTML";
}

/**
 * The element a key event acts on: its target when that is an element below body, otherwise the
 * document's focused element (events dispatched on window or document, or retargeted to body).
 */
export function resolveKeyboardTarget(
  target: EventTarget | null,
  doc: Pick<Document, "activeElement"> | null = typeof document === "undefined" ? null : document,
): Element | null {
  if (isElementLike(target) && !isDocumentRoot(target)) return target as unknown as Element;
  const active = doc?.activeElement ?? null;
  return isElementLike(active) ? (active as unknown as Element) : null;
}

export function classifyKeyboardTarget(el: Element | null): CanvasKeyboardScope {
  if (!isElementLike(el) || isDocumentRoot(el)) return "canvas";
  const editable =
    typeof el.isContentEditable === "boolean" ? el.isContentEditable : Boolean(el.closest(CONTENTEDITABLE_SELECTOR));
  if (editable || el.closest(TEXT_ENTRY_SELECTOR)) return "text-entry";
  if (el.closest(STUDIO_INSPECTOR_SELECTOR)) return "inspector";
  if (el.closest(DESIGN_CONTENT_SELECTOR)) return "canvas";
  if (el.closest(CONTROL_SELECTOR)) return "control";
  return "canvas";
}

type KeyLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

function isUndoOrRedo(e: KeyLike): boolean {
  return (e.metaKey || e.ctrlKey) && !e.altKey && (e.key === "z" || e.key === "Z");
}

/** Whether the key is one a focused button-like control handles itself. */
export function isControlOwnedKey(e: KeyLike): boolean {
  if (e.metaKey || e.ctrlKey) return false;
  return CONTROL_OWNED_KEYS.has(e.key);
}

// ─── Focus modality ──────────────────────────────────────────────────────────

/** How long after a pointerdown a focus change elsewhere still counts as pointer focus. */
const POINTER_FOCUS_WINDOW_MS = 100;

type ModalityTracker = {
  installs: number;
  /** The element that last received focus from a pointer, while it keeps focus. */
  pointerFocused: Element | null;
  pendingPointer: { target: Node; at: number } | null;
  remove: () => void;
};

const trackers = new WeakMap<Document, ModalityTracker>();

function containsEither(a: Node, b: Node): boolean {
  return a === b || a.contains(b) || b.contains(a);
}

/**
 * Records which element got focus from a pointer. A focusin that follows a pointerdown on (or
 * around) the focused element, or comes within POINTER_FOCUS_WINDOW_MS of one, is pointer focus; any
 * other focusin (Tab, programmatic or roving focus such as the layers tree's `row.focus()`) is
 * keyboard focus. A synthetic `.click()` has no pointerdown, so it never marks pointer focus.
 * Reference-counted per document: installing twice is harmless, and the listeners go away with the
 * last cleanup.
 */
export function installFocusModalityTracking(doc: Document): () => void {
  const existing = trackers.get(doc);
  if (existing) {
    existing.installs += 1;
    return releaseOnce(doc, existing);
  }

  const tracker: ModalityTracker = { installs: 1, pointerFocused: null, pendingPointer: null, remove: () => {} };
  const now = () => Date.now();
  const onPointerDown = (event: Event) => {
    const target = event.target as Node | null;
    if (!target || typeof (target as Node).contains !== "function") return;
    tracker.pendingPointer = { target, at: now() };
    // Clicking the element that already has focus fires no focusin; it is pointer-focused now.
    const active = doc.activeElement;
    if (active && active !== doc.body && containsEither(active, target)) tracker.pointerFocused = active;
  };
  const onKeyDown = () => {
    tracker.pendingPointer = null;
  };
  const onFocusIn = (event: Event) => {
    const target = event.target as Element | null;
    const pending = tracker.pendingPointer;
    tracker.pendingPointer = null;
    const fromPointer =
      pending !== null &&
      target !== null &&
      (containsEither(pending.target, target) || now() - pending.at <= POINTER_FOCUS_WINDOW_MS);
    tracker.pointerFocused = fromPointer ? target : null;
  };
  const onFocusOut = (event: Event) => {
    if (event.target === tracker.pointerFocused) tracker.pointerFocused = null;
  };

  const listeners: [string, (event: Event) => void][] = [
    ["pointerdown", onPointerDown],
    ["mousedown", onPointerDown],
    ["keydown", onKeyDown],
    ["focusin", onFocusIn],
    ["focusout", onFocusOut],
  ];
  for (const [type, listener] of listeners) doc.addEventListener(type, listener, true);
  tracker.remove = () => {
    for (const [type, listener] of listeners) doc.removeEventListener(type, listener, true);
  };
  trackers.set(doc, tracker);
  return releaseOnce(doc, tracker);
}

function releaseOnce(doc: Document, tracker: ModalityTracker): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    tracker.installs -= 1;
    if (tracker.installs > 0) return;
    tracker.remove();
    if (trackers.get(doc) === tracker) trackers.delete(doc);
  };
}

/**
 * Whether the element has keyboard focus. False only when the tracker recorded it as focused by a
 * pointer; unknown (no tracker, no element) counts as keyboard focus, so the control keeps its keys.
 */
export function hasKeyboardFocus(el: Element | null): boolean {
  if (!el) return true;
  const doc = (el as { ownerDocument?: Document | null }).ownerDocument;
  const tracker = doc ? trackers.get(doc) : undefined;
  return !tracker || tracker.pointerFocused !== el;
}

/** Whether the canvas shortcut handler may act on this key event. */
export function shouldCanvasHandleKey(
  e: KeyLike & Pick<KeyboardEvent, "target">,
  doc: Pick<Document, "activeElement"> | null = typeof document === "undefined" ? null : document,
): boolean {
  const el = resolveKeyboardTarget(e.target, doc);
  switch (classifyKeyboardTarget(el)) {
    case "text-entry":
      return false;
    case "inspector":
      return isUndoOrRedo(e);
    case "control":
      return !(isControlOwnedKey(e) && hasKeyboardFocus(el));
    case "canvas":
      return true;
  }
}
