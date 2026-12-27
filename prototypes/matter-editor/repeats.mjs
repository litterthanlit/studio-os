// These keys name JSX call sites in the sample. Record IDs survive a reorder.
// Never infer a source from the component type, class, label or sibling index.
export const transfers = [
  { id: "tx-308", who: 1, amount: "120.00" },
  { id: "tx-407", who: 2, amount: "65.00" },
];
export const sources = {
  "recent-row": {
    name: "Transfer row",
    fields: {
      size: { label: "Height", css: "height", initial: 44, min: 44, max: 320 },
      pad: {
        label: "Padding",
        css: "padding-inline",
        initial: 0,
        min: 0,
        max: 32,
      },
      radius: {
        label: "Corner",
        css: "border-radius",
        initial: 8,
        min: 0,
        max: 22,
      },
    },
  },
  "recent-avatar": {
    name: "Avatar",
    fields: {
      size: { label: "Size", css: "width", initial: 32, min: 20, max: 44 },
      pad: { label: "Padding", css: "padding", initial: 0, min: 0, max: 6 },
      radius: {
        label: "Corner",
        css: "border-radius",
        initial: 16,
        min: 0,
        max: 22,
      },
    },
  },
};

export function selector(src, id) {
  return `[data-src="${src}"]` + (id ? `[data-copy="${id}"]` : "");
}

export function readField(board, { src, id }, field) {
  const values = board.repeats?.[src];
  return (
    values?.[id]?.[field] ??
    values?.all?.[field] ??
    sources[src].fields[field].initial
  );
}

// Called on the editor's draft clone. One linked gesture owns one property,
// including removal of any prior exceptions for that property only.
export function writeField(board, { src, id, all }, field, value) {
  const def = sources[src].fields[field];
  const target = all ? "all" : id;
  const data = (board.repeats ??= {});
  const rules = (data[src] ??= {});
  const inherited = all ? def.initial : (rules.all?.[field] ?? def.initial);
  const next = Math.max(def.min, Math.min(def.max, Math.round(value)));
  if (all) for (const props of Object.values(rules)) delete props[field];
  if (next === inherited) {
    if (rules[target]) delete rules[target][field];
  } else (rules[target] ??= {})[field] = next;
  for (const key of Object.keys(rules))
    if (!Object.keys(rules[key]).length) delete rules[key];
  if (!Object.keys(rules).length) delete data[src];
  if (!Object.keys(data).length) delete board.repeats;
}

// Iterate known call sites and stable keys only. Frame IDs belong solely to
// the live editor. A kept stylesheet is scoped to the transfer component.
export function repeatChanges(board) {
  const result = [];
  for (const [src, def] of Object.entries(sources)) {
    const group = board.repeats?.[src];
    if (!group) continue;
    for (const id of [null, ...transfers.map((t) => t.id)]) {
      const declarations = group[id ?? "all"];
      if (!declarations) continue;
      for (const [key, field] of Object.entries(def.fields)) {
        const after = declarations[key];
        if (!Number.isInteger(after) || after < field.min || after > field.max)
          continue;
        result.push({
          target: selector(src, id),
          src,
          id,
          key,
          attr: field.css,
          before: (id && group.all?.[key]) ?? field.initial,
          after,
          part: def.name,
          label: field.label,
        });
      }
    }
  }
  return result;
}

export function repeatCSS(board, frame = "") {
  const blocks = new Map();
  for (const { target, attr, after } of repeatChanges(board)) {
    if (!blocks.has(target)) blocks.set(target, []);
    blocks.get(target).push("  " + attr + ": " + after + "px;");
  }
  const scope = ".transfer-card" + (frame ? `[data-frame="${frame}"]` : "");
  return [...blocks]
    .map(
      ([target, lines]) =>
        scope + " " + target + " {\n" + lines.join("\n") + "\n}",
    )
    .join("\n\n");
}
