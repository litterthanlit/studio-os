// The editor's host when Studio runs on this computer. Drafts stay in this browser, and the server next to the code
// opens the component, works out a change and writes it once it is approved.
import { afterWrite, carry, parseDoc, rememberKept, type EditorDoc, type PartId } from "./document";
import { localHost, type EditorHost, type EditorLoad } from "./host";
import type { Drawing, Entry, Reach } from "./reach";
import type { FileChanges, Kept, Lost } from "./source/change";
import type { Built, Done } from "./workshop";

export type CodeHost = EditorHost<EditorDoc, Kept> & {
  /** Where else these parts show. Missing when the host can't read the rest of the app. */
  reach?(parts: PartId[]): Promise<Reach>;
  /** Other places, built from the code as it is or with a kept change in it. */
  draw?(places: Entry[], change?: string): Promise<Drawing[]>;
  /** Code a big app's page started without, for the page that asks. Missing where every page comes whole. */
  later?(html: string, names: string[]): Promise<string[]>;
  /** Set when drawing costs something, so the person asks for it. Says what it costs. */
  drawAsked?: string;
  /** Takes back what was written last. */
  undo?(receipt: string): Promise<Done>;
  /** A matching write with no recorded Undo returns null. Never writes. */
  checkUndo?(receipt: string): Promise<Done | null>;
};

export function serverHost(key: string): CodeHost {
  const ask = async (name: string, body: object = {}) => {
    const signal = AbortSignal.timeout(["open", "keep", "draw"].includes(name) ? 240_000 : 20_000);
    let response: Response, it;
    try {
      response = await fetch(`/${name}`, { method: "POST", signal, headers: { "content-type": "application/json", "x-studio-key": key }, body: JSON.stringify(body) });
      it = await response.json();
    } catch {
      const problem = signal.aborted ? "Studio took too long to respond." : "Lost the connection to Studio on this computer.";
      const next = name === "write" || name === "undo" ? "Check your files and reopen the code before trying again."
        : "Check that Studio is running and try again.";
      throw new Error(problem + " " + next);
    }
    if (!response.ok) throw new Error(it?.why ?? "Studio couldn't do that. Try again.");
    return it;
  };
  let drafts: EditorHost<EditorDoc | undefined>;
  let kept: EditorHost<FileChanges | undefined>;
  let pending: { snapshot: string; confirmation: string } | undefined;
  const checkUndo = (receipt: string) => ask("undoResult", { receipt });
  return {
    kind: "local",
    async load(_again, without): Promise<EditorLoad<EditorDoc>> {
      const { doc: fresh, html, written, applied } = await ask("open") as Built & Pick<EditorLoad<EditorDoc>, "written"> & {
        applied?: { reviewed: EditorDoc; unresolved: Lost[] };
      };
      const { repo, root, entry } = fresh.source;
      const storage = `studio-editor:${[repo, root, entry.file, entry.name].join(":")}`;
      drafts = localHost(storage, parseDoc);
      kept = localHost(storage + ":keep", raw => raw as FileChanges | undefined);
      const { doc: saved } = await drafts.load();
      if (!saved) return { doc: fresh, revision: 0, html, written };
      const { doc: keptFiles } = await kept.load();
      // Reconcile only an exact observed transition. afterWrite preserves
      // newer values, other variants and the fields that could not be written.
      const changes = Object.entries(fresh.approvedFiles ?? {});
      const landed = written && applied && changes.length && changes.every(([file, change]) =>
        saved.source.files[file] === change.before && fresh.source.files[file] === change.after);
      const reconciled = landed && applied ? afterWrite(saved, applied.reviewed, applied.unresolved) : saved;
      const { doc, left, conflict, message, values, recognized } = carry(fresh, reconciled, keptFiles);
      if (conflict) {
        const snapshot = JSON.stringify([saved, fresh.source, fresh.parts]);
        if (!pending || pending.confirmation !== without || pending.snapshot !== snapshot) {
          const confirmation = crypto.randomUUID();
          pending = { snapshot, confirmation };
          throw Object.assign(new Error(conflict), { conflict: { message, values, confirmation } });
        }
        drafts.commit(doc);
      }
      pending = undefined;
      // Future comparisons start at the recognized code. Only an exact
      // Write receipt above can clear values from the reviewed version.
      if (!left.length && recognized) drafts.commit(doc);
      return { doc, revision: 0, html, written, ...(left.length ? { note: `The code changed. Edits to ${left.join(", ")} no longer have a place in it.` } : {}) };
    },
    commit: (doc) => drafts.commit(doc),
    onRemote: () => () => {},
    select() {},
    ask: async () => false,
    async keep(doc, lost = []) {
      const result: Kept = await ask("keep", { doc, lost });
      if (result.ok && result.keptFiles) kept.commit(rememberKept(doc, (await kept.load()).doc, result.keptFiles));
      return result;
    },
    async approve(id, reason) {
      const it = await ask("approve", { id, reason });
      if (!it.ok) throw new Error(it.why);
    },
    next: { label: "Write to my files", run: (id) => ask("write", { id }) },
    reach: (parts) => ask("reach", { parts }),
    draw: (places, change) => ask("draw", { places, change }),
    checkUndo,
    async undo(receipt) {
      try {
        return await ask("undo", { receipt });
      } catch (error) {
        const confirmed = await checkUndo(receipt).catch(() => null);
        if (confirmed) return confirmed;
        throw error;
      }
    },
    saved: () => drafts?.saved() ?? "",
  };
}
