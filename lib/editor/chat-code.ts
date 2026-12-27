// The editor's host for a real component inside a chat. Edits go through the same saving and merging as every other
// design. This adds the component's page, which comes in pieces, and Keep, Approve and Write.
import type { ChatHost } from "./chat";
import type { EditorDoc } from "./document";
import type { EditorLoad } from "./host";
import type { CodeHost } from "./local";
import type { Kept } from "./source/change";
import { unpack, type Done, type PagePiece } from "./workshop";

type First = PagePiece & { doc: EditorDoc; revision: number; note?: string };
export type ChatCodeHost = Omit<ChatHost<EditorDoc>, "keep" | "load"> & CodeHost;

export function chatCodeHost(
  host: ChatHost<EditorDoc>,
  call: (tool: "app_load_design" | "app_keep_design", args: Record<string, unknown>) => Promise<object>,
  key: string,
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
  const open = async (again: boolean) => {
    const first = await call("app_load_design", again ? { again } : {}) as First;
    const html = await whole(first);
    host.restart(first.doc, first.revision);
    return { html, note: first.note };
  };
  let opened: ReturnType<typeof open> | undefined;
  const step = (name: string, args: object) => call("app_keep_design", { key, step: name, ...args });
  return {
    ...host,
    async load(again = false): Promise<EditorLoad<EditorDoc>> {
      // Edits that are still on their way belong on the code as it is now.
      if (again) await host.settle(host.current()!);
      if (again || !opened) {
        opened = open(again);
        opened.catch(() => { opened = undefined; });
      }
      const { html, note } = await opened;
      // The card and the editor share one page. Only the first of them has something to say about it.
      opened = Promise.resolve({ html, note: undefined });
      return { ...await host.load(), html, ...(note ? { note } : {}) };
    },
    async keep(doc, lost = []): Promise<Kept> {
      const { kept, ...page } = await step("keep", { revision: await host.settle(doc), lost }) as { kept: Kept } & Partial<PagePiece>;
      return kept.ok && page.page ? { ...kept, html: await whole(page as PagePiece) } : kept;
    },
    async approve(change, reason) {
      const it = await step("approve", { change, reason }) as Done;
      if (!it.ok) throw new Error(it.why);
      host.mention(`The person approved the change they kept.${reason ? ` Their reason: ${reason}` : ""} It isn’t in their code yet.`);
    },
    next: {
      label: "Write to my files",
      async run(change) {
        const it = await step("write", { change }) as Done;
        if (it.ok) host.mention(`The person wrote their approved change to the code. ${it.note}.`);
        return it;
      },
    },
  };
}
