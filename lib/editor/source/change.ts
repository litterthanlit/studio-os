// What a change to the code is, in words every side of the editor shares. Only types, so a page can use them too.
import type { CloudEdit } from "@/lib/cloud/types";
import type { PartId } from "../document";

/** Whole files by their path in the repo. */
export type Files = Record<string, string | Uint8Array>;
export type Lost = { part: PartId; property: string };
export type Unresolved = { part: PartId; name: string; field: string; why: string };
type Transition = { before: string; after: string };
export type KeptTransition = Transition & { earlier?: string[] };
/** Hashes only. Older Keeps and folder Write receipts identify whole files.
 * A Keep also identifies the changed JSX at each address. Neither permits a write. */
export type FileChanges = Record<string, KeptTransition & {
  parts?: Record<PartId, KeptTransition & { box?: Transition }>;
}>;
export type Change = {
  keptFiles?: FileChanges;
  ok: true;
  edits: CloudEdit[];
  diff: string;
  /** What the code can't say yet. These edits are still in the document. */
  unresolved: Unresolved[];
  /** Things worth knowing before approving, such as a rule that now covers every screen size. */
  notes: string[];
  lines: { path: string; line: number }[];
  /** Names exactly this change, so a yes to it can't be used for another one. */
  id: string;
};
export type NoChange = { ok: false; why: string };
/** What Keep gives back. `html` is the component with the change built in, from a host that can build it. */
export type Kept = (Change & { html?: string }) | NoChange;
