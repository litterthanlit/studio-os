import type { CanvasProjectSummary, ToolMode } from "./types";

export type ToolbarProps = {
  projectName: string;
  projects?: CanvasProjectSummary[];
  currentProjectId?: string | null;
  isSwitchingProject?: boolean;
  zoom: number;
  mode: ToolMode;
  isFullscreen: boolean;
  canToggleFullscreen: boolean;
  canvasUrl: string | null;
  onSelectProject?: (projectId: string) => void;
  onModeChange: (mode: ToolMode) => void;
  onFitView: () => void;
  onToggleFullscreen: () => void;
  onOpenFullEditor: () => void;
};

function SelectIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d="M3 2.2L10.8 7.1L7.3 8.1L5.8 11.4L3 2.2Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CommentIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d="M2.5 3.2C2.5 2.54 3.04 2 3.7 2H10.3C10.96 2 11.5 2.54 11.5 3.2V8.3C11.5 8.96 10.96 9.5 10.3 9.5H5.5L2.8 11.8V9.5H3.7C3.04 9.5 2.5 8.96 2.5 8.3V3.2Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SketchIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d="M2.5 11.5L4.8 10.9L10.9 4.8C11.35 4.35 11.35 3.65 10.9 3.2L10.8 3.1C10.35 2.65 9.65 2.65 9.2 3.1L3.1 9.2L2.5 11.5Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function FullscreenIcon({ active }: { active: boolean }) {
  return (
    <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      {active ? (
        <path
          d="M5.5 2.5V5.5H2.5M8.5 2.5V5.5H11.5M5.5 11.5V8.5H2.5M8.5 11.5V8.5H11.5"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M2.5 5.5V2.5H5.5M11.5 5.5V2.5H8.5M2.5 8.5V11.5H5.5M11.5 8.5V11.5H8.5"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

function ExternalIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d="M8.5 2.5H11.5V5.5M11.3 2.7L6.2 7.8M6.5 3.5H3.5C2.95 3.5 2.5 3.95 2.5 4.5V10.5C2.5 11.05 2.95 11.5 3.5 11.5H9.5C10.05 11.5 10.5 11.05 10.5 10.5V7.5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Toolbar({
  projectName,
  projects = [],
  currentProjectId = null,
  isSwitchingProject = false,
  zoom,
  mode,
  isFullscreen,
  canToggleFullscreen,
  canvasUrl,
  onSelectProject,
  onModeChange,
  onFitView,
  onToggleFullscreen,
  onOpenFullEditor,
}: ToolbarProps) {
  const zoomPercent = `${Math.round(zoom * 100)}%`;
  const canSwitchProjects = projects.length > 1 && Boolean(onSelectProject);
  const selectedProjectValue = currentProjectId ?? projects[0]?.id ?? "";
  const hasSelectedProjectInList = Boolean(
    currentProjectId && projects.some((project) => project.id === currentProjectId),
  );

  return (
    <header className="sos-toolbar" aria-label="Studio OS canvas toolbar">
      <div className="sos-toolbar-group">
        <span className="sos-brand-dot" aria-hidden="true" />
        {canSwitchProjects && onSelectProject ? (
          <select
            className="sos-project-select"
            aria-label="Switch Studio OS project"
            title={projectName}
            value={selectedProjectValue}
            disabled={isSwitchingProject}
            onChange={(e) => {
              const nextId = e.target.value;
              if (nextId && nextId !== currentProjectId) {
                onSelectProject(nextId);
              }
            }}
          >
            {currentProjectId && !hasSelectedProjectInList && (
              <option value={currentProjectId}>{projectName}</option>
            )}
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="sos-project-name" title={projectName}>
            {projectName}
          </span>
        )}
        <span className="sos-sep" aria-hidden="true">
          ·
        </span>
        <button
          type="button"
          className="sos-zoom-btn"
          onClick={onFitView}
          title="Fit all items in view"
          aria-label={`Zoom ${zoomPercent}, click to fit canvas`}
        >
          {zoomPercent}
        </button>
      </div>

      <div className="sos-toolbar-group">
        <div className="sos-segmented" role="group" aria-label="Canvas tool mode">
          <button
            type="button"
            className="sos-seg-btn"
            data-active={mode === "select" ? "true" : "false"}
            aria-pressed={mode === "select"}
            onClick={() => onModeChange("select")}
          >
            <SelectIcon />
            <span>Select</span>
          </button>
          <button
            type="button"
            className="sos-seg-btn"
            data-active={mode === "comment" ? "true" : "false"}
            aria-pressed={mode === "comment"}
            onClick={() => onModeChange("comment")}
          >
            <CommentIcon />
            <span>Comment</span>
          </button>
          <button
            type="button"
            className="sos-seg-btn"
            data-active={mode === "sketch" ? "true" : "false"}
            aria-pressed={mode === "sketch"}
            onClick={() => onModeChange("sketch")}
          >
            <SketchIcon />
            <span>Sketch</span>
          </button>
        </div>

        <span className="sos-vbar" aria-hidden="true" />

        {canToggleFullscreen && (
          <button
            type="button"
            className="sos-btn"
            onClick={onToggleFullscreen}
            title={isFullscreen ? "Exit fullscreen" : "Expand fullscreen"}
            aria-pressed={isFullscreen}
          >
            <FullscreenIcon active={isFullscreen} />
            <span>{isFullscreen ? "Inline" : "Fullscreen"}</span>
          </button>
        )}

        <button
          type="button"
          className="sos-btn sos-btn-primary"
          disabled={!canvasUrl}
          onClick={onOpenFullEditor}
          title={canvasUrl ? "Open full editor in browser" : "Editor URL unavailable"}
        >
          <span>Open full editor</span>
          <ExternalIcon />
        </button>
      </div>
    </header>
  );
}
