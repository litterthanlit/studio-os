import { useState } from "react";
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, Layers2, Play } from "lucide-react";
import { orderedOptions } from "@/lib/cloud/layout";
import type { CloudOption, CloudResponse } from "@/lib/cloud/types";
import type { Send } from "./useCloudSession";

export function ideaLetter(index: number) {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

type CompareProps = {
  data: CloudResponse;
  busy: boolean;
  send: Send;
  focus: (id: string | null) => void;
  buildPreviews: (ids: (string | null)[]) => void;
};

// Only the owner launches a preview. Cards without a saved render show the
// agent's description until the owner builds or opens that direction.
export function Compare({ data, busy, send, focus, buildPreviews }: CompareProps) {
  const { session, previews, frame } = data;
  const [drag, setDrag] = useState<{ id: string; revision: number; over?: string }>();
  const images = new Map(
    previews?.filter((p) => p.image.startsWith("data:image/jpeg;base64,")).map((p) => [p.optionId, p.image]),
  );
  if (frame?.image.startsWith("data:image/png;base64,")) images.set(session.activeId, frame.image);
  const ordered = orderedOptions(session);
  const items = [{ id: null, title: "Original", summary: session.route }, ...ordered];
  function move(id: string, index: number) {
    const order = ordered.map((o) => o.id);
    if (busy || index < 0 || index >= order.length || !order.includes(id) || order[index] === id) return;
    order.splice(order.indexOf(id), 1);
    order.splice(index, 0, id);
    void send({ action: "arrange", change: { order } }, session.revision);
  }
  const missing = items
    .filter((o) => !images.has(o.id))
    .slice(0, 3)
    .map((o) => o.id);
  return (
    <section className="ce-compare" aria-label="Screen comparison" data-testid="cloud-comparison">
      <div className="ce-gallery" data-count={items.length}>
        {items.map(({ id, title, summary }, index) => {
          const image = images.get(id);
          const current = session.activeId === id;
          const movable = id !== null && ordered.length > 1;
          const ordinal = session.options.findIndex((o) => o.id === id);
          return (
            <div
              key={id === null ? "original" : "idea-" + id}
              className="ce-card"
              data-movable={movable}
              data-drop={!!drag && drag.over === id && drag.id !== id}
              onDragOver={(e) => {
                if (!drag || !id || drag.revision !== session.revision) return;
                e.preventDefault();
                if (drag.over !== id) setDrag({ ...drag, over: id });
              }}
              onDrop={(e) => {
                if (!drag || !id) return;
                e.preventDefault();
                if (drag.revision === session.revision) move(drag.id, index - 1);
                setDrag(undefined);
              }}
            >
              <button
                type="button"
                className="ce-tile"
                draggable={movable && !busy}
                onDragStart={(e) => {
                  if (!id || busy) return;
                  e.dataTransfer.effectAllowed = "move";
                  setDrag({ id, revision: session.revision });
                }}
                onDragEnd={() => setDrag(undefined)}
                data-testid={id === null ? "cloud-preview-original" : "cloud-preview-" + id}
                onClick={() => focus(id)}
                disabled={busy}
                aria-current={current || undefined}
              >
                <span className="ce-row ce-tile-heading">
                  {id !== null && <span className="ce-letter">{ideaLetter(ordinal)}</span>}
                  <strong className="ce-cut">{title}</strong>
                  {current ? <Check size={15} aria-label="Current" /> : <ArrowUpRight size={15} />}
                </span>
                {image ? (
                  // eslint-disable-next-line @next/next/no-img-element -- Local trusted captures only.
                  <img src={image} alt="" draggable={false} />
                ) : (
                  <span className="ce-placeholder">
                    <span>{summary}</span>
                    <span className="ce-row">
                      <Play size={13} />
                      Build preview
                    </span>
                  </span>
                )}
              </button>
              {movable && (
                <div className="ce-reorder">
                  <button
                    type="button"
                    aria-label={"Move " + title + " earlier"}
                    title="Move earlier"
                    disabled={busy || index === 1}
                    onClick={() => move(id, index - 2)}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label={"Move " + title + " later"}
                    title="Move later"
                    disabled={busy || index === ordered.length}
                    onClick={() => move(id, index)}
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="ce-row ce-gallery-actions">
        {missing.length && items.length <= 6 ? (
          <button
            className="ce-primary"
            data-testid="cloud-build-all"
            disabled={busy}
            onClick={() => buildPreviews(missing)}
          >
            <Play size={14} />
            Build {missing.length} {missing.length === 1 ? "preview" : "previews"}
          </button>
        ) : (
          <span>Choose a direction to shape it.</span>
        )}
      </div>
    </section>
  );
}

export function MixSections({ options, active, disabled, send }: {
  options: CloudOption[];
  active: CloudOption;
  disabled: boolean;
  send: Send;
}) {
  const sections = Array.from(new Set(active.edits.map(edit => edit.section)))
    .filter((name): name is string => !!name && options.some(o => o.id !== active.id && o.edits.some(edit => edit.section === name)));
  if (!sections.length) return null;
  return <div className="ce-remix">
    <h2 className="ce-row"><Layers2 size={15} />Take a section</h2>
    <p>Pick from another idea to create a new version.</p>
    {sections.map(section => <div key={section} className="ce-row ce-section" role="group" aria-label={section}>
      <span>{section}</span>
      <div className="ce-row">
        {options.map((option, index) => {
          if (option.id === active.id || !option.edits.some(edit => edit.section === section)) return null;
          const label = "Use " + section + " from " + ideaLetter(index) + " · " + option.title;
          return <button type="button" key={option.id} aria-label={label} title={label}
            data-testid={"cloud-mix-" + option.id + "-" + section} disabled={disabled}
            onClick={() => send({ action: "mix", section, optionId: option.id })}>
            {ideaLetter(index)}
          </button>;
        })}
      </div>
    </div>)}
  </div>;
}
