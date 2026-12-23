import type { CloudFrame, CloudPreference, CloudSession } from "./types";
import type { ApprovedChoice } from "../verify/choice";

export type CloudLink = Pick<CloudSession, "repoKey" | "installationId" | "rootPath" | "baseSha"> & {
  branch: string;
  repoId: number;
};
export type Checkpoint = Pick<CloudSession, "activeId" | "draft" | "layout"> & { values?: number[] };
export type CloudRecord = {
  // Signed, short-lived locator. Only the server can reopen the sandbox.
  previewTicket?: string;
  session: CloudSession;
  link: CloudLink;
  undo: Checkpoint[];
  redo: Checkpoint[];
  previews?: { optionId: string | null; image: string }[];
  frameDigest?: string;
  siblings?: { theme: string; reducedMotion: boolean; digest: string };
  worker?: { id: string; token: string; expiresAt: number; baseRevision: number; claimRevision: number };
  job?: { id: string; expiresAt: number; kind: "render" | "approve" };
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
// A store is scoped to one authenticated principal and project. Check the link
// and expected revision inside the transaction, including completion writes.
export interface CloudStore {
  read(key: string, byTask?: boolean, includeFrame?: boolean, includeChoices?: boolean): Promise<Snapshot>;
  recent?(): Promise<Array<Pick<CloudSession, "sessionId" | "revision" | "intent">>>;
  write(write: Write): Promise<void>;
}
export function sameLink(a: CloudLink, b: CloudLink) {
  return (
    a.repoId === b.repoId &&
    a.repoKey === b.repoKey &&
    a.baseSha === b.baseSha &&
    a.rootPath === b.rootPath &&
    a.installationId === b.installationId &&
    a.branch === b.branch
  );
}
