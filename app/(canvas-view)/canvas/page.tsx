import { UnifiedCanvasPage } from "@/app/canvas-v1/canvas-client";
import { parseCanvasDeepLink } from "@/lib/agent/canvas-url";
import { redirect } from "next/navigation";

export const metadata = {
  title: "Canvas — Studio OS",
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{
    project?: string;
    step?: string;
    item?: string | string[];
    node?: string | string[];
  }>;
}) {
  const params = await Promise.resolve(searchParams);
  if (!params.project) {
    redirect("/home");
  }

  const query = new URLSearchParams();
  const rawItem = Array.isArray(params.item) ? params.item[0] : params.item;
  const rawNode = Array.isArray(params.node) ? params.node[0] : params.node;
  if (rawItem) query.set("item", rawItem);
  if (rawNode) query.set("node", rawNode);
  const { itemId: initialFocusItemId, nodeId: initialFocusNodeId } = parseCanvasDeepLink(query);

  // V3: If URL has legacy `step` param, redirect once to clean URL without it (preserving deep link)
  if (params.step) {
    const cleanParams = new URLSearchParams({ project: params.project });
    if (initialFocusItemId) cleanParams.set("item", initialFocusItemId);
    if (initialFocusItemId && initialFocusNodeId) cleanParams.set("node", initialFocusNodeId);
    redirect(`/canvas?${cleanParams.toString()}`);
  }

  return (
    <UnifiedCanvasPage
      projectId={params.project}
      initialFocusItemId={initialFocusItemId}
      initialFocusNodeId={initialFocusNodeId}
    />
  );
}
