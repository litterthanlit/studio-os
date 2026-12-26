import { CloudError, exactEdits } from "./edits";
import { cloudOptionSchema } from "./schema";
import { combineSections } from "./screen";
import type { CloudComposition, CloudOption, CloudSession } from "./types";

/** The agent can curate a new variation of a measured instrument. Leave the
 * verified sheet, slot identity, step, source and the owner's option alone. */
export function guideVariation(copy: CloudOption, guides: NonNullable<CloudComposition["variation"]>["guides"]) {
  if (!guides) return;
  const remaining = new Map(copy.controls.map(c => [c.id, c]));
  for (const guide of guides) {
    const c = remaining.get(guide.id);
    if (!c || !copy.adaptive) throw new CloudError("Guide each discovered control at most once.");
    remaining.delete(guide.id);
    const min = guide.min ?? c.min, max = guide.max ?? c.max;
    if (min < c.min || max > c.max || min > c.value || max < c.value)
      throw new CloudError("Keep the proposed value in range and stay inside the measured limits.");
    Object.assign(c, { label: guide.label, min, max });
  }
  if (new Set(copy.controls.map(c => c.label.toLowerCase())).size !== copy.controls.length)
    throw new CloudError("Give each control a distinct label.");
  exactEdits(copy);
}

/** Revisions always branch. Reconcile against current slider values on the
 * server so an agent's copy of an earlier proposal cannot silently reset them. */
export function composeOption(session: CloudSession, spec: CloudComposition): CloudOption {
  const { baseId, id, title, summary, edits = [], controls = [], take = [] } = spec;
  const base = session.options.find((o) => o.id === baseId);
  if (!base) throw new CloudError("Inspect the saved options before revising this idea.", 409);
  if (take.length && session.scope !== "screen")
    throw new CloudError("Choose a whole screen before borrowing sections.");
  if (!edits.length && !controls.length && !take.length)
    throw new CloudError("Change an edit, adjust a control or borrow a section.");

  // An agent can build on the current control values. Its new option
  // never inherits the private runtime or reinterprets
  // template-like text from the source as an agent-authored control.
  const merged: CloudOption["edits"] = base.adaptive
    ? exactEdits(base).filter(edit => edit.find !== edit.replace).map(({ path, find, replace }) => {
        if (/\{\{[A-Za-z0-9_-]+\}\}/.test(replace))
          throw new CloudError("This source needs an explicit new idea.");
        return { path, find, replace };
      })
    : [...base.edits];
  const touched = new Set<number>();
  for (const edit of edits) {
    let index = merged.findIndex((e) => e.path === edit.path && e.find === edit.find);
    if (index < 0) index = merged.length;
    if (touched.has(index)) throw new CloudError("Change each source span once.");
    touched.add(index);
    merged[index] = { ...merged[index], ...edit };
  }
  const definitions = new Map((base.adaptive ? [] : base.controls).map((c) => [c.id, c]));
  const changed = new Set<string>();
  for (const c of controls) {
    if (changed.has(c.id)) throw new CloudError("Use a unique control ID.");
    changed.add(c.id);
    const prior = definitions.get(c.id);
    if (prior && prior.unit !== c.unit) throw new CloudError("Use a new control ID for a different unit.");
    if (prior && prior.value !== c.value)
      throw new CloudError("Inspect the starting values or name the saved capture before revising this control.", 409);
    definitions.set(c.id, c);
  }
  const bindings = new Set(
    merged.flatMap((edit) =>
      [...edit.replace.matchAll(/\{\{([A-Za-z0-9_-]+)\}\}/g)].map((match) => match[1]),
    ),
  );
  const retained = [...definitions.values()].filter((c) => bindings.has(c.id) || changed.has(c.id));
  const parsed = cloudOptionSchema.safeParse({ id, title, summary, edits: merged, controls: retained });
  if (!parsed.success) throw new CloudError("Simplify this idea to eight edits and eight controls.");
  exactEdits(parsed.data);

  let result = parsed.data;
  const copied = new Set<string>();
  for (const { optionId, section } of take) {
    const donor = session.options.find((o) => o.id === optionId);
    if (!donor || donor.id === baseId || copied.has(section))
      throw new CloudError("Choose one other idea per section.");
    if ([...touched].some((i) => merged[i].section === section))
      throw new CloudError("Either edit or borrow a section in one revision.");
    copied.add(section);
    result = combineSections(result, donor, section);
  }
  // The caller validates ID uniqueness, source scope, overlaps and revision
  // exactly as it does for a brand new proposal.
  return { ...result, id, title, summary };
}
