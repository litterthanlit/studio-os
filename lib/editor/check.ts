// Is the changed code what was on screen? Two fresh copies of the component run side by side out of sight: the code
// as it is with the edits drawn over it, and the code with the change built in. Every edited property has to agree.
import { type EditorDoc, type PartId } from "./document";
import { openFrame, shownIn, type Values } from "./frame";
import type { Shown } from "./page/protocol";
import { longhands } from "./properties";
import type { Change, Lost, Unresolved } from "./source/change";

export type Checked = {
  /** New values that lost to another rule in the code. */
  lost: Lost[];
  /** Parts that only show after someone uses the component, so this couldn't look at them. */
  unseen: PartId[];
};

/** Leaves out what the change already says it can't write. */
function written(doc: EditorDoc, unresolved: Unresolved[]): Shown[] {
  const no = new Set(unresolved.map((u) => `${u.part} ${u.field}`));
  return shownIn(doc).filter((s) => !no.has(`${s.part} everything`)).map(({ text, ...s }) => ({
    ...s,
    css: Object.fromEntries(Object.entries(s.css).filter(([p]) => !no.has(`${s.part} ${p}`))),
    states: [],
    ...(text === undefined || no.has(`${s.part} words`) ? {} : { text }),
  }));
}

export async function checkChange(doc: EditorDoc, change: Change, before: string, after: string, width: number): Promise<Checked> {
  const shown = written(doc, change.unresolved).filter((s) => Object.keys(s.css).length);
  const ask = Object.fromEntries(shown.map((s) => [s.part, Object.keys(s.css).flatMap(longhands)]));
  const [was, now] = await Promise.all([look(before, shown, ask, width), look(after, [], ask, width)]);
  const lost: Checked["lost"] = [];
  const unseen: PartId[] = [];
  for (const [part, properties] of Object.entries(ask)) {
    if (!was[part] || !now[part]) unseen.push(part);
    else for (const property of properties) if (was[part][property] !== now[part][property]) lost.push({ part, property });
  }
  return { lost, unseen };
}

const LONG = 15_000;
async function look(html: string, shown: Shown[], ask: Record<PartId, string[]>, width: number): Promise<Values> {
  const frame = document.createElement("iframe");
  Object.assign(frame.style, { position: "fixed", left: "0", top: "0", width: `${width}px`, height: "900px", opacity: "0", pointerEvents: "none", zIndex: "-1", border: "0" });
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  let close = () => {};
  try {
    return await new Promise<Values>((resolve, reject) => {
      const late = setTimeout(() => reject(new Error("The component took too long to draw.")), LONG);
      const live = openFrame(frame, html, (m) => {
        if (m.type !== "size" || !m.height) return;
        live.show(shown, false);
        void live.read(ask).then(resolve);
      });
      close = () => (clearTimeout(late), live.close());
      document.body.append(frame);
    });
  } finally {
    close();
    frame.remove();
  }
}

/** What still loses after it was written as important is for a person or an agent to look at. */
export const unresolvedFrom = (doc: EditorDoc, lost: Checked["lost"]): Unresolved[] =>
  lost.map(({ part, property }) => ({ part, name: doc.parts[part].name, field: property, why: "Another rule in the code wins over this one." }));
