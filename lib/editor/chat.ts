import { diff, patch, reach, touches, type Json, type Step } from "./patch";
import { HAND_CHANGED, SOURCE_CHANGED, TARGET_CHANGED, type EditorHost, type EditorRemote, type EditorSelection, type HandHistory } from "./host";

/**
 * Holds one design for an editor that runs inside a conversation. The screen
 * always changes first. Saving, retrying and picking up the agent's edits
 * happen here, one request at a time.
 */
export type SyncReply = { revision: number; sourceRevision?: number; doc?: Json; note?: string; hand?: string[][]; confirmed?: string[][] };
export type ChatLink = {
  sync(args: { revision: number; steps?: Step[]; saveId?: string; selection?: EditorSelection | null; fence?: string[][] }): Promise<SyncReply>;
  /** What the agent should know the next time the person writes. */
  tell(text: string): void;
  ask(text: string): Promise<boolean>;
};
export type ChatDocument<Doc> = {
  designId: string;
  title: string;
  /** What is shared, and how to bring back what stays on this device. */
  strip(doc: Doc): Doc;
  fill(doc: Doc, mine?: Doc): Doc;
  changes(doc: Doc): string[];
  property(path: string[]): string[];
  /** A removed version can't acknowledge edits to one of its elements. */
  hasEditTargets?(doc: Doc, steps: Step[]): boolean;
};
export type ChatStatus = "saved" | "saving" | "offline" | "conflict";
export type ChatDraft<Doc> = {
  restore(doc: Doc, sourceRevision?: number, pending?: (sent: Doc, saveId?: string) => void,
    current?: { revision: number; hand?: HandHistory }): Doc;
  save(base: Doc, current: Doc, revision?: number, sent?: Doc, saveId?: string): void;
  /** Resolve a late or lost save as on reload, including partial acknowledgments. */
  reconcile?(server: Doc, current: Doc, pending: { base: Doc; revision: number; sent: Doc; saveId?: string; hand: HandHistory }): Doc;
};
export type ChatHost<Doc> = EditorHost<Doc> & {
  /** What is on screen. Cards outside the editor use it. */
  current(): Doc | undefined;
  /** A selection alone does not require saving before leaving the screen. */
  hasUnsavedEdits(): boolean;
  /** Remember typed values locally. Pointer gestures stay in memory until release. */
  preview(doc?: Doc): void;
  /** Include an in-progress gesture when checking whether it is safe to leave. */
  flushDraft(): void;
  retry(): Promise<void>;
  onStatus(listen: (status: ChatStatus) => void): () => void;
  /** Saves this and gives the revision it is saved in. Throws when it can't be saved now. */
  settle(doc: Doc): Promise<number>;
  /** Starts from what the server has now, for when it has read the code again. */
  restart(doc: Doc, revision: number, sourceRevision?: number, hand?: HandHistory): void;
  /** Something the agent should know from now on, such as that the change was written. */
  mention(line: string): void;
  /** Someone is here, so look for changes often. */
  wake(): void;
  close(): void;
};

// Fast while an agent is likely to answer, slower while the person edits, slowest when nobody is here.
const ANSWER = 1_500, EDITING = 4_000, IDLE = 15_000;
const MAX_SYNC_STEPS = 400; // designRequest and app_sync_design
const same = (a: unknown, b: unknown) => !diff(a as Json, b as Json).length;

/** Reset and Undo can each change hundreds of properties. Send edits on
 * existing versions first, keeping creation, selection and ordering together. */
function syncBatch(waiting: Step[]) {
  if (waiting.length <= MAX_SYNC_STEPS) return waiting;
  const edits = waiting.filter(({ path }) => (path[0] === "variants" || path[0] === "captures") &&
    path[2] === "edits" && (path[4] === "style" || path[4] === "text"));
  if (!edits.length) return waiting;
  if (edits.length <= MAX_SYNC_STEPS) return edits;
  // Keep the leaves of a compound style value together across requests.
  const field = edits[MAX_SYNC_STEPS].path.slice(0, 6);
  const end = edits.findIndex(step => touches(field, step.path));
  return edits.slice(0, end || MAX_SYNC_STEPS);
}

