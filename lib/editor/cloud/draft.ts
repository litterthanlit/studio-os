import type { ChatDraft } from "../chat";
import { hasEditTargets } from "../component";
import { parseDoc, partsNamed, same, type EditorDoc, type PartId } from "../document";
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

// Keep the journal format readable by older tabs. On disk this identifies a
// particular write. In a session fallback it identifies the write it replaces.
function stamped(items: Pending[], write: string) {
  return JSON.stringify([...items.slice(0, -1), { ...items.at(-1), localWrite: write }]);
}
function takeStamp(items: Pending[]) {
  const last = items.at(-1) as (Pending & { localWrite?: string }) | undefined;
  const write = last?.localWrite;
  if (last) delete last.localWrite;
  return typeof write === "string" ? write : undefined;
}

function pendingEdit(base: EditorDoc, current: EditorDoc, revision?: number, sent?: EditorDoc, saveId?: string): Pending {
  const before = fields(base), now = fields(current);
  return {
    commit: base.source.commit, revision, steps: diff(before, now), before: diff(now, before),
    ...(sent && { sending: diff(before, fields(sent)), after: diff(fields(sent), now), saveId }),
  };
}

const journalPrefix = (ownerId: string, projectId: string, designId: string) =>
  "studio:unsaved:" + JSON.stringify([ownerId, projectId, designId]) + ":";

/** A session pointer ends at the colon. Only a durable copy has a tab ID. */
export function isBrowserDraft(key: string, ownerId: string, projectId: string) {
  return !key.endsWith(":") && key.startsWith("studio:unsaved:" + JSON.stringify([ownerId, projectId]).slice(0, -1) + ",");
}

/** Match only journal names for designs the server just authorized. The
 * canvas must never read the edits or treat a storage key as permission. */
export function browserDrafts(ownerId: string | undefined, projectId: string, designs: { designId: string }[]) {
  const found = new Set<string>();
  if (!ownerId || !projectId || !designs.length) return found;
  const known = new Map(designs.map(({ designId }) => [journalPrefix(ownerId, projectId, designId), designId]));
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith("studio:unsaved:") || key.endsWith(":")) continue;
      const designId = known.get(key.slice(0, key.lastIndexOf(":") + 1));
      if (designId) found.add(designId);
    }
  } catch { /* The editor warns before leaving without a durable backup. */ }
  return found;
}

/** Reserve an independent journal until the tab closes. A new tab may
 * recover an abandoned journal, but must never read a live tab's edits.
 * Keep the session copy for browsers without Web Locks or durable storage. */
