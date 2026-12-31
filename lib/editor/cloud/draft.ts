import type { ChatDraft } from "../chat";
import { hasEditTargets } from "../component";
import { parseDoc, same, type EditorDoc } from "../document";
import { diff, patch, type Step } from "../patch";

export type DraftWarning = { message: string; pending?: string };
type Pending = { commit: string | null; revision?: number; steps: Step[]; unmatched?: true };
const fields = ({ variants, active, captures, groups, suggested }: EditorDoc) => ({
  variants, active, captures, ...(groups && { groups }), ...(suggested && { suggested }),
});
const unavailable = "This tab can’t back up edits. Keep it open until Studio saves them.";

/** Transient, per-tab hand edits only. Never persist the complete design,
 * component HTML, original source, props, access token or install credentials.
 * The authorized page and its part table always come from the server. */
export function ownerDraft(
  ownerId: string, projectId: string, designId: string, warn: (warning?: DraftWarning) => void,
): ChatDraft<EditorDoc> {
  const key = "studio:pending:" + JSON.stringify([ownerId, projectId, designId]);
  let previous: Pending[] = [];
  let last: string | null = null;
  let blocked = false;
  function report() {
    warn(previous.length ? {
      message: "Some edits belong to another version. You can copy their unsaved values here.",
      pending: JSON.stringify(previous, null, 2),
    } : undefined);
  }
  return {
    restore(doc, sourceRevision = 1) {
      let raw: string | null;
      try { raw = sessionStorage.getItem(key); }
      catch { warn({ message: unavailable }); return doc; }
      if (!raw) return doc;
      last = raw;
      try {
        const saved: Pending[] = JSON.parse(raw);
        if (!Array.isArray(saved)) throw new Error();
        const matches = (item: Pending) => item.commit === doc.source.commit && !item.unmatched &&
          (item.revision ?? 1) >= sourceRevision;
        previous = saved.filter(item => !matches(item));
        report();
        const entry = saved.find(matches);
        if (!entry) return doc;
        // Treat storage as untrusted. Never patch source or part metadata.
        if (!Array.isArray(entry.steps) || !entry.steps.every(step =>
          Array.isArray(step.path) && step.path.every(s => typeof s === "string") &&
          ["variants", "active", "captures", "groups", "suggested"].includes(step.path[0]))) throw new Error();
        const edits = patch(fields(doc), entry.steps);
        const checked = parseDoc({ ...doc, ...edits });
        // Parsing can silently drop groups with missing or incompatible parts.
        if (!checked || !hasEditTargets(checked, entry.steps) ||
            !same(edits.groups ?? {}, checked.groups ?? {}) || !same(edits.suggested ?? {}, checked.suggested ?? {})) {
          // Keep the incompatible values available, and continue backing up
          // new work on the current design in a separate entry.
          previous.push({ ...entry, unmatched: true });
          report();
          return doc;
        }
        const local = { ...checked, source: doc.source, parts: doc.parts };
        if (!diff(fields(doc), fields(local)).length) {
          this.save(doc, doc); // The previous save landed but its reply was lost.
          return doc;
        }
        return local;
      } catch {
        blocked = true;
        warn({ message: "This backup couldn’t be read. Copy the unsaved values and keep this tab open until new work saves.", pending: raw });
        return doc;
      }
    },
    save(base, current, revision) {
      if (blocked) return;
      const steps = diff(fields(base), fields(current));
      const saved = steps.length ? [...previous, { commit: base.source.commit, revision, steps }] : previous;
      const next = saved.length ? JSON.stringify(saved) : null;
      if (next === last) return;
      try {
        if (next) sessionStorage.setItem(key, next);
        else sessionStorage.removeItem(key);
        last = next;
        report();
      } catch { warn({ message: unavailable }); }
    },
  };
}