export function chatHost<Doc>(
  { link, document: kind, start, dark, draft }: {
    link: ChatLink; document: ChatDocument<Doc>; start?: { doc: Doc; revision: number }; dark?: () => boolean;
    draft?: ChatDraft<Doc>;
  },
): ChatHost<Doc> {
  // `base` is the last version the server and this panel agreed on. `mine` is on screen.
  let revision = start?.revision ?? 0;
  let base = start && kind.strip(start.doc);
  let mine = start && kind.fill(start.doc);
  let live: Doc | undefined;
  let unconfirmed: Doc | undefined;
  let saveId: string | undefined;
  let deferredSave = false;
  let selection: EditorSelection | null = null;
  let selectionSent = true;
  let held: EditorRemote<Doc> | undefined;
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let telling: ReturnType<typeof setTimeout> | undefined;
  let told = "";
  let mentioned = "";
  let starts = 0;
  let awake = Date.now();
  let asked = Date.now();
  let failures = 0;
  let closed = false;
  const pointers = new Set<number>();
  let resume: (() => void) | undefined;
  let deferredTell = false;
  let status: ChatStatus = "saved";
  let conflict = SOURCE_CHANGED;
  let seen = new Set(base ? kind.changes(base) : []);
  const remotes = new Set<(update: EditorRemote<Doc>) => void>();
  const statuses = new Set<(status: ChatStatus) => void>();
  const setStatus = (next: ChatStatus) => {
    if (next === status) return;
    status = next;
    for (const listen of statuses) listen(next);
  };
  const steps = () => (base && mine ? diff(base as Json, kind.strip(mine) as Json) : []);
  const pending = () => !selectionSent || !!unconfirmed || steps().length > 0;
  function backup(leaving = false) {
    if (!draft || !base || !mine || closed) return;
    if (!leaving && pointers.size) { deferredSave = true; return; }
    deferredSave = false;
    draft.save(base, kind.strip(live ?? mine), revision, unconfirmed, saveId);
  }
  const leavePage = () => backup(true);

  function plan(delay?: number) {
    clearTimeout(timer);
    if (closed || held || pointers.size || status === "conflict") return;
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    if (hidden && !pending()) return;
    const wait = failures ? Math.min(30_000, 1_000 * 2 ** failures) : Date.now() - asked < 120_000 ? ANSWER : Date.now() - awake < 600_000 ? EDITING : IDLE;
    timer = setTimeout(() => void sync(), failures ? Math.max(delay ?? 0, wait) : (delay ?? wait));
  }

  function sync(): Promise<void> {
    if (closed || held || pointers.size || status === "conflict") return Promise.resolve();
    return (running ??= round().finally(() => { running = undefined; plan(pending() ? 0 : undefined); }));
  }

  async function round() {
    const from = starts;
    const waiting = steps();
    // If Undo overtook a request whose reply was lost, find out which
    // baseline actually landed before sending the next edit.
    const batch = syncBatch(waiting);
    // Compare the batch going over the wire, not the whole design. A
    // pending second batch does not mean the first one was undone.
    const candidate = batch.length < waiting.length && base ? patch(base, batch) : mine && kind.strip(mine);
    const checking = unconfirmed && !same(unconfirmed, candidate);
    const change = checking ? [] : batch;
    let sent = checking ? base : candidate;
    // A timed-out save may still be in flight. Before accepting a read as
    // final, protect the affected fields against that older write.
    const delayed = checking ? diff(base as Json, unconfirmed as Json) : [];
    const fence = delayed.length <= MAX_SYNC_STEPS ? delayed.map(step => step.path)
      : [...new Set(delayed.map(step => step.path[0]))].map(group => [group]);
    if (change.length && draft) {
      saveId ??= crypto.randomUUID();
      unconfirmed = sent;
      backup();
    }
    const pick = selectionSent ? undefined : { selection };
    if (change.length || checking) setStatus(failures ? "offline" : "saving");
    selectionSent = true;
    let reply: SyncReply;
    try {
      reply = await link.sync({ revision, ...(change.length ? { steps: change } : {}), ...(saveId && { saveId }), ...(fence.length && { fence }), ...pick });
      if (reply.doc !== undefined) reply = { ...reply, doc: kind.strip(reply.doc as Doc) as Json };
    } catch (error) {
      if (closed || from !== starts) return;
      if (error instanceof Error && [SOURCE_CHANGED, HAND_CHANGED, TARGET_CHANGED].includes(error.message)) {
        conflict = error.message;
        setStatus("conflict");
        return;
      }
      if (pick) selectionSent = false;
      failures = Math.min(failures + 1, 5);
      // One dropped request is normal. Say so only when work is waiting or it happens again.
      if (change.length || checking || failures > 1) setStatus("offline");
      return;
    }
    // A reply already in flight can contain agent edits. Applying one calls
    // finish() in the editor, so wait for the local gesture to finish first.
    if (pointers.size && !closed) await new Promise<void>(done => { resume = done; });
    if (closed || from !== starts) return;
    failures = 0;
    // A read can be in flight while an edit is made on the old page. Never
    // promote it to a write against a newer element that reused the part ID.
    const rebuilt = (reply.sourceRevision ?? 0) > revision;
    if (rebuilt && steps().length) {
      setStatus("conflict");
      return;
    }
    // Another tab can have set exactly what we sent. Even a successful
    // reply with an identical document can't authorize an Undo queued
    // before we saw that edit. A retry can prove which fields are ours.
    const confirmed = saveId && reply.confirmed ? new Set(reply.confirmed.map(path => JSON.stringify(path))) : undefined;
    const others = reply.hand?.filter(path => !confirmed?.has(JSON.stringify(path)));
    const crossedHand = !!others?.length && (!!live || (!!mine && !!sent && !same(kind.strip(mine), sent)));
    const recovery = (checking || crossedHand) && base && unconfirmed && reply.doc && reply.hand?.length ? {
      base, revision, sent: unconfirmed, saveId,
      hand: reply.hand.map(path => ({ path, revision: reply.revision,
        saveId: confirmed?.has(JSON.stringify(path)) ? saveId : undefined })),
    } : undefined;
    if (reply.doc && (change.length || checking)) {
      // patch() skips a missing list item. An unchanged document alone is
      // not proof that the previous write landed on the intended version.
      const applied = checking ? patch(reply.doc, delayed) : reply.doc;
      if (kind.hasEditTargets && !kind.hasEditTargets(applied as Doc, checking ? delayed : change)) {
        conflict = TARGET_CHANGED;
        backup();
        setStatus("conflict");
        return;
      }
      if (recovery && !draft?.reconcile && recovery.hand.some(hand =>
        (!saveId || hand.saveId !== saveId) && delayed.some(step => touches(hand.path, step.path)))) {
        conflict = HAND_CHANGED;
        backup();
        setStatus("conflict");
        return;
      }
      if (checking && same(reply.doc, applied)) sent = unconfirmed;
    }
    const reconcile = recovery && draft?.reconcile;
    if (!reconcile) { unconfirmed = undefined; saveId = undefined; }
    if (reply.doc === undefined || (!reconcile && !crossedHand && sent && same(reply.doc, sent))) {
      revision = reply.revision;
      base = sent;
      if (change.length || checking) backup();
      if (!steps().length) setStatus("saved");
      if (change.length || pick) tell();
      return;
    }
    const theirs = reply.doc as Doc;
    if (!mine || !sent) {
      revision = reply.revision;
      base = theirs;
      mine = kind.fill(theirs);
      seen = new Set(kind.changes(theirs));
      return;
    }
    awake = asked = Date.now();
    // The agent hasn't heard about hand edits that crossed paths with its own.
    const before = new Set(base ? kind.changes(base) : []);
    const crossed = new Set(change.length ? kind.changes(sent).filter((line) => !before.has(line)) : []);
    held = {
      note: reply.note ?? "Updated",
      onto(now) {
        // Whatever the person did after this request left stays on top.
        const screen = kind.strip(now) as Json;
        if (rebuilt && !same(screen, sent)) {
          held = undefined;
          mine = now;
          backup();
          setStatus("conflict");
          return now;
        }
        const hand = diff(sent as Json, screen).flatMap((step) => reach(sent as Json, step)).map(kind.property);
        const remote = diff(sent as Json, theirs as Json);
        // Without a journal, leave a conflicting gesture on screen instead
        // of silently promoting it to a write against the newer revision.
        if (!reconcile && hand.length && others?.length && diff(screen, theirs as Json).some(({ path }) =>
          hand.some(local => touches(local, path)) && others.some(other => touches(other, path)))) {
          held = undefined;
          mine = now;
          backup();
          conflict = HAND_CHANGED;
          setStatus("conflict");
          return now;
        }
        const incoming = remote.filter((step) =>
          !reach(sent as Json, step).map(kind.property).some((path) => hand.some((mine) => touches(mine, path))));
        const next = reconcile && recovery ? reconcile(kind.fill(theirs), screen as Doc, recovery) : patch(screen, incoming) as Doc;
        revision = reply.revision;
        base = theirs;
        mine = kind.fill(next, now);
        held = undefined;
        if (reconcile) { unconfirmed = undefined; saveId = undefined; backup(); }
        seen = new Set(kind.changes(theirs).filter((line) => !crossed.has(line)));
        setStatus(steps().length ? "saving" : "saved");
        tell();
        plan(pending() ? 0 : undefined);
        return mine;
      },
    };
    for (const listen of remotes) listen(held);
  }

  function tell() {
    clearTimeout(telling);
    telling = setTimeout(() => {
      if (!base || closed) return;
      if (pointers.size) { deferredTell = true; return; }
      const all = kind.changes(base);
      const fresh = all.filter((line) => !seen.has(line));
      const text = [
        `The person has “${kind.title}” open in Studio (designId ${kind.designId}, revision ${revision}).`,
        selection ? `Selected: ${selection.label} (part ${selection.id}).` : "Nothing is selected.",
        fresh.length ? `Changed by hand since your last edit:\n${fresh.map((line) => `- ${line}`).join("\n")}` : "No new hand edits.",
        ...(all.length > fresh.length ? [`Changed earlier:\n${all.filter((line) => seen.has(line)).map((line) => `- ${line}`).join("\n")}`] : []),
        ...(mentioned ? [mentioned] : []),
        "To change this design in place, call edit_open_design with this designId and revision. Keep their hand edits unless they ask otherwise.",
      ].join("\n");
      if (text === told) return;
      told = text;
      link.tell(text);
    }, 500);
  }

  const onVisible = () => {
    if (document.visibilityState === "visible") { awake = asked = Date.now(); plan(0); }
    // On mobile this can be the last event the tab ever receives.
    else leavePage();
  };
  const wake = () => { const away = Date.now() - awake; awake = Date.now(); if (away > 600_000) plan(0); };
  // Nothing is sent or received while a finger or button is down.
  const press = (event: PointerEvent) => { pointers.add(event.pointerId); wake(); clearTimeout(timer); };
  const lift = (event?: PointerEvent) => {
    if (!pointers.size) return;
    if (event) pointers.delete(event.pointerId);
    else pointers.clear();
    if (pointers.size) return;
    // Run after pointerup and lostpointercapture have committed the final value.
    if (resume) setTimeout(() => {
      if (!pointers.size) { resume?.(); resume = undefined; }
    }, 0);
    if (deferredTell) { deferredTell = false; tell(); }
    if (deferredSave) setTimeout(() => { if (deferredSave) backup(); }, 0);
    plan(pending() ? 0 : undefined);
  };
  const hover = (event: PointerEvent) => { if (!event.buttons) lift(event); };
  // Focus leaving the panel usually means someone is writing to their agent.
  const leave = () => { lift(); awake = asked = Date.now(); plan(); };
  const events: [string, (event: never) => void][] = [
    ["pointerdown", press], ["pointerup", lift], ["pointercancel", lift], ["pointermove", hover], ["blur", leave], ["focus", wake],
  ];
  if (typeof document !== "undefined") {
    if (draft) window.addEventListener("pagehide", leavePage);
    document.addEventListener("visibilitychange", onVisible);
    for (const [name, on] of events) window.addEventListener(name, on as EventListener, true);
  }
  if (start) plan();

  return {
    kind: "chat",
    designId: kind.designId,
    async load() {
      for (let attempt = 0; !mine; attempt++) {
        await sync();
        if (!mine && attempt >= 3) throw new Error("Couldn’t load the design.");
        if (!mine) await new Promise((done) => setTimeout(done, 400 * 2 ** attempt));
      }
      return { doc: mine, revision, dark: dark?.() ?? false };
    },
    current: () => mine,
    hasUnsavedEdits: () => !!unconfirmed || !!steps().length || (!!live && !same(base, kind.strip(live))),
    flushDraft: leavePage,
    preview(doc) {
      live = doc;
      // Enter and blur can both be skipped when a tab closes. No network
      // request, and backup() defers writes while a pointer is down.
      backup();
    },
    retry: sync,
    commit(doc) {
      live = undefined;
      mine = doc;
      backup();
      if (status === "conflict") return;
      if (!unconfirmed && !steps().length) {
        if (!running && !failures) setStatus("saved");
        return;
      }
      awake = Date.now();
      setStatus(failures ? "offline" : "saving");
      plan(0);
    },
    onRemote(listen) {
      remotes.add(listen);
      if (held) listen(held);
      return () => remotes.delete(listen);
    },
    onStatus(listen) {
      statuses.add(listen);
      listen(status);
      return () => statuses.delete(listen);
    },
    select(next) {
      if (same(next, selection)) return;
      selection = next;
      selectionSent = false;
      // Clicking around quickly should save once.
      plan(400);
    },
    ask: (text) => { asked = Date.now(); return pointers.size ? Promise.resolve(false) : link.ask(text); },
    async keep(doc) {
      mine = doc;
      await sync();
    },
    async settle(doc) {
      if (pointers.size) throw new Error("Finish the drag before keeping.");
      mine = doc;
      // A save that is already on its way may not have this in it.
      for (let i = 0; i < 4 && (i === 0 || pending() || held); i++) {
        await sync();
        if (status === "conflict") throw new Error(conflict);
        if (failures) break;
      }
      if (pending() || held || failures) throw new Error("This isn’t saved yet. Try again in a moment.");
      return revision;
    },
    restart(doc, at, sourceRevision, hand) {
      if (closed) return;
      // Only a freshly authorized load may restore tab data. A later reopen
      // keeps any edits that arrived while its build was running.
      const local = mine ? steps() : undefined;
      if (local?.length && (sourceRevision ?? 0) > revision) {
        setStatus("conflict");
        throw new Error(SOURCE_CHANGED);
      }
      starts++;
      unconfirmed = undefined;
      saveId = undefined;
      revision = at;
      base = kind.strip(doc);
      const next = local ? (local.length ? patch(doc, local) : doc)
        : draft?.restore(doc, sourceRevision, (sent, id) => { unconfirmed = kind.strip(sent); saveId = id; }, { revision: at, hand }) ?? doc;
      mine = kind.fill(next, mine);
      held = undefined;
      seen = new Set(kind.changes(base));
      failures = 0;
      const dirty = !!unconfirmed || steps().length > 0;
      setStatus(dirty ? "saving" : "saved");
      tell();
      plan(dirty ? 0 : undefined);
    },
    mention(line) { mentioned = line; tell(); },
    saved: () => status === "conflict" ? conflict : status === "offline" ? "Not saved yet. Studio keeps trying." :
      status === "saving" ? "Saving to your Studio project…" : "Work is saved to your Studio project.",
    wake,
    close() {
      leavePage();
      closed = true;
      resume?.();
      resume = undefined;
      clearTimeout(timer);
      clearTimeout(telling);
      if (typeof document === "undefined") return;
      window.removeEventListener("pagehide", leavePage);
      document.removeEventListener("visibilitychange", onVisible);
      for (const [name, on] of events) window.removeEventListener(name, on as EventListener, true);
    },
  };
}