async function reserveJournal(ownerId: string, projectId: string, designId: string, signal: AbortSignal) {
  const prefix = journalPrefix(ownerId, projectId, designId);
  try {
    if (!navigator.locks) return;
    const keys = Object.keys(localStorage).filter(key => key.startsWith(prefix));
    // The per-tab store can be unavailable even while durable storage and
    // Web Locks work. A pointer is only a hint about which lock to try first.
    let pointer: string | null = null;
    try { pointer = sessionStorage.getItem(prefix); } catch { /* Use the durable entries. */ }
    const fallback = pointer?.startsWith("session:") ?? false;
    const own = fallback ? pointer!.slice("session:".length) : pointer;
    if (own?.startsWith(prefix)) keys.unshift(own);
    const claimed: string[] = [];
    // Two tabs may both have closed while offline. Recover every abandoned
    // journal in this visit, so a conflict in one can't hide another.
    const fresh = prefix + crypto.randomUUID();
    for (const key of new Set([...keys, fresh])) {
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
    // Reserve a spare in case none of the old journals can be read safely.
    if (claimed.pop() !== fresh) return;
    const [key = fresh, ...others] = claimed;
    return { prefix, key, others, fresh, useSession: !pointer || (fallback && own === key), fallback };
  } catch { /* Session-only fallback. */ }
}

/** Per-tab hand edits only. Never persist the complete design,
 * component HTML, original source, props, access token or install credentials.
 * The authorized page and its part table always come from the server. */
export function ownerDraft(
  ownerId: string, projectId: string, designId: string, warn: (warning?: DraftWarning) => void,
): ChatDraft<EditorDoc> & {
  reserve(signal: AbortSignal): Promise<void>;
  /** Every part the backups change. Restoring one needs to know it is still in the code. */
  parts(): PartId[];
  confirmRecovery(doc: EditorDoc, revision: number, choose: () => Promise<boolean>): Promise<void>;
  atRisk(): boolean;
} {
  let journal: Awaited<ReturnType<typeof reserveJournal>>;
  let browserTab = false;
  // An inherited save ID can identify the request to protect against. It
  // cannot authorize reversing a write that landed since the page was read.
  let protectionOnly: string | undefined;
  const receipt = (id?: string) => id === protectionOnly ? undefined : id;
  const key = "studio:pending:" + JSON.stringify([ownerId, projectId, designId]);
  let previous: Pending[] = [];
  let last: string | null = null;
  let localWrite: string | undefined;
  let blocked = false;
  let failed = false;
  let protectedCopy = true;
  const damaged: string[] = [];
  let damagedSession = false;
  function copyable(values: Pending[]) {
    return [...(values.length ? [JSON.stringify(values, null, 2)] : []), ...damaged].join("\n");
  }
  function report() {
    warn(previous.length || damaged.length ? {
      message: choice === "saved" ? "You opened the saved version. You can copy the unsaved values here." :
        "Some edits couldn’t be restored. You can copy their unsaved values here.",
      pending: copyable(previous),
    } : undefined);
  }
  function failedBackup(values = previous) {
    warn({ message: unavailable, unavailable: true, ...((values.length || damaged.length) && { pending: copyable(values) }) });
  }
  function writeSession(value: string | null, durable: boolean) {
    if (damagedSession) return;
    if (!value) {
      sessionStorage.removeItem(key);
      if (journal) sessionStorage.removeItem(journal.prefix);
      return;
    }
    sessionStorage.setItem(key, value);
    if (journal) sessionStorage.setItem(journal.prefix, (durable ? "" : "session:") + journal.key);
  }
  // A full tab store must neither veto a durable write nor keep an older
  // session-only value that could replay after another tab consumes it.
  function mirror(value: string | null) {
    try { writeSession(value, true); }
    catch {
      try { writeSession(null, true); } catch { /* Site data is disabled. */ }
    }
  }
  function persist(next: string | null, saved: Pending[]) {
    if (!failed && next === last && !journal?.others.length) return;
    try {
      if (journal) {
        // Only stamp Studio's own edits. Keep imported review-only values
        // byte-for-byte, and never rely on them as a supersession receipt.
        const write = next && saved.at(-1)?.before ? crypto.randomUUID() : undefined;
        if (next) localStorage.setItem(journal.key, write ? stamped(saved, write) : next);
        else localStorage.removeItem(journal.key);
        localWrite = write;
        mirror(next);
        for (const other of journal.others) localStorage.removeItem(other);
        journal.others = [];
      } else writeSession(next, false);
      last = next;
      failed = false;
      protectedCopy = !next || !!journal;
      if (next && !journal && typeof window !== "undefined") failedBackup(saved);
      else report();
    } catch {
      if (journal) {
        try { writeSession(next && localWrite ? stamped(saved, localWrite) : next, false); }
        catch { /* Show the values below. */ }
      }
      failed = true;
      protectedCopy = !next;
      failedBackup(saved);
    }
  }
  function readBackups() {
    const copies = new Map<string, Pending[]>();
    let session: string | null = null;
    let replaces: string | undefined;
    try {
      // Only a session-only fallback can supersede a durable entry. A
      // duplicate tab or a tab returning after Back may have a stale mirror.
      if (!journal) session = sessionStorage.getItem(key);
      else if (journal.useSession) {
        try { session = sessionStorage.getItem(key); } catch { /* Use the durable entries. */ }
      }
      if (session) {
        try {
          const items = readPending(session);
          replaces = takeStamp(items);
          copies.set(session, items);
        }
        catch {
          if (!journal) throw new Error();
          damaged.push(session);
          damagedSession = true;
          session = null;
        }
      }
      if (journal) {
        const writable: string[] = [];
        for (const name of [journal.key, ...journal.others]) {
          const value = localStorage.getItem(name);
          if (value) {
            let items: Pending[];
            try { items = readPending(value); }
            catch {
              // Keep damaged bytes in place without disabling recovery
              // of a different tab's edits or blocking new backups.
              damaged.push(value);
              continue;
            }
            const write = takeStamp(items);
            if (!writable.length) localWrite = write;
            if (session) {
              // A duplicated tab can inherit a fallback and load only after
              // the original tab has saved a different, newer durable edit.
              const inherited = copies.get(session)!;
              if (same(items, inherited)) {
                copies.delete(session);
                session = null;
              } else if (journal.fallback && name === journal.key) {
                if (replaces && replaces === write) {
                  writable.push(name);
                  continue;
                }
                copies.set(session, inherited.map(entry => ({ ...entry, unmatched: true })));
              }
            }
            copies.set(value, items);
          }
          writable.push(name);
        }
        journal.key = writable.shift() ?? journal.fresh;
        journal.others = writable;
      }
    } catch {
      // A storage error can leave several old journals unread. Closing
      // this tab must not treat an empty screen as their acknowledgement.
      blocked = true;
      if (session) damaged.push(session);
      failedBackup();
      return;
    }
    return { session, copies };
  }
  let collected: ReturnType<typeof readBackups>;
  let choice: "restore" | "saved" | undefined;
  return {
    atRisk: () => !protectedCopy && !projectRemoved(ownerId, projectId),
    async reserve(signal) {
      // The browser reserves its tab before loading, even without Web Locks.
      browserTab = true;
      journal = await reserveJournal(ownerId, projectId, designId, signal);
    },
    parts() {
      if (projectRemoved(ownerId, projectId)) return [];
      collected ??= readBackups();
      return partsNamed([...collected?.copies.values() ?? []]);
    },
    async confirmRecovery(doc, revision, choose) {
      // Duplicating a tab copies its temporary edits, even a preview the
      // original later cancels without changing the saved revision. Ask
      // only where neither the server nor a durable copy settles the choice.
      if (projectRemoved(ownerId, projectId) || (journal && !journal.useSession)) return;
      collected ??= readBackups();
      if (!collected?.session) return;
      const entries = collected.copies.get(collected.session);
      try {
        const current = fields(doc);
        if (!entries?.some(item => !item.unmatched && item.commit === doc.source.commit &&
          (item.revision ?? 1) === revision && diff(current, patch(current, item.steps)).length)) return;
      } catch { return; } // restore reports an unreadable backup.
      protectedCopy = false;
      choice = await choose() ? "restore" : "saved";
    },
    restore(doc, sourceRevision = 1, pending, current) {
      if (projectRemoved(ownerId, projectId)) return doc;
      const backup = collected ?? (!blocked ? readBackups() : undefined);
      collected = undefined;
      if (!backup) return doc;
      const { session, copies } = backup;
      const raw = copies.keys().next().value;
      if (!raw) {
        if (journal) mirror(null);
        if (damaged.length) report();
        return doc;
      }
      try {
        const saved = [...copies.values()].flat();
        const temporary = browserTab && session ? copies.get(session) : undefined;
        const matches = (item: Pending) => item.commit === doc.source.commit && !item.unmatched &&
          Number.isSafeInteger(item.revision ?? 1) && (item.revision ?? 1) >= sourceRevision &&
          (!current || (item.revision ?? 1) <= current.revision);
        previous = saved.filter(item => !matches(item));
        let local = doc, recovered = false;
        let outstanding = fields(doc);
        let sends = 0, saveId: string | undefined;
        for (const entry of saved.filter(matches)) {
          // A duplicate may have a temporary copy from before a later Undo.
          // Don't apply uncertain changes. Keep the actual field history so
          // a save still in flight can't undo the owner's return to baseline.
          // An explicit choice of the saved version applies to every
          // abandoned tab, including any independently backed-up edits.
          const inherited = temporary?.includes(entry);
          const review = choice === "saved" || (inherited && current && current.revision > (entry.revision ?? 1));
          const history = current?.hand ?? (current ? [{ path: [], revision: current.revision }] : []);
          const next = replay(local, doc, entry, history, review);
          if (next) {
            local = next.doc;
            recovered = true;
            if (next.rejected) previous.push(next.rejected);
            if (next.waiting?.length) {
              outstanding = patch(outstanding, next.waiting);
              saveId = ++sends === 1 ? entry.saveId : undefined;
              // Undo can leave no visible edits to offer for recovery. In
              // that case the copied tab never confirmed this save either.
              if (review || (inherited && choice !== "restore")) protectionOnly = entry.saveId;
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
        if (copies.size > 1 || journal?.others.length || (recovered && !diff(fields(doc), fields(local)).length)) {
          last = raw;
          this.save(doc, local, current?.revision ?? sourceRevision, sent, saveId);
        } else if (journal && session) {
          // A previous durable write failed. Retry even if no new edit has
          // arrived so closing the tab can be safe again.
          persist(JSON.stringify(saved), saved);
        } else {
          last = JSON.stringify(saved);
          if (journal) mirror(last);
          else if (typeof window !== "undefined") {
            protectedCopy = false;
            failedBackup(saved);
          }
        }
        return local;
      } catch {
        blocked = true;
        warn({ message: "This backup couldn’t be read. Copy the unsaved values and keep this tab open until new work saves.", unavailable: true, pending: [...copies.keys(), ...damaged].join("\n") });
        return doc;
      }
    },
    reconcile(server, current, { base, revision, sent, saveId, hand }) {
      const entry = pendingEdit(base, current, revision, sent, receipt(saveId));
      const next = replay(server, server, entry, hand);
      if (!next) previous.push({ ...entry, unmatched: true });
      else if (next.rejected) previous.push(next.rejected);
      if (blocked) failedBackup();
      return next?.doc ?? server;
    },
    save(base, current, revision, sent, saveId) {
      if (projectRemoved(ownerId, projectId)) return;
      const entry = pendingEdit(base, current, revision, sent, receipt(saveId));
      const saved = entry.steps.length || entry.after?.length ? [...previous, entry] : previous;
      // A failure reading a previous journal blocks writes, but it does not
      // mean there is a new unsaved change until the person edits.
      if (blocked) {
        protectedCopy = !saved.length;
        return;
      }
      const next = saved.length ? JSON.stringify(saved) : null;
      persist(next, saved);
    },
  };
}

/** Storage is untrusted. Never patch source or part metadata. */
function readPending(raw: string): Pending[] {
  const items: Pending[] = JSON.parse(raw);
  if (!Array.isArray(items)) throw new Error();
  for (const entry of items) {
    if (!Array.isArray(entry.steps) || ![entry.steps, entry.before, entry.sending, entry.after].every(list =>
      list === undefined || (Array.isArray(list) && list.every(step => Array.isArray(step.path) &&
        step.path.every((part: unknown) => typeof part === "string") &&
        ["variants", "active", "captures", "groups", "suggested"].includes(step.path[0]))))) throw new Error();
  }
  return items;
}

function replay(doc: EditorDoc, server: EditorDoc, entry: Pending, history: HandHistory, review = false):
  { doc: EditorDoc; waiting?: Step[]; rejected?: Pending } | undefined {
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
  // Undo can fence off a lost request with its original save ID, leaving the
  // field unchanged. Trust that ID only for fields still carrying the sent
  // value. A single history path can cover several independent fields.
  const newer = history.filter(hand => hand.revision > (entry.revision ?? 1));
  const confirmed = (step: Step, hand: HandHistory[number]) =>
    entry.saveId && hand.saveId === entry.saveId &&
    landed.some(saved => saved.path.length <= step.path.length && touches(saved.path, step.path));
  const requested = [...entry.steps, ...undo];
  const conflicts = diff(current, patch(current, requested)).filter(step =>
    review || changed.some(other => touches(step.path, other.path)) ||
    newer.some(hand => touches(step.path, hand.path) && !confirmed(step, hand)));
  const blocked = (step: Step) => conflicts.some(other => touches(step.path, other.path));
  const allowed = (step: Step) => !blocked(step);
  // Protect an explicit Undo that already matches the server, even when
  // the rest of the draft needs review. This never writes the undone value.
  const undone = (step: Step) => undo.some(back => touches(step.path, back.path));
  const waiting = sent.filter(step => allowed(step) && !landed.includes(step) &&
    (!review || undone(step)) && !newer.some(hand => touches(step.path, hand.path)));
  // Keep version creation, selection, groups and ordering atomic. Independent
  // element values from the same journal can still be recovered one by one.
  if (conflicts.length && requested.some(({ path }) => path[2] !== "edits" || !["style", "text"].includes(path[4]))) {
    return { doc, waiting: waiting.filter(undone), rejected: { ...entry, unmatched: true } };
  }
  const safe = steps.filter(allowed);
  const edits = patch(current, safe);
  const checked = parseDoc({ ...doc, ...edits });
  // Parsing can silently drop groups with missing or incompatible parts.
  if (checked && hasEditTargets(checked, safe) &&
      same(edits.groups ?? {}, checked.groups ?? {}) && same(edits.suggested ?? {}, checked.suggested ?? {}))
    return {
      doc: diff(current, fields(checked)).length ? { ...checked, source: doc.source, parts: doc.parts } : doc,
      waiting,
      rejected: conflicts.length ? { ...entry, unmatched: true, steps: entry.steps.filter(blocked),
        before: entry.before?.filter(blocked), sending: entry.sending?.filter(blocked), after: entry.after?.filter(blocked) } : undefined,
    };
}
