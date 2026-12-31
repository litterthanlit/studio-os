import { activeOf, applyOps, linesOf, parseDoc, type EditorDoc } from "./document";
import type { DocumentKind, Refusal } from "./kind";
import { pageName } from "./cloud/pages";
import type { Step } from "./patch";

/** patch() deliberately ignores edits inside deleted list items. Never
 * acknowledge those hand edits as saved, or clear their tab backup. */
export function hasEditTargets(doc: EditorDoc, steps: Step[]) {
  for (const { path: [group, id], value } of steps) {
    if (value === undefined) continue;
    if (group === "active" && value !== doc.active) return false;
    if ((group === "variants" || group === "captures") && id && id !== "@" &&
        !doc[group].some(item => item.id === id)) return false;
  }
  return [...doc.variants, ...doc.captures].every(item =>
    Object.keys(item.edits).every(id => Object.prototype.hasOwnProperty.call(doc.parts, id)));
}

/** One real component from a repo, as something a person and their agent edit together. */
export const component: DocumentKind<EditorDoc> = {
  title: ({ source: { entry } }) => (entry.name === "default" ? pageName(entry.file) ?? entry.file.split("/").pop()!.replace(/\.\w+$/, "") : entry.name),
  parse(value) {
    const doc = parseDoc(value);
    if (!doc) throw new Error("This isn’t a component the editor can open.");
    return doc;
  },
  seal: (next, { source, parts }) => ({ ...next, source, parts }),
  applyOps(doc, ops) {
    let next = doc;
    const refused: Refusal[] = [];
    for (const op of ops) {
      const { doc: after, refused: no } = op.op === "layout"
        ? { doc: next, refused: [{ why: "A component’s layout is changed with op style on the part that holds the others, for example gap or flexDirection." }] }
        : applyOps(next, op);
      if (no.length) refused.push({ op, why: no[0].why });
      // What comes after a new version is meant for it.
      else next = op.op === "variant" ? { ...after, active: op.id } : after;
    }
    return { doc: next, refused };
  },
  describe(doc, selection) {
    const { source, parts, variants } = doc;
    const { id, edits } = activeOf(doc);
    return {
      component: component.title(doc), file: source.entry.file, repo: source.repo, commit: source.commit,
      selected: selection, variant: id, variants: variants.map((v) => ({ id: v.id, name: v.name })), changed: component.changes(doc),
      parts: Object.entries(parts).map(([part, p]) => ({
        id: part, name: p.name, tag: p.tag, at: `${p.file}:${p.line}`, inside: p.parent,
        ...(p.words ? { words: true } : {}), ...(p.made ? { note: "Its classes are put together while the app runs, so a style here may not reach the code." } : {}),
        ...(edits[part] ? { edited: edits[part] } : {}),
      })),
      groups: Object.values(doc.groups ?? {}), suggestedGroups: Object.values(doc.suggested ?? {}),
      about: "A part is one element in the code, so an edit changes every copy it draws. Values that aren’t listed are as the code has them. Groups only tidy the layers list. Suggested ones wait for the person.",
    };
  },
  changes: (doc) => Object.entries(activeOf(doc).edits).flatMap(([part, edit]) => linesOf(edit).map((line) => `${doc.parts[part]?.name ?? part}, ${line}`)),
  property: (path) => path,
  hiding: () => [],
  name(doc, [root, id, area, part, group, ...field]) {
    if (root === "groups" || root === "suggested") {
      const it = doc[root]?.[id];
      return it ? `the group “${it.name}”` : root === "suggested" ? "a suggested group they dismissed" : "a group they took apart";
    }
    if (root === "captures") return "the captures";
    if (root !== "variants" || area !== "edits" || !part) return "the versions";
    const name = doc.parts[part]?.name ?? part;
    return group === "text" ? `${name} words` : [name, ...field].join(" ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/(?<= )[A-Z](?=[a-z]+$)/, (c) => c.toLowerCase());
  },
};
