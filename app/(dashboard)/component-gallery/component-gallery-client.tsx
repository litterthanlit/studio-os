"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import {
  Layout,
  Columns2,
  Grid3x3,
  Quote,
  Award,
  Megaphone,
  PanelBottom,
  Box,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getBuiltinMasters } from "@/lib/canvas/component-builtins";
import { createTemplateById, getTemplateList } from "@/lib/canvas/design-component-library";
import { DesignNodeIframePreview } from "@/app/canvas-v1/components/DesignNodeIframePreview";
import type { ComponentMaster, DesignNode } from "@/lib/canvas/design-node";

const BUILTIN_ICONS: Record<string, React.ElementType> = {
  "builtin-hero": Layout,
  "builtin-split": Columns2,
  "builtin-features": Grid3x3,
  "builtin-quote": Quote,
  "builtin-proof": Award,
  "builtin-cta": Megaphone,
  "builtin-footer": PanelBottom,
};

type LightboxEntry = {
  id: string;
  name: string;
  category: string;
  node: DesignNode;
  variant: "section" | "primitive";
};

function GalleryLightbox({
  entry,
  onClose,
}: {
  entry: LightboxEntry;
  onClose: () => void;
}) {
  const closeRef = React.useRef<HTMLButtonElement>(null);

  React.useEffect(() => {
    closeRef.current?.focus();
  }, [entry.id]);

  React.useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const isSection = entry.variant === "section";

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center p-4 sm:p-6"
      role="presentation"
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/55" aria-hidden />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="gallery-lightbox-title"
        className={cn(
          "relative z-10 flex w-full max-w-[min(1120px,calc(100vw-24px))] max-h-[min(92vh,880px)] flex-col overflow-hidden rounded-[6px] border border-[var(--border-control,var(--border-primary))] bg-[var(--card-bg)] shadow-[var(--shadow-lg)]"
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="min-w-0 pr-2">
            <h2 id="gallery-lightbox-title" className="truncate text-[16px] font-medium tracking-[-0.02em] text-[var(--text-primary)]">
              {entry.name}
            </h2>
            <p className="mt-0.5 text-[11px] font-mono uppercase tracking-[0.06em] text-[var(--text-muted)]">{entry.category}</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]"
            aria-label="Close preview"
          >
            <X size={18} strokeWidth={1.5} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-[var(--page-bg,var(--bg-secondary))] p-4 sm:p-5">
          <DesignNodeIframePreview
            node={entry.node}
            height={isSection ? 520 : 380}
            contentWidth={isSection ? 1200 : 800}
            contentHeight={isSection ? 620 : 420}
            title={`Preview: ${entry.name}`}
            className="mx-auto max-w-full border border-[var(--border-subtle)] bg-[var(--bg-primary)] shadow-sm"
          />
          <p className="mx-auto mt-3 max-w-2xl text-center text-[12px] text-[var(--text-secondary)]">
            Click outside or press Escape to close.
          </p>
        </div>
      </div>
    </div>
  );
}

