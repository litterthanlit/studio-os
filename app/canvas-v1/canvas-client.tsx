"use client";

import { CanvasProvider } from "@/lib/canvas/canvas-context";
import { PreferenceLearning } from "@/lib/taste/use-preference-learning";
import type { CanvasTarget } from "@/lib/agent/canvas-url";
import { CanvasLivePresence } from "./components/CanvasLivePresence";
import { UnifiedCanvasView } from "./components/UnifiedCanvasView";

export function UnifiedCanvasPage({
  projectId,
  focusTarget,
}: {
  projectId: string;
  focusTarget?: CanvasTarget;
}) {
  return (
    <CanvasProvider projectId={projectId}>
      <PreferenceLearning projectId={projectId} />
      <CanvasLivePresence projectId={projectId} />
      <div className="relative flex h-full w-full min-w-0 flex-col overflow-hidden">
        <UnifiedCanvasView projectId={projectId} focusTarget={focusTarget} />
      </div>
    </CanvasProvider>
  );
}
