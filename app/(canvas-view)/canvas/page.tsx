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
    welcome?: string | string[];
    item?: string | string[];
    node?: string | string[];
    direction?: string | string[];
    decision?: string | string[];
  }>;
}) {
  const params = await Promise.resolve(searchParams);
  if (!params.project) {
    redirect("/home");
  }

  const query = new URLSearchParams();
  const rawWelcome = Array.isArray(params.welcome) ? params.welcome[0] : params.welcome;
  const initialOpenClaude = rawWelcome === "1";
  const rawItem = Array.isArray(params.item) ? params.item[0] : params.item;
  const rawNode = Array.isArray(params.node) ? params.node[0] : params.node;
  const rawDirection = Array.isArray(params.direction) ? params.direction[0] : params.direction;
  const rawDecision = Array.isArray(params.decision) ? params.decision[0] : params.decision;
  const initialDecisionId = rawDecision?.trim() || null;
  if (rawItem) query.set("item", rawItem);
  if (rawNode) query.set("node", rawNode);
  if (rawDirection) query.set("direction", rawDirection);
  const {
    itemId: initialFocusItemId,
    nodeId: initialFocusNodeId,
    directionId: initialFocusDirectionId,
  } = parseCanvasDeepLink(query);

  // V3: If URL has legacy `step` param, redirect once to clean URL without it (preserving deep link)
  if (params.step) {
    const cleanParams = new URLSearchParams({ project: params.project });
    if (initialOpenClaude) cleanParams.set("welcome", "1");
    if (initialFocusItemId) cleanParams.set("item", initialFocusItemId);
    if (initialFocusItemId && initialFocusNodeId) cleanParams.set("node", initialFocusNodeId);
    if (initialFocusDirectionId) cleanParams.set("direction", initialFocusDirectionId);
    if (initialDecisionId) cleanParams.set("decision", initialDecisionId);
    redirect(`/canvas?${cleanParams.toString()}`);
  }

  return (
    <UnifiedCanvasPage
      projectId={params.project}
      initialFocusItemId={initialFocusItemId}
      initialFocusNodeId={initialFocusNodeId}
      initialFocusDirectionId={initialFocusDirectionId}
      initialDecisionId={initialDecisionId}
      initialOpenClaude={initialOpenClaude}
    />
  );
}
