"use client";

import * as React from "react";
import * as ReactDOM from "react-dom";
import {
  Layout, Columns2, Grid3x3, Quote, Award, Megaphone, PanelBottom,
} from "lucide-react";
import {
  loadSavedComponents,
  type DesignComponent,
} from "@/lib/canvas/design-component-library";
import { cloneDesignNode, type ComponentMaster, type DesignNode } from "@/lib/canvas/design-node";
import { getBuiltinMasters } from "@/lib/canvas/component-builtins";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";

const BUILTIN_ICONS: Record<string, React.ElementType> = {
  "builtin-hero": Layout,
  "builtin-split": Columns2,
  "builtin-features": Grid3x3,
  "builtin-quote": Quote,
  "builtin-proof": Award,
  "builtin-cta": Megaphone,
  "builtin-footer": PanelBottom,
};

type ComponentQuickPickerProps = {
  anchorRect: DOMRect;
  itemId: string;
  index: number;
  onBrowseAll: () => void;
  onDismiss: () => void;
  onInsert: (node: DesignNode) => void;
};

export function ComponentQuickPicker({
  anchorRect,
  itemId,
  index,
  onBrowseAll,
  onDismiss,
  onInsert,
}: ComponentQuickPickerProps) {
  const dispatch = useCanvasDispatch();
  const components = useCanvasSelector((s) => s.components);
  const isArtboard = useCanvasSelector((s) => s.items.some((item) => item.id === itemId && item.kind === "artboard"));
  const menuRef = React.useRef<HTMLDivElement>(null);

  const builtinMasters: ComponentMaster[] = getBuiltinMasters();
  // Recent user masters (last 3, newest first)
  const recentUserMasters: ComponentMaster[] = components
    .filter((c) => c.source === "user")
    .slice(-3)
    .reverse();
  // Legacy saved components (last 3, newest first)
  const legacySaved: DesignComponent[] = React.useMemo(
    () => loadSavedComponents().slice(-3).reverse(),
    []
  );


  // Position below anchor, centered
  const left = Math.max(8, anchorRect.left + anchorRect.width / 2 - 110);
  const top = anchorRect.bottom + 4;

  // Viewport clamping
  React.useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    if (rect.bottom > window.innerHeight - pad) {
      el.style.top = `${anchorRect.top - rect.height - 4}px`;
    }
    if (rect.right > window.innerWidth - pad) {
      el.style.left = `${window.innerWidth - rect.width - pad}px`;
    }
  }, [anchorRect]);

  // Dismiss on Escape or outside click
  React.useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") onDismiss();
    }
    function handleClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onDismiss();
      }
    }
    window.addEventListener("keydown", handleKey);
    window.addEventListener("mousedown", handleClick, true);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("mousedown", handleClick, true);
    };
  }, [onDismiss]);

  function handleMasterClick(master: ComponentMaster) {
    // The insertion control belongs to a particular page, independently of
    // selection. Only artboards support linked instances.
    if (isArtboard) {
      dispatch({ type: "INSERT_INSTANCE", itemId, index, masterId: master.id });
    } else {
      onInsert(cloneDesignNode(master.tree));
    }
    onDismiss();
  }

  function handleLegacyClick(component: DesignComponent) {
    const cloned = cloneDesignNode(component.node);
    onInsert(cloned);
    if (isArtboard) {
      dispatch({
        type: "CREATE_MASTER",
        itemId,
        nodeId: cloned.id,
        name: component.name,
        category: component.category,
      });
    }
    onDismiss();
  }

  const portalTarget =
    typeof document !== "undefined"
      ? (document.querySelector(".editor-shell") ?? document.body)
      : null;

  if (!portalTarget) return null;

  return ReactDOM.createPortal(
    <div
      ref={menuRef}
      role="menu"
      className="fixed z-[9999] w-[248px] editor-menu p-1"
      style={{ left, top }}
    >
      {/* Built-in Templates */}
      <div className="px-2 py-1">
        <span className="text-[12px] text-[var(--text-muted)]">
          Templates
        </span>
      </div>
      {builtinMasters.map((m) => {
        const Icon = BUILTIN_ICONS[m.id] ?? Layout;
        return (
          <button
            key={m.id}
            type="button"
            role="menuitem"
            onClick={() => handleMasterClick(m)}
            className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 text-left text-[11.5px] text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
          >
            <Icon size={13} strokeWidth={1.5} className="shrink-0 text-[var(--text-muted)]" />
            <span className="flex-1 truncate">{m.name}</span>
            <span className="text-[12px] text-[var(--text-muted)]">
              {m.category}
            </span>
          </button>
        );
      })}

      {/* Recent user masters */}
      {recentUserMasters.length > 0 && (
        <>
          <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]" />
          <div className="px-2 py-1">
            <span className="text-[12px] text-[var(--text-muted)]">
              Project
            </span>
          </div>
          {recentUserMasters.map((m) => (
            <button
              key={m.id}
              type="button"
              role="menuitem"
              onClick={() => handleMasterClick(m)}
              className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 text-left text-[11.5px] text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
            >
              <Layout size={13} strokeWidth={1.5} className="shrink-0 text-[var(--text-muted)]" />
              <span className="flex-1 truncate">{m.name}</span>
              <span className="text-[12px] text-[var(--text-muted)]">
                {m.category}
              </span>
            </button>
          ))}
        </>
      )}

      {/* Legacy saved components */}
      {legacySaved.length > 0 && (
        <>
          <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]" />
          <div className="px-2 py-1">
            <span className="text-[12px] text-[var(--text-muted)]">
              Saved
            </span>
          </div>
          {legacySaved.map((s) => (
            <button
              key={s.id}
              type="button"
              role="menuitem"
              onClick={() => handleLegacyClick(s)}
              className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 text-left text-[11.5px] text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
            >
              <Layout size={13} strokeWidth={1.5} className="shrink-0 text-[var(--text-muted)]" />
              <span className="flex-1 truncate">{s.name}</span>
              {s.projectName && (
                <span className="max-w-[60px] truncate font-mono text-[10px] text-[var(--text-muted)]">
                  {s.projectName}
                </span>
              )}
            </button>
          ))}
        </>
      )}

      {/* Browse All */}
      <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]" />
      <button
        type="button"
        role="menuitem"
        onClick={() => { onBrowseAll(); onDismiss(); }}
        className="flex h-7 w-full cursor-pointer items-center justify-center rounded-[4px] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--accent-text)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
      >
        Browse All...
      </button>
    </div>,
    portalTarget
  );
}
