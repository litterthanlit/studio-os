import type { ChatDraft } from "../chat";
import { hasEditTargets } from "../component";
import { parseDoc, same, type EditorDoc } from "../document";
import type { HandHistory } from "../host";
import { diff, patch, touches, type Step } from "../patch";
import { projectRemoved } from "../../project-deletion";

export type DraftWarning = { message: string; pending?: string; unavailable?: true };
type Pending = { commit: string | null; revision?: number; steps: Step[]; before?: Step[];
  sending?: Step[]; saveId?: string; after?: Step[]; unmatched?: true };
const fields = ({ variants, active, captures, groups, suggested }: EditorDoc) => ({
  variants, active, captures, ...(groups && { groups }), ...(suggested && { suggested }),
});
const unavailable = "This tab can’t back up edits. Keep it open until Studio saves them.";

function pendingEdit(base: EditorDoc, current: EditorDoc, revision?: number, sent?: EditorDoc, saveId?: string): Pending {
  const before = fields(base), now = fields(current);
  return {
    commit: base.source.commit, revision, steps: diff(before, now), before: diff(now, before),
    ...(sent && { sending: diff(before, fields(sent)), after: diff(fields(sent), now), saveId }),
  };
}

/** Reserve an independent journal until the tab closes. A new tab may
 * recover an abandoned journal, but must never read a live tab's edits.
 * Keep the session copy for browsers without Web Locks or durable storage. */
async function reserveJournal(ownerId: string, projectId: string, designId: string, signal: AbortSignal) {
  const prefix = "studio:unsaved:" + JSON.stringify([ownerId, projectId, designId]) + ":";
  try {
    if (!navigator.locks) return;
    const keys = Object.keys(localStorage).filter(key => key.startsWith(prefix));
    const pointer = sessionStorage.getItem(prefix);
    const fallback = pointer?.startsWith("session:") ?? false;
    const own = fallback ? pointer!.slice("session:".length) : pointer;
    if (own?.startsWith(prefix) && sessionStorage.getItem("studio:pending:" + JSON.stringify([ownerId, projectId, designId]))) keys.unshift(own);
    const claimed: string[] = [];
    // Two tabs may both have closed while offline. Recover every abandoned
    // journal in this visit, so a conflict in one can't hide another.
    const fresh = prefix + crypto.randomUUID();
    for (const key of new Set([...keys, fresh])) {
      if (key === fresh && claimed.length) break;
      if (signal.aborted) return;
      const available = await new Promise<boolean>((resolve, reject) => {
        void navigator.locks.request(key, { ifAvailable: true }, lock => {
          resolve(!!lock);
          if (!lock || signal.aborted) return;
          return new Promise<void>(release => signal.addEventListener("abort", () => release(), { once: true }));
        }).catch(reject);
      });
      if (available) claimed.push(key);
    }
    const [key, ...others] = claimed;
    if (key) return { prefix, key, others, inherited: !!own && own !== key, durable: !!own && !fallback };
  } catch { /* Session-only fallback. */ }
}

/** Per-tab hand edits only. Never persist the complete design,
 * component HTML, original source, props, access token or install credentials.
 * The authorized page and its part table always come from the server. */
