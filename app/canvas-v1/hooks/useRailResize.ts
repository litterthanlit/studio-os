import * as React from "react";

type RailResizeOptions = {
  side: "left" | "right";
  storageKey: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
};

export function useRailResize({
  side,
  storageKey,
  defaultWidth,
  minWidth,
  maxWidth,
}: RailResizeOptions) {
  const [width, setWidth] = React.useState(defaultWidth);
  const [resizing, setResizing] = React.useState(false);
  const dragRef = React.useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const direction = side === "left" ? 1 : -1;
  const clamp = React.useCallback(
    (value: number) => Math.min(maxWidth, Math.max(minWidth, Math.round(value))),
    [maxWidth, minWidth],
  );

  React.useEffect(() => {
    try {
      const stored = Number(window.localStorage.getItem(storageKey));
      if (Number.isFinite(stored) && stored > 0) setWidth(clamp(stored));
    } catch {
      // Resizing still works when storage is unavailable.
    }
  }, [clamp, storageKey]);

  function commit(next: number) {
    const clamped = clamp(next);
    setWidth(clamped);
    try {
      window.localStorage.setItem(storageKey, String(clamped));
    } catch {
      // The current session still retains the new width.
    }
  }

  function endDrag(event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    dragRef.current = null;
    setResizing(false);
    if (cancelled) setWidth(drag.startWidth);
    else commit(drag.startWidth + (event.clientX - drag.startX) * direction);
  }

  return {
    width,
    resizing,
    handleProps: {
      role: "separator",
      tabIndex: 0,
      "aria-orientation": "vertical" as const,
      "aria-valuemin": minWidth,
      "aria-valuemax": maxWidth,
      "aria-valuenow": width,
      title: "Drag or use arrow keys to resize. Double-click or press Enter to reset.",
      onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
        if (event.button !== 0 || dragRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
        setResizing(true);
      },
      onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        if (!drag || event.pointerId !== drag.pointerId) return;
        setWidth(clamp(drag.startWidth + (event.clientX - drag.startX) * direction));
      },
      onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => endDrag(event, false),
      onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => endDrag(event, true),
      onLostPointerCapture: (event: React.PointerEvent<HTMLDivElement>) => endDrag(event, true),
      onDoubleClick: () => commit(defaultWidth),
      onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
        if (dragRef.current || event.altKey || event.ctrlKey || event.metaKey) return;
        let next: number;
        switch (event.key) {
          case "ArrowLeft": next = width - 10 * direction; break;
          case "ArrowRight": next = width + 10 * direction; break;
          case "Home": next = minWidth; break;
          case "End": next = maxWidth; break;
          case "Enter": next = defaultWidth; break;
          default: return;
        }
        event.preventDefault();
        event.stopPropagation();
        commit(next);
      },
    },
  };
}
