"use client";

import { CanvasProvider } from "@/lib/canvas/canvas-context";
import { PreferenceLearning } from "@/lib/taste/use-preference-learning";
import type { CanvasEmbedConfig } from "@/lib/embed/embed-bridge";
import { LiveScreens } from "./components/LiveScreens";
import { UnifiedCanvasView } from "./components/UnifiedCanvasView";

export function UnifiedCanvasPage({
  projectId,
  initialFocusItemId,
  initialFocusNodeId,
  initialFocusDirectionId,
  initialOpenClaude,
  cloudEnabled,
  editorEnabled,
  embedConfig,
}: {
  projectId: string;
  initialFocusItemId?: string | null;
  initialFocusNodeId?: string | null;
  initialFocusDirectionId?: string | null;
  initialOpenClaude?: boolean;
  cloudEnabled?: boolean;
  editorEnabled?: boolean;
  embedConfig?: CanvasEmbedConfig;
}) {
  const view = (
    <UnifiedCanvasView
      projectId={projectId}
      initialFocusItemId={initialFocusItemId}
      initialFocusNodeId={initialFocusNodeId}
      initialFocusDirectionId={initialFocusDirectionId}
      initialOpenClaude={initialOpenClaude}
      embedConfig={embedConfig}
    />
  );
  return (
    <CanvasProvider key={projectId} projectId={projectId}>
      <PreferenceLearning projectId={projectId} />
      <div className="relative flex h-full w-full min-w-0 flex-col overflow-hidden">
        {cloudEnabled && !embedConfig ? <LiveScreens projectId={projectId} editorEnabled={editorEnabled}>{view}</LiveScreens> : view}
      </div>
    </CanvasProvider>
  );
}