export function ownerDraft(
  ownerId: string, projectId: string, designId: string, warn: (warning?: DraftWarning) => void,
): ChatDraft<EditorDoc> & { reserve(signal: AbortSignal): Promise<void>; atRisk(): boolean } {
  let journal: Awaited<ReturnType<typeof reserveJournal>>;
  const key = "studio:pending:" + JSON.stringify([ownerId, projectId, designId]);
  let previous: Pending[] = [];
  let last: string | null = null;
  let blocked = false;
  let failed = false;
  let protectedCopy = true;
  function report() {
    warn(previous.length ? {
      message: "Some edits couldn’t be restored. You can copy their unsaved values here.",
      pending: JSON.stringify(previous, null, 2),
    } : undefined);
  }
  function failedBackup(values = previous) {
    warn({ message: unavailable, unavailable: true, ...(values.length && { pending: JSON.stringify(values, null, 2) }) });
  }
  return {
    atRisk: () => !protectedCopy && !projectRemoved(ownerId, projectId),
    async reserve(signal) {
      journal = await reserveJournal(ownerId, projectId, designId, signal);
    },
    restore(doc, sourceRevision = 1, pending, current) {
      if (projectRemoved(ownerId, projectId)) return doc;
      let raw: string | null;
      const additional: string[] = [];
      try {
        // A duplicated tab inherits sessionStorage. Only the lock holder may replay it.
        // Back releases the lock but leaves this tab's session copy. A
        // subsequent owner may have changed or consumed the durable entry.
        raw = journal && (journal.inherited || journal.durable) ? null : sessionStorage.getItem(key);
        if (!raw && journal) raw = localStorage.getItem(journal.key);
        for (const other of journal?.others ?? []) {
          const value = localStorage.getItem(other);
          if (value) additional.push(value);
        }
        raw ??= additional.shift() ?? null;
        if (raw) {
          sessionStorage.setItem(key, raw);
          if (journal && (journal.durable || journal.inherited || localStorage.getItem(journal.key) === raw))
            sessionStorage.setItem(journal.prefix, journal.key);
        } else if (journal) {
          sessionStorage.removeItem(key);
          sessionStorage.removeItem(journal.prefix);
        }
      } catch {
        // A storage error can leave several old journals unread. Closing
        // this tab must not treat an empty screen as their acknowledgement.
        blocked = true;
        failedBackup();
        return doc;
      }
      if (!raw) return doc;
      last = raw;
      try {
        const saved = [raw, ...additional].flatMap(value => {
          const items: Pending[] = JSON.parse(value);
          if (!Array.isArray(items)) throw new Error();
          return items;
        });
        const matches = (item: Pending) => item.commit === doc.source.commit && !item.unmatched &&
          Number.isSafeInteger(item.revision ?? 1) && (item.revision ?? 1) >= sourceRevision &&
          (!current || (item.revision ?? 1) <= current.revision);
        previous = saved.filter(item => !matches(item));
        let local = doc, recovered = false;
        let outstanding = fields(doc);
        let sends = 0, saveId: string | undefined;
        for (const entry of saved.filter(matches)) {
          // On an old server without path history, a newer revision can't
          // safely be treated as the one that first received this edit.
          const history = current?.hand ?? (current ? [{ path: [], revision: current.revision }] : []);
          const next = replay(local, doc, entry, history);
          if (next) {
            local = next.doc;
            recovered = true;
            if (next.rejected) previous.push(next.rejected);
            if (next.waiting?.length) {
              outstanding = patch(outstanding, next.waiting);
              saveId = ++sends === 1 ? entry.saveId : undefined;
            }
          }
          else previous.push({ ...entry, unmatched: true });
        }
        report();
        // A page read may have overtaken a save from a closed tab. Even
        // when Undo left no visible difference, keep that request pending
        // until the host has protected its fields in a transaction.
        const sent = diff(fields(doc), outstanding).length ? { ...doc, ...outstanding } : undefined;
        if (sent) pending?.(sent, saveId);
        // Consolidate successful replays and conflicts before releasing any
        // old copies. A save whose acknowledgement was lost needs no retry.
        if (journal?.others.length || (recovered && !diff(fields(doc), fields(local)).length))
          this.save(doc, local, current?.revision ?? sourceRevision, sent, saveId);
        return local;
      } catch {
        blocked = true;
        warn({ message: "This backup couldn’t be read. Copy the unsaved values and keep this tab open until new work saves.", unavailable: true, pending: [raw, ...additional].join("\n") });
        return doc;
      }
    },
    reconcile(server, current, { base, revision, sent, saveId, hand }) {
      const entry = pendingEdit(base, current, revision, sent, saveId);
      const next = replay(server, server, entry, hand);
      if (!next) previous.push({ ...entry, unmatched: true });
      else if (next.rejected) previous.push(next.rejected);
      if (blocked) failedBackup();
      return next?.doc ?? server;
    },
    save(base, current, revision, sent, saveId) {
      if (projectRemoved(ownerId, projectId)) return;
      const entry = pendingEdit(base, current, revision, sent, saveId);
      const saved = entry.steps.length || entry.after?.length ? [...previous, entry] : previous;
      // A failure reading a previous journal blocks writes, but it does not
      // mean there is a new unsaved change until the person edits.
      if (blocked) {
        protectedCopy = !saved.length;
        return;
      }
      const next = saved.length ? JSON.stringify(saved) : null;
      if (!failed && next === last && !journal?.others.length) return;
      try {
        if (next) sessionStorage.setItem(key, next);
        else sessionStorage.removeItem(key);
        if (journal) {
          if (next) {
            // Keep the session copy authoritative only if durable storage fails.
            sessionStorage.setItem(journal.prefix, "session:" + journal.key);
            journal.durable = false;
            localStorage.setItem(journal.key, next);
            journal.durable = true;
            sessionStorage.setItem(journal.prefix, journal.key);
          } else {
            localStorage.removeItem(journal.key);
            sessionStorage.removeItem(journal.prefix);
          }
          for (const other of journal.others) localStorage.removeItem(other);
          journal.others = [];
        }
        last = next;
        failed = false;
        protectedCopy = !next || !!journal;
        if (next && !journal && typeof window !== "undefined") failedBackup(saved);
        else report();
      } catch {
        failed = true;
        protectedCopy = !next;
        failedBackup(saved);
      }
    },
  };
}

