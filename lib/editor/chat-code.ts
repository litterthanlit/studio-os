// The editor's host for a real component. Only a local panel gets a key to Keep, Approve and Write.
// A hosted panel hands off to the signed-in, review-only browser.
import type { ChatHost } from "./chat";
import type { Learn } from "./cloud/known";
import type { EditorDoc } from "./document";
import type { EditorLoad, HandHistory } from "./host";
import type { CodeHost } from "./local";
import type { Entry, Reach } from "./reach";
import type { DrawnPlace } from "./session";
import type { Kept } from "./source/change";
import { bring, unpack, type Done, type LaterReply, type PagePiece, type Written } from "./workshop";

type Built = { html: string; page: string; commit?: string | null };
type First = PagePiece & { doc: EditorDoc; revision: number; sourceRevision?: number; handHistory?: HandHistory; note?: string };
export type ChatCodeHost = Omit<ChatHost<EditorDoc>, "keep" | "load"> & CodeHost & {
  continueInStudio?(doc: EditorDoc): Promise<void>;
};

export function chatCodeHost(
  host: ChatHost<EditorDoc>,
  call: (tool: "app_load_design" | "app_keep_design", args: Record<string, unknown>) => Promise<object>,
  destination: { key: string } | { openStudio(): Promise<void> } | { reviewOnly: true; around?: (action: "reach" | "draw", args: object) => Promise<object> },
  /** Given for a hosted design. A big app's page starts with some of its code, and asks for the rest. */
  learn?: Learn,
): ChatCodeHost {
  const whole = async (first: PagePiece) => {
    const pieces = [first.text];
    for (let at = first.next; at !== undefined;) {
      const piece = await call("app_load_design", { page: first.page, at }) as PagePiece;
      pieces.push(piece.text);
      at = piece.next;
    }
    return unpack(pieces);
  };
  // On GitHub a commit says which code it is. A folder on a computer changes without one.
  const codeOf = ({ source }: EditorDoc) => JSON.stringify(learn ? source.commit : [source.commit, source.files]);
  let drawn = "";
  /** The design's own page, and the last one built with a change in it. Only the first is the code of a commit. */
  let own: Built | undefined;
  let changed: Built | undefined;
  const open = async (again: boolean, without?: string) => {
    const choice = without && !("openStudio" in destination)
      ? { without, ...("key" in destination ? { key: destination.key } : {}) } : {};
    const reply = await call("app_load_design", again ? { again, ...choice } : {});
    if ("conflict" in reply) throw Object.assign(new Error("Review unmatched edits."), { conflict: reply.conflict });
    const first = reply as First;
    const html = await whole(first);
    own = { html, page: first.page, commit: first.doc.source.commit };
    // A newer page is not a newer document. What the person did while it loaded stays, and saves as usual.
    if (again || !drawn) host.restart(first.doc, first.revision, first.sourceRevision, first.handHistory);
    drawn = codeOf(first.doc);
    return { html, note: first.note };
  };
  let opened: ReturnType<typeof open> | undefined;
  const shared = {
    ...host,
    stale: () => drawn !== "" && codeOf(host.current()!) !== drawn,
    ...(learn && { async later(html: string, names: string[]) {
      const from = own?.html === html ? own : changed?.html === html ? changed : undefined;
      // A page that is being replaced asks for nothing that matters.
      if (!from) return new Promise<string[]>(() => {});
      const code = await bring(names, (left) => call("app_load_design", { page: from.page, later: left }) as Promise<LaterReply>);
      if (from.commit !== undefined) for (const it of code) learn(from.commit, it);
      return code.map(({ script }) => script);
    } }),
    async load(again: boolean | "page" = false, without?: string): Promise<EditorLoad<EditorDoc>> {
      // Edits that are still on their way belong on the code as it is now.
      if (again === true) await host.settle(host.current()!);
      if (again || !opened) {
        opened = open(again === true, without);
        opened.catch(() => { opened = undefined; });
      }
      const opening = opened;
      const { html, note } = await opening;
      // The card and the editor share one page. Only the first of them has something to say about it.
      if (opened === opening) opened = Promise.resolve({ html, note: undefined });
      return { ...await host.load(), html, ...(note ? { note } : {}) };
    },
  };
  if ("openStudio" in destination) return {
    ...shared,
    async continueInStudio(doc) {
      await host.settle(doc);
      await destination.openStudio();
    },
    async keep() { return { ok: false, why: "Keep this change in Studio." }; },
  };
  const review: ChatCodeHost = {
    ...shared,
    async keep(doc, lost = []): Promise<Kept> {
      const revision = await host.settle(doc);
      if (host.current() !== doc) throw new Error("The design changed while saving. Review your edits and try Keep again.");
      const { kept, ...page } = await call("app_keep_design", {
        ...("key" in destination ? { key: destination.key, step: "keep" } : {}),
        revision, lost,
      }) as { kept: Kept } & Partial<PagePiece>;
      if (!kept.ok || !page.page) return kept;
      const html = await whole(page as PagePiece);
      changed = { html, page: page.page };
      return { ...kept, html };
    },
  };
  const elsewhere = (ask: (action: "reach" | "draw", args: object) => Promise<object>) => ({
    reach: async (parts: string[]) => await ask("reach", { parts }) as Reach,
    draw: async (places: Entry[], change?: string) => {
      const { drawn } = await ask("draw", { places, ...(change === undefined ? {} : { change }) }) as { drawn: DrawnPlace[] };
      return Promise.all(drawn.map(async (it) => (it.ok ? { ok: true as const, html: await whole(it) } : it)));
    },
  });
  // Every place is a private build here, and there are only so many in an hour. The person says when.
  if ("reviewOnly" in destination) return destination.around ? { ...review, ...elsewhere(destination.around), drawAsked: "Each one counts as a run of your app. You have 20 an hour." } : review;
  const step = (name: string, args: object) => call("app_keep_design", { key: destination.key, step: name, ...args });
  return {
    ...review,
    ...elsewhere(step),
    async undo(receipt) {
      const it = await step("undo", { receipt }) as Done;
      if (it.ok) host.mention(`The person took their last change back out of the code. ${it.note}.`);
      return it;
    },
    async approve(change, reason) {
      const it = await step("approve", { change, reason }) as Done;
      if (!it.ok) throw new Error(it.why);
      host.mention(`The person approved the change they kept.${reason ? ` Their reason: ${reason}` : ""} It isn’t in their code yet.`);
    },
    next: {
      label: "Write to my files",
      async run(change, lost = []) {
        const it = await step("write", { change, lost }) as Written;
        if (it.ok) host.mention(`The person wrote their approved change to the code. ${it.note}.`);
        return it;
      },
    },
  };
}
