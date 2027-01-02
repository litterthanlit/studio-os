"use client";

import { CanvasProvider, useCanvas } from "@/lib/canvas/canvas-context";
import { PreferenceLearning } from "@/lib/taste/use-preference-learning";
import type { CanvasEmbedConfig } from "@/lib/embed/embed-bridge";
import { LiveScreens } from "./components/LiveScreens";
import { ScreenEditorHost } from "./components/ScreenEditor";
import { UnifiedCanvasView } from "./components/UnifiedCanvasView";

function CanvasContent({ children }: { children: React.ReactNode }) {
  const { projectUnavailable } = useCanvas();
  if (!projectUnavailable) return children;
  return (
    <main role="alert" className="mx-auto max-w-md p-6">
      <h1 className="text-lg font-medium">This project isn’t available</h1>
      <p className="mt-2">Studio couldn’t find this project in your account. Open it from your projects or check which account you’re using.</p>
      <a className="shell-focus mt-3 inline-flex min-h-11 items-center underline" href="/home">View my projects</a>
    </main>
  );
}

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
  edit,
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
  /** What the address already has open in the editor. */
  edit?: string;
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
      <CanvasContent>
        <PreferenceLearning projectId={projectId} />
        <div className="relative flex h-full w-full min-w-0 flex-col overflow-hidden">
          {content}
        </div>
      </CanvasContent>
    </CanvasProvider>
  );
  return cloudEnabled && editorEnabled && !embedConfig
    ? <ScreenEditorHost key={projectId} canvas={projectId} edit={edit}>{canvas}</ScreenEditorHost> : canvas;
}
