// Groups tidy the layers list. They hold part ids and a name, and nothing that draws the component or writes its code reads them.
import type { EditorDoc, Part, PartId } from "./document";

export type Group = { name: string; parts: PartId[] };
export type Groups = Record<string, Group>;
/** `groups` are the person's. `suggested` are the agent's, and wait there until the person takes them. */
export type Organized = { groups?: Groups; suggested?: Groups };

/** Suggestions that can wait at once. More than a person will read, and few enough that accepting all of them saves in one request. */
export const MAX_WAITING = 60;
export const MAX_GROUP_NAME = 60;
const ID = /^[A-Za-z0-9][\w-]{0,63}$/;
const has = (it: object, key: string) => Object.prototype.hasOwnProperty.call(it, key);
const list = (it: unknown): [string, unknown][] => (typeof it === "object" && it !== null ? Object.entries(it) : []);

/** The function that draws a part, as `src/Team.tsx#Team`. */
export const drawnBy = (id: PartId) => {
  const at = id.indexOf("#") + 1;
  return id.slice(0, at) + id.slice(at).split(".")[0];
};
/** What a part sits in. Only parts in the same place can share a group, so a group never moves one out of its parent. */
const placeOf = (parts: Record<PartId, Part>, id: PartId) => parts[id].parent ?? drawnBy(id);

/** Every rule a group keeps, wherever it came from: parts the code still has, in one place, each in one group only.
 *  So there are never more than half as many groups as parts, and no other limit that could drop one. */
export function organized(parts: Record<PartId, Part>, raw: { groups?: unknown; suggested?: unknown }): Organized {
  const order = new Map(Object.keys(parts).map((id, i) => [id, i]));
  const taken = new Set<PartId>();
  const clean = (it: unknown): Groups => {
    const next: Groups = {};
    for (const [id, group] of list(it)) {
      const { name, parts: ids } = (group ?? {}) as Partial<Group>;
      if (!ID.test(id) || typeof name !== "string" || !name.trim() || !Array.isArray(ids)) continue;
      const free = [...new Set(ids)].filter((part) => typeof part === "string" && has(parts, part) && !taken.has(part));
      const together = free.filter((part) => placeOf(parts, part) === placeOf(parts, free[0])).sort((a, b) => order.get(a)! - order.get(b)!);
      if (together.length < 2) continue;
      for (const part of together) taken.add(part);
      next[id] = { name: name.trim().slice(0, MAX_GROUP_NAME), parts: together };
    }
    return next;
  };
  const groups = clean(raw.groups);
  const suggested = clean(raw.suggested);
  return { ...(Object.keys(groups).length ? { groups } : {}), ...(Object.keys(suggested).length ? { suggested } : {}) };
}

const newId = () => `g${Math.random().toString(36).slice(2, 10)}`;
/** The same layers always make the same suggestion, so an agent that hasn't seen it dismissed can't bring it back as a new one. */
const ideaId = (parts: readonly PartId[]) => {
  let hash = 5381;
  for (const letter of [...new Set(parts)].sort().join("\n")) hash = (Math.imul(hash, 33) ^ letter.codePointAt(0)!) >>> 0;
  return `s${hash.toString(36)}`;
};
const without = (groups: Groups | undefined, ids: readonly string[]): Groups => Object.fromEntries(Object.entries(groups ?? {}).filter(([id]) => !ids.includes(id)));
const minus = (groups: Groups | undefined, parts: readonly PartId[]): Groups =>
  Object.fromEntries(Object.entries(groups ?? {}).map(([id, group]) => [id, { ...group, parts: group.parts.filter((part) => !parts.includes(part)) }]));
function put(doc: EditorDoc, next: Organized): EditorDoc {
  const { groups: _groups, suggested: _suggested, ...rest } = doc;
  return { ...rest, ...organized(doc.parts, { groups: doc.groups, suggested: doc.suggested, ...next }) };
}

/** Why these can't be one group, in words for whoever asked. */
export function whyNotTogether(doc: EditorDoc, parts: readonly PartId[]): string | undefined {
  const missing = parts.find((id) => !has(doc.parts, id));
  if (missing !== undefined) return `There is no part “${missing}” in this component.`;
  if (new Set(parts).size < 2) return "A group needs two or more layers.";
  if (new Set(parts.map((id) => placeOf(doc.parts, id))).size > 1) return "Only layers in the same place can be grouped.";
}

/** By hand. A layer that was in another group moves to this one. */
export function group(doc: EditorDoc, parts: readonly PartId[], name = "New group", id = newId()): EditorDoc {
  if (whyNotTogether(doc, parts)) return doc;
  return put(doc, { groups: { ...minus(doc.groups, parts), [id]: { name, parts: [...parts] } }, suggested: minus(doc.suggested, parts) });
}

