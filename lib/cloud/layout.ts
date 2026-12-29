import type { CloudLayout, CloudSession, LayoutChange } from "./types";

// Keep option identity and lettering stable when comparisons move. A later
// agent submission appends to both the current layout and historical layouts.
export function orderedOptions({ layout, options }: Pick<CloudSession, "layout" | "options">) {
  if (!layout?.order) return options;
  const byId = new Map(options.map((o) => [o.id, o]));
  const ordered = [];
  for (const id of layout.order) {
    const item = byId.get(id);
    if (item) ordered.push(item);
    byId.delete(id);
  }
  return [...ordered, ...byId.values()];
}

export function changeLayout(session: CloudSession, change: LayoutChange): CloudLayout | undefined {
  const layout = session.layout ?? {};
  const ids = new Set(session.options.map((o) => o.id));
  if ("reset" in change) return layout.order ? { order: layout.order } : {};
  if ("order" in change) {
    if (change.order.length !== ids.size || !change.order.every((id) => ids.delete(id))) return;
    return { ...layout, order: change.order };
  }
  const { optionId } = change.position;
  if (optionId !== null && !ids.has(optionId)) return;
  const positions = (layout.positions ?? []).filter((p) => p.optionId !== optionId);
  return { ...layout, positions: [...positions, change.position] };
}
