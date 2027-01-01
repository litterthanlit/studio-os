// What the builds say about a hosted app's code: its files, the parts each one draws and the classes they use. A big app
// says more of it as its pages open. Nobody edits it, so it stays out of what the editor compares, saves and sends.
import type { ChatDocument } from "../chat";
import { component, hasEditTargets } from "../component";
import type { EditorDoc, Facts } from "../document";
import { tidied } from "../groups";

export type Learn = (commit: string | null, facts: Facts) => void;

/** A hosted design, as the editor shares it. */
export function hostedDocument(designId: string, title: string): Required<ChatDocument<EditorDoc>> & { learn: Learn } {
  // One record for each commit. Every copy of the design shares it, so what arrives later is there after an Undo too.
  // The page on screen can still be about the commit before the newest one.
  const known = new Map<string | null, Pick<EditorDoc, "parts" | "source">>();
  const learn: Learn = (commit, { parts, files, classes }) => {
    const all = known.get(commit);
    if (!all) return;
    Object.assign(all.parts, parts);
    Object.assign(all.source.files, files);
    Object.assign(all.source.look.classes, classes);
  };
  const whole = (doc: EditorDoc): EditorDoc => ({ ...doc, ...known.get(doc.source.commit) });
  return {
    designId, title, learn,
    strip(doc) {
      const { parts, source } = doc, { commit, files, look } = source;
      if (!known.has(commit)) known.set(commit, { parts, source });
      else if (known.get(commit)!.parts !== parts) learn(commit, { parts, files, classes: look.classes });
      return { ...doc, parts: {}, source: { ...source, files: {}, look: { ...look, classes: {} } } };
    },
    fill: (doc) => tidied(whole(doc)),
    changes: (doc) => component.changes(whole(doc)),
    property: component.property,
    hasEditTargets: (doc, steps) => hasEditTargets(whole(doc), steps),
  };
}