/** Storage is untrusted. Never patch source or part metadata. */
function replay(doc: EditorDoc, server: EditorDoc, entry: Pending, history: HandHistory):
  { doc: EditorDoc; waiting?: Step[]; rejected?: Pending } | undefined {
  if (!Array.isArray(entry.steps) || ![...entry.steps, ...(entry.before ?? []), ...(entry.sending ?? []), ...(entry.after ?? [])].every(step =>
    Array.isArray(step.path) && step.path.every(s => typeof s === "string") &&
    ["variants", "active", "captures", "groups", "suggested"].includes(step.path[0]))) throw new Error();
  const current = fields(doc);
  const sent = entry.sending ?? [];
  const attempted = patch(fields(server), sent);
  if (sent.length && !hasEditTargets({ ...server, ...attempted }, sent)) return;
  // A single save can have landed on some fields while another tab
  // replaced others. Undo only the fields still carrying the sent values.
  const missing = diff(fields(server), attempted);
  const landed = sent.filter(step => !missing.some(other => touches(other.path, step.path)));
  const undo = (entry.after ?? []).filter(step => !entry.steps.some(other => touches(other.path, step.path)));
  const steps = [...entry.steps, ...undo.filter(step => landed.some(other => touches(other.path, step.path)))];
  // Compare just the pending fields to their old hand values. A lost
  // acknowledgement (already equal) and unrelated edits are safe.
  const expected = entry.before ? patch(current, entry.before) : current;
  const changed = diff(current, patch(expected, landed));
  // A second tab can restore a field to exactly the original value. The
  // values alone then hide its Undo. Only this journal's acknowledged
  // write can be undone locally without reviewing a newer hand edit first.
  const newer = history.filter(hand => hand.revision > (entry.revision ?? 1) &&
    !(entry.saveId && hand.saveId === entry.saveId));
  const requested = [...entry.steps, ...undo];
  const conflicts = diff(current, patch(current, requested)).filter(step =>
    changed.some(other => touches(step.path, other.path)) || newer.some(hand => touches(step.path, hand.path)));
  // Keep version creation, selection, groups and ordering atomic. Independent
  // element values from the same journal can still be recovered one by one.
  if (conflicts.length && requested.some(({ path }) => path[2] !== "edits" || !["style", "text"].includes(path[4]))) return;
  const blocked = (step: Step) => conflicts.some(other => touches(step.path, other.path));
  const allowed = (step: Step) => !blocked(step);
  const safe = steps.filter(allowed);
  const edits = patch(current, safe);
  const checked = parseDoc({ ...doc, ...edits });
  // Parsing can silently drop groups with missing or incompatible parts.
  if (checked && hasEditTargets(checked, safe) &&
      same(edits.groups ?? {}, checked.groups ?? {}) && same(edits.suggested ?? {}, checked.suggested ?? {}))
    return {
      doc: diff(current, fields(checked)).length ? { ...checked, source: doc.source, parts: doc.parts } : doc,
      waiting: sent.filter(step => allowed(step) && !landed.includes(step) && !newer.some(hand => touches(step.path, hand.path))),
      rejected: conflicts.length ? { ...entry, unmatched: true, steps: entry.steps.filter(blocked),
        before: entry.before?.filter(blocked), sending: entry.sending?.filter(blocked), after: entry.after?.filter(blocked) } : undefined,
    };
}