/** By the agent. It replaces its own earlier idea about the same layers and leaves the person's groups alone. */
export function suggest(doc: EditorDoc, name: string, parts: readonly PartId[]): { doc: EditorDoc } | { why: string } {
  const why = whyNotTogether(doc, parts);
  if (why) return { why };
  const mine = Object.values(doc.groups ?? {}).find((it) => it.parts.some((id) => parts.includes(id)));
  if (mine) return { why: `The person already has some of these in their group “${mine.name}”. Leave that group as it is.` };
  const earlier = Object.entries(doc.suggested ?? {}).filter(([, it]) => it.parts.some((id) => parts.includes(id))).map(([id]) => id);
  if (Object.keys(doc.suggested ?? {}).length - earlier.length >= MAX_WAITING) return { why: `${MAX_WAITING} suggestions are already waiting. Let the person go through those first.` };
  return { doc: put(doc, { suggested: { ...without(doc.suggested, earlier), [ideaId(parts)]: { name, parts: [...parts] } } }) };
}

export const accept = (doc: EditorDoc, ids: readonly string[]): EditorDoc =>
  put(doc, {
    groups: { ...doc.groups, ...Object.fromEntries(Object.entries(doc.suggested ?? {}).filter(([id]) => ids.includes(id))) },
    suggested: without(doc.suggested, ids),
  });
/** Takes groups or suggestions away. The layers stay where they are. */
export const ungroup = (doc: EditorDoc, ids: readonly string[]): EditorDoc => put(doc, { groups: without(doc.groups, ids), suggested: without(doc.suggested, ids) });
const change = (doc: EditorDoc, id: string, to: (group: Group) => Group): EditorDoc => {
  const at = (groups: Groups | undefined): Groups => Object.fromEntries(Object.entries(groups ?? {}).map(([key, it]) => [key, key === id ? to(it) : it]));
  return put(doc, { groups: at(doc.groups), suggested: at(doc.suggested) });
};
export const rename = (doc: EditorDoc, id: string, name: string): EditorDoc => (name.trim() ? change(doc, id, (it) => ({ ...it, name })) : doc);
/** With one layer left there is nothing to hold together, so the group goes too. */
export const leaveOut = (doc: EditorDoc, id: string, part: PartId): EditorDoc => change(doc, id, (it) => ({ ...it, parts: it.parts.filter((one) => one !== part) }));

export type Layer =
  | { kind: "part"; id: PartId; layers: Layer[] }
  | { kind: "group"; id: string; name: string; layers: Layer[] }
  /** Another component from the same app that this one uses. */
  | { kind: "component"; id: string; name: string; layers: Layer[] };

/** The layers list: the open component first, in the order of its code, then the components it uses. */
export function layersOf(doc: EditorDoc): Layer[] {
  const inside = new Map<string, PartId[]>();
  for (const id of Object.keys(doc.parts)) {
    const place = placeOf(doc.parts, id);
    inside.set(place, [...(inside.get(place) ?? []), id]);
  }
  const groupOf = new Map(Object.entries(doc.groups ?? {}).flatMap(([id, { parts }]) => parts.map((part) => [part, id] as const)));
  const layer = (id: PartId): Layer => ({ kind: "part", id, layers: within(id) });
  // A group stands where its first layer does.
  const within = (place: string): Layer[] => (inside.get(place) ?? []).flatMap((part): Layer[] => {
    const id = groupOf.get(part);
    const it = id === undefined ? undefined : doc.groups![id];
    if (!it) return [layer(part)];
    return it.parts[0] === part ? [{ kind: "group", id: id!, name: it.name, layers: it.parts.map(layer) }] : [];
  });
  const { file, name } = doc.source.entry;
  const drawn = [...new Set(Object.keys(doc.parts).filter((id) => doc.parts[id].parent === null).map(drawnBy))];
  const open = drawn.find((it) => it === `${file}#${name}`) ?? drawn.find((it) => it.startsWith(`${file}#`)) ?? drawn[0];
  return [
    ...(open ? within(open) : []),
    ...drawn.filter((it) => it !== open).map((it): Layer => ({ kind: "component", id: it, name: it.slice(it.indexOf("#") + 1), layers: within(it) })),
  ];
}
/** Two people's changes can each be fine and still put one layer in two groups. */
export const tidied = (doc: EditorDoc): EditorDoc => put(doc, {});

/** What an agent needs to suggest groups, when the person asks for them. `inside` narrows it to one part. */
export const groupingRequest = (doc: EditorDoc, title: string, designId: string, inside?: PartId) => [
  `Suggest groups for the layers of “${title}” that I have open in Studio (designId ${designId})${inside ? `, inside “${doc.parts[inside].name}” (part ${inside})` : ""}.`,
  "Read it with read_open_design first. Then call edit_open_design once, with one group op for each group.",
  "Group layers that belong together on screen, and name each group for what it does. Leave my own groups alone, and don’t change styles or words. I’ll accept or change your suggestions in Studio.",
].join(" ");
