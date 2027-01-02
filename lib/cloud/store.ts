import type { CloudCapture, CloudFrame, CloudPreference, CloudSession, SessionFilters } from "./types";
import type { ApprovedChoice } from "../verify/choice";

export type CloudLink = Pick<CloudSession, "repoKey" | "installationId" | "rootPath" | "baseSha"> & {
  branch: string;
  repoId: number;
};
export type Checkpoint = Pick<CloudSession, "activeId" | "draft" | "layout"> & {
  values?: number[];
  view?: Pick<CloudSession, "theme" | "reducedMotion" | "scrollY" | "runtime" | "playView" | "playFocus">;
  // A restore into a different idea also changes that inactive idea's values.
  other?: { optionId: string; values: number[] };
};
export type CloudRecord = {
  /** Only until the first plan can resolve the public pathname against the pinned config. */
  legacyCapture?: true;
  /** Receipt for the last owner Play save, committed atomically with its values. */
  lastPlaySaveId?: string;
  // Signed, short-lived locator. Only the server can reopen the sandbox.
  previewTicket?: string;
  session: CloudSession;
  link: CloudLink;
  undo: Checkpoint[];
  redo: Checkpoint[];
  previews?: { optionId: string | null; image: string }[];
  captures?: CloudCapture[];
  instrument?: { optionId: string; digest: string };
  frameDigest?: string;
  /** Private binding between this frame and the exact submitted render inputs. */
  renderDigest?: string;
  siblings?: { theme: string; reducedMotion: boolean; digest: string };
  worker?: { id: string; token: string; expiresAt: number; baseRevision: number; claimRevision: number };
  job?: { id: string; expiresAt: number; kind: "render" | "approve" | "publish" };
  memory?: ApprovedChoice;
};
export type Snapshot = {
  choices?: import("../verify/choice").PastChoices | null;
  link: CloudLink;
  preference: CloudPreference;
  record?: CloudRecord;
  frame?: CloudFrame;
};
export type Write = {
  expected: number;
  record: CloudRecord;
  frame?: CloudFrame | null;
  preference?: CloudPreference;
  start?: boolean;
};
export type SessionSummary = Pick<CloudSession, "sessionId" | "revision" | "intent">;
// A store is scoped to one authenticated principal and project. Check the link
// and expected revision inside the transaction, including completion writes.
export interface CloudStore {
  read(key: string, byTask?: boolean, includeFrame?: boolean, includeChoices?: boolean, captureId?: string): Promise<Snapshot>;
  recent?(): Promise<SessionSummary[]>;
  matching?(args: SessionFilters & { cursor: string | null; link: CloudLink }):
    Promise<{ matches: SessionSummary[]; cursor: string | null }>;
  write(write: Write): Promise<void>;
}
export function sharesSelection(session: CloudSession) {
  return session.consented && !!session.selection && session.paths.length > 0 &&
    !session.dismissed && session.status !== "cancelled";
}
/** The same app in the same repository, at any commit. */
export function sameApp(a: CloudLink, b: CloudLink) {
  return (
    a.repoId === b.repoId &&
    a.repoKey === b.repoKey &&
    a.rootPath === b.rootPath &&
    a.installationId === b.installationId &&
    a.branch === b.branch
  );
}
export function sameLink(a: CloudLink, b: CloudLink) {
  return sameApp(a, b) && a.baseSha === b.baseSha;
}