export function ComponentGalleryPageClient() {
  const [search, setSearch] = React.useState("");
  const [lightbox, setLightbox] = React.useState<LightboxEntry | null>(null);
  const [portalEl, setPortalEl] = React.useState<HTMLElement | null>(null);

  React.useEffect(() => {
    setPortalEl(document.body);
  }, []);

  React.useEffect(() => {
    if (!lightbox) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setLightbox(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);

  const builtinMasters = React.useMemo(() => getBuiltinMasters(), []);

  const staticPrimitiveTemplates = React.useMemo(() => {
    return getTemplateList()
      .filter((t) => t.category === "Primitives")
      .map((t) => {
        const comp = createTemplateById(t.id);
        if (!comp) return null;
        return { id: t.id, name: t.name, category: t.category, node: comp.node };
      })
      .filter((x): x is NonNullable<typeof x> => x != null);
  }, []);

  const matchSearch = (name: string) =>
    !search || name.toLowerCase().includes(search.toLowerCase());

  const filteredBuiltins = builtinMasters.filter((m) => matchSearch(m.name));
  const filteredPrimitives = staticPrimitiveTemplates.filter((t) => matchSearch(t.name));

  function openBuiltin(m: ComponentMaster) {
    setLightbox({
      id: m.id,
      name: m.name,
      category: m.category,
      node: m.tree,
      variant: "section",
    });
  }

  function openPrimitive(t: { id: string; name: string; category: string; node: DesignNode }) {
    setLightbox({
      id: t.id,
      name: t.name,
      category: t.category,
      node: t.node,
      variant: "primitive",
    });
  }

  const cardInteractive =
    "cursor-pointer transition-[border-color,box-shadow] hover:border-[var(--border-hover)] hover:shadow-[0_8px_30px_rgba(75,87,219,0.08)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#4B57DB]";

  return (
    <div className="max-w-6xl">
      <div className="mb-8 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[22px] font-medium tracking-[-0.02em] text-[var(--text-primary)]">Component gallery</h1>
          <p className="mt-1 max-w-xl text-[13px] text-[var(--text-secondary)]">
            Visual catalog of built-in section templates and UI primitives. Insert them from the canvas component library or the + bar between sections.
          </p>
        </div>
        <Link
          href="/canvas-v1"
          className="inline-flex shrink-0 items-center justify-center rounded-[4px] bg-[#4B57DB] px-4 py-2 text-[12px] font-medium text-white transition-colors hover:bg-[#3D49C7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#4B57DB]"
        >
          Open canvas
        </Link>
      </div>

      <div className="mb-6">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by name…"
          className="w-full max-w-md rounded-[4px] border border-[var(--border-control,var(--border-primary))] bg-[var(--bg-input)] px-3 py-2 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[#4B57DB] focus:ring-2 focus:ring-[#4B57DB]/20"
        />
      </div>

      <section className="mb-12">
        <h2 className="mono-kicker mb-4">Section templates</h2>
        <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
          {filteredBuiltins.map((m) => {
            const Icon = BUILTIN_ICONS[m.id] ?? Layout;
            return (
              <article
                key={m.id}
                role="button"
                tabIndex={0}
                className={cn(
                  "flex flex-col overflow-hidden rounded-[6px] border border-[var(--border-control,var(--border-primary))] bg-[var(--card-bg)]",
                  cardInteractive
                )}
                onClick={() => openBuiltin(m)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    openBuiltin(m);
                  }
                }}
                aria-label={`Open preview: ${m.name}`}
              >
                <DesignNodeIframePreview
                  node={m.tree}
                  height={200}
                  contentWidth={1200}
                  contentHeight={480}
                  title={`Preview: ${m.name}`}
                  className="pointer-events-none rounded-none border-0 border-b border-[var(--border-subtle)] bg-[var(--bg-primary)]"
                />
                <div className="flex items-start gap-3 p-4">
                  <Icon size={18} strokeWidth={1.5} className="mt-0.5 shrink-0 text-[var(--text-muted)]" />
                  <div className="min-w-0">
                    <div className="text-[15px] font-medium text-[var(--text-primary)]">{m.name}</div>
                    <div className="mt-1 font-mono text-[11px] uppercase text-[var(--text-muted)]">{m.category}</div>
                    <div className="mt-2 text-[11px] font-medium text-[var(--button-secondary-text)]">Click to enlarge</div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
        {filteredBuiltins.length === 0 && (
          <p className="py-8 text-[13px] text-[var(--text-muted)]">No templates match your search.</p>
        )}
      </section>

      <section>
        <h2 className="mono-kicker mb-4">Primitives</h2>
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {filteredPrimitives.map((t) => (
            <article
              key={t.id}
              role="button"
              tabIndex={0}
              className={cn(
                "flex flex-col overflow-hidden rounded-[6px] border border-[var(--border-control,var(--border-primary))] bg-[var(--card-bg)]",
                cardInteractive
              )}
              onClick={() => openPrimitive(t)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  openPrimitive(t);
                }
              }}
              aria-label={`Open preview: ${t.name}`}
            >
              <DesignNodeIframePreview
                node={t.node}
                height={140}
                contentWidth={720}
                contentHeight={260}
                title={`Preview: ${t.name}`}
                className="pointer-events-none rounded-none border-0 border-b border-[var(--border-subtle)] bg-[var(--bg-primary)]"
              />
              <div className="flex items-start gap-3 p-4">
                <Box size={18} strokeWidth={1.5} className="mt-0.5 shrink-0 text-[var(--text-muted)]" />
                <div className="min-w-0">
                  <div className="text-[15px] font-medium text-[var(--text-primary)]">{t.name}</div>
                  <div className="mt-1 font-mono text-[11px] uppercase text-[var(--text-muted)]">{t.category}</div>
                  <div className="mt-2 text-[11px] font-medium text-[var(--button-secondary-text)]">Click to enlarge</div>
                </div>
              </div>
            </article>
          ))}
        </div>
        {filteredPrimitives.length === 0 && (
          <p className="py-8 text-[13px] text-[var(--text-muted)]">No primitives match your search.</p>
        )}
      </section>

      {portalEl && lightbox
        ? createPortal(<GalleryLightbox entry={lightbox} onClose={() => setLightbox(null)} />, portalEl)
        : null}
    </div>
  );
}
