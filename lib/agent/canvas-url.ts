// lib/agent/canvas-url.ts
// Deep links into the canvas: /canvas?project=<slug>&item=<itemId>&node=<nodeId>

export type CanvasTarget = { itemId?: string; nodeId?: string };

const ID = /^[A-Za-z0-9_.:-]{1,120}$/;

export function buildCanvasUrl(args: { origin: string; projectSlug: string } & CanvasTarget): string {
  const url = new URL("/canvas", args.origin);
  url.searchParams.set("project", args.projectSlug);
  const itemOk = Boolean(args.itemId) && ID.test(args.itemId!);
  if (itemOk) url.searchParams.set("item", args.itemId!);
  if (itemOk && args.nodeId && ID.test(args.nodeId)) url.searchParams.set("node", args.nodeId);
  return url.toString();
}

/** The item and node a canvas URL points at. Values that do not look like ids are dropped. */
export function parseCanvasTarget(params: { item?: string | string[]; node?: string | string[] }): CanvasTarget {
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const itemId = first(params.item);
  const nodeId = first(params.node);
  if (!itemId || !ID.test(itemId)) return {};
  return nodeId && ID.test(nodeId) ? { itemId, nodeId } : { itemId };
}
