/**
 * The editor talks to whatever is holding it through this and nothing else.
 * It never sees a network, a chat app or a database, so the same editor runs
 * from a file, in Studio and inside a conversation.
 */
import type { Lost } from "./source/change";
import type { Written } from "./workshop";

export type EditorSelection = { id: string; label: string };

// MCP and the owner endpoint both carry the error message back to the panel.
export const HAND_CHANGED = "Another tab saved a different value. Reload to review your unsaved edits.";
export const SOURCE_CHANGED = "The code changed. Copy your unsaved edits before reopening this design.";
export const TARGET_CHANGED = "The code or version changed. Reload to review your unsaved edits.";

/** Revisions of the owner's edits, never their values. An empty path
 * protects the portion of a long session that's no longer itemized. */
export type HandHistory = { path: string[]; revision: number; saveId?: string }[];

export type EditorLoad<Doc> = {
  doc: Doc;
  revision: number;
  focus?: string;
  /** One self-contained page for the component, when the document has one. */
  html?: string;
  /** Match a dark chat when the editor opens. */
  dark?: boolean;
  /** Something the person should know about what was opened. */
  note?: string;
  /** Only the standalone server can resume the last write after a reload. */
  written?: { receipt: string; what: string };
};

/**
 * The agent changed the design. Pass what is on screen now and get it back with
 * the change applied. Edits made by hand since the last save win. The editor
 * calls this when it is ready, so nothing moves under a drag.
 */
export type EditorRemote<Doc> = { onto: (mine: Doc) => Doc; note: string };

export interface EditorHost<Doc, Kept = void> {
  kind: "local" | "chat";
  /** What an agent calls this design. Missing where no agent can reach it. */
  designId?: string;
  /** `true` reads the code as it is now, for a design that has code. `"page"` gets the page that was last built. */
  load(again?: boolean | "page", without?: string): Promise<EditorLoad<Doc>>;
  /** Someone else opened the design on newer code, so the page on screen is not of this document. */
  stale?(): boolean;
  /** After a gesture ends, never during one. The host saves, retries and reconciles. */
  commit(doc: Doc): void;
  onRemote(listen: (update: EditorRemote<Doc>) => void): () => void;
  select(selection: EditorSelection | null): void;
  /** Send words to the agent. Resolves false when this host has no agent to ask. */
  ask(text: string): Promise<boolean>;
  /** `lost` names values that lost to another rule when the change was built, so they can be written more firmly. */
  keep(doc: Doc, lost?: { part: string; property: string }[]): Promise<Kept>;
  /** The owner's yes to exactly the change with this id. Nothing is written or published by it. */
  approve?(id: string, reason: string): Promise<void>;
  /** What this host can do with an approved change, such as writing it to the files on this computer. */
  next?: { label: string; run(id: string, lost?: Lost[]): Promise<Written> };
  /** Where the work is saved, in words for the person. */
  saved(): string;
}

/** Keeps the document on this device. The offline file uses it. */
export function localHost<Doc>(key: string, read: (saved: unknown) => Doc): EditorHost<Doc> {
  let blocked = false;
  return {
    kind: "local",
    async load() {
      let saved: unknown;
      try { saved = JSON.parse(localStorage.getItem(key) ?? "null"); } catch { /* start fresh */ }
      return { doc: read(saved), revision: 0 };
    },
    commit(doc) {
      try { localStorage.setItem(key, JSON.stringify(doc)); } catch { blocked = true; }
    },
    onRemote: () => () => {},
    select() {},
    ask: async () => false,
    keep: async () => {},
    saved: () => (blocked ? "Storage unavailable." : "Work stays in this browser."),
  };
}
