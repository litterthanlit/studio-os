"use client";

import { CanvasProvider } from "@/lib/canvas/canvas-context";
import { PreferenceLearning } from "@/lib/taste/use-preference-learning";
import type { CanvasEmbedConfig } from "@/lib/embed/embed-bridge";
import { LiveScreens } from "./components/LiveScreens";
import { ScreenEditorHost } from "./components/ScreenEditor";
import { UnifiedCanvasView } from "./components/UnifiedCanvasView";

export function UnifiedCanvasPage({
  projectId,
  initialFocusItemId,
  initialFocusScreen,
  initialFocusNodeId,
  initialFocusDirectionId,
  initialOpenClaude,
  claudeReady,
  cloudEnabled,
  editorEnabled,
  embedConfig,
}: {
  projectId: string;
  initialFocusItemId?: string | null;
  /** The path of the screen to start at, for a link that knows the page and not its place on the canvas. */
  initialFocusScreen?: string;
  initialFocusNodeId?: string | null;
  initialFocusDirectionId?: string | null;
  initialOpenClaude?: boolean;
  /** False on a server without Claude, so nothing there offers it. */
  claudeReady?: boolean;
  cloudEnabled?: boolean;
  editorEnabled?: boolean;
  embedConfig?: CanvasEmbedConfig;
}) {
  const view = (
    <UnifiedCanvasView
      projectId={projectId}
      initialFocusItemId={initialFocusItemId}
      initialFocusScreen={initialFocusScreen}
      initialFocusNodeId={initialFocusNodeId}
      initialFocusDirectionId={initialFocusDirectionId}
      initialOpenClaude={initialOpenClaude}
      claudeReady={claudeReady}
      embedConfig={embedConfig}
    />
  );
  const content = cloudEnabled && !embedConfig
    ? <LiveScreens projectId={projectId} editorEnabled={editorEnabled} overlay>{view}</LiveScreens> : view;
  const canvas = (
    <CanvasProvider key={projectId} projectId={projectId}>
      <PreferenceLearning projectId={projectId} />
      <div className="relative flex h-full w-full min-w-0 flex-col overflow-hidden">
        {content}
      </div>
    </CanvasProvider>
  );
  return cloudEnabled && editorEnabled && !embedConfig
    ? <ScreenEditorHost key={projectId} canvas={projectId}>{canvas}</ScreenEditorHost> : canvas;
}
