import { useEffect, useRef, useState } from "react";
import type { CanvasProjectSummary } from "./types";

export type ProjectAction = { projectId: string } | { name: string };

type GalleryProps = {
  projects: CanvasProjectSummary[];
  currentId: string | null;
  reloadProjectId?: string;
  canCreate: boolean;
  canSwitch: boolean;
  busy: boolean;
  error: string | null;
  browserUrl: string | null;
  onOpenBrowser?: () => void;
  onClose: () => void;
  onChoose: (action: ProjectAction) => void;
  clearError: () => void;
};

export function ProjectGallery({
  projects, currentId, reloadProjectId, canCreate, canSwitch, busy, error, browserUrl,
  onOpenBrowser, onClose, onChoose, clearError,
}: GalleryProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const recent = projects
    .filter((project) => [project.name, project.slug].some((value) => value?.toLowerCase().includes(query)))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);

  const setForm = (show: boolean) => {
    clearError();
    setCreating(show);
  };
  const contents = (
    <section className="sos-gallery" aria-busy={busy} aria-labelledby="sos-gallery-heading">
      <div className="sos-gallery-row">
        <h2 id="sos-gallery-heading">
          {creating ? "New project" : projects.length ? "Recent projects" : "Studio OS"}
        </h2>
        {!creating && canCreate && (
          <button type="button" className="sos-btn sos-btn-primary" disabled={busy} onClick={() => setForm(true)}>
            <span aria-hidden="true">+</span> New project
          </button>
        )}
        {currentId && (
          <button className="sos-btn" type="button" disabled={busy} aria-label="Close projects" onClick={onClose}>×</button>
        )}
      </div>
      {reloadProjectId ? (
        <>
          <p>Project saved. The canvas couldn’t load.</p>
          {canSwitch && (
            <button type="button" className="sos-btn" disabled={busy} onClick={() => onChoose({ projectId: reloadProjectId })}>
              Retry opening canvas
            </button>
          )}
        </>
      ) : creating ? (
        <form onSubmit={(event) => {
          event.preventDefault();
          if (!busy && name.trim()) onChoose({ name: name.trim() });
        }}>
          <label htmlFor="sos-project-title">Project name</label>
          <input
            id="sos-project-title"
            value={name}
            maxLength={100}
            required
            autoFocus
            placeholder="Onboarding flow"
            disabled={busy}
            onChange={(event) => { setName(event.target.value); clearError(); }}
          />
          <div className="sos-gallery-row">
            <button type="button" className="sos-btn" disabled={busy} onClick={() => setForm(false)}>Cancel</button>
            <button className="sos-btn sos-btn-primary" disabled={busy || !name.trim()}>
              {busy ? "Creating…" : "Create project"}
            </button>
          </div>
        </form>
      ) : !projects.length ? (
        <p>{canCreate ? "Create your first project to start a blank canvas here." : "Open Studio OS in your browser to start a project."}</p>
      ) : !canSwitch ? (
        <p>Ask your agent to open a project, or continue in your browser.</p>
      ) : (
        <>
          {projects.length > 6 && (
            <input
              type="search"
              aria-label="Find a project"
              placeholder="Find a project"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          )}
          <div className="sos-project-grid">
            {recent.map(({ id, name, slug, updatedAt }) => (
              <button
                type="button"
                key={id}
                title={slug ? name + " · " + slug : name}
                data-project-id={id}
                className="sos-project-card"
                aria-current={currentId === id}
                disabled={busy}
                onClick={() => currentId === id ? onClose() : onChoose({ projectId: id })}
              >
                <span className="sos-project-mark" aria-hidden="true">{Array.from(name)[0]?.toUpperCase()}</span>
                <span className="sos-project-meta">
                  <strong>{name}</strong>
                  <span>{currentId === id ? "Current project" : updatedAt
                    ? new Date(updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
                    : slug || id}</span>
                </span>
              </button>
            ))}
          </div>
          {!recent.length && <p>No projects match your search.</p>}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {!currentId && browserUrl && (
        <a
          href={browserUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onOpenBrowser ? (event) => { event.preventDefault(); onOpenBrowser(); } : undefined}
        >
          Open in browser
        </a>
      )}
    </section>
  );
  if (!currentId) return <div className="sos-gallery-page">{contents}</div>;

  // Keep the live canvas mounted while browsing so cancelling preserves the editor session.
  return (
    <dialog
      className="sos-gallery-dialog"
      ref={dialog}
      aria-labelledby="sos-gallery-heading"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      {contents}
    </dialog>
  );
}
