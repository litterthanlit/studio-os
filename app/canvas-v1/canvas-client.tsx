"use client";

import { CanvasProvider } from "@/lib/canvas/canvas-context";
import { PreferenceLearning } from "@/lib/taste/use-preference-learning";
import type { CanvasEmbedConfig } from "@/lib/embed/embed-bridge";
import { UnifiedCanvasView } from "./components/UnifiedCanvasView";

export function UnifiedCanvasPage({
  projectId,
  initialFocusItemId,
  initialFocusNodeId,
  initialFocusDirectionId,
  initialDecisionId,
  initialOpenClaude,
  embedConfig,
}: {
  projectId: string;
  initialFocusItemId?: string | null;
  initialFocusNodeId?: string | null;
  initialFocusDirectionId?: string | null;
  initialDecisionId?: string | null;
  initialOpenClaude?: boolean;
  embedConfig?: CanvasEmbedConfig;
}) {
  return (
    <CanvasProvider key={projectId} projectId={projectId}>
      <PreferenceLearning projectId={projectId} />
      <div className="relative flex h-full w-full min-w-0 flex-col overflow-hidden">
        <UnifiedCanvasView
          projectId={projectId}
          initialFocusItemId={initialFocusItemId}
          initialFocusNodeId={initialFocusNodeId}
          initialFocusDirectionId={initialFocusDirectionId}
          initialDecisionId={initialDecisionId}
          initialOpenClaude={initialOpenClaude}
          embedConfig={embedConfig}
        />
      </div>
    </CanvasProvider>
  );
}
