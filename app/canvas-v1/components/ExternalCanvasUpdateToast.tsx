"use client";

type ExternalCanvasUpdateToastProps = {
  visible: boolean;
  message?: string;
  /** Text of the action button. "OK" when the toast reports a finished merge. */
  actionLabel?: string;
  onReload: () => void;
  onDismiss: () => void;
};

export function ExternalCanvasUpdateToast({
  visible,
  message = "Canvas updated externally",
  actionLabel = "Reload",
  onReload,
  onDismiss,
}: ExternalCanvasUpdateToastProps) {
  // The live region stays mounted so a screen reader announces the message when it appears.
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: "fixed",
        bottom: 48,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 9999,
      }}
    >
      {visible ? (
        <div
          data-external-canvas-toast="true"
          style={{
            backgroundColor: "#1A1A1A",
            color: "#FFFFFF",
            fontSize: 12,
            lineHeight: 1.4,
            borderRadius: 4,
            padding: "8px 12px",
            display: "flex",
            alignItems: "center",
            gap: 12,
            width: "max-content",
            maxWidth: "min(560px, calc(100vw - 32px))",
            boxShadow: "0 4px 16px rgba(0,0,0,0.18)",
          }}
        >
          <span style={{ minWidth: 0 }}>{message}</span>
          <button
            type="button"
            onClick={onReload}
            style={{
              backgroundColor: "#4B57DB",
              color: "#FFFFFF",
              border: "none",
              borderRadius: 4,
              padding: "4px 10px",
              fontSize: 12,
              cursor: "pointer",
              flexShrink: 0,
              whiteSpace: "nowrap",
            }}
          >
            {actionLabel}
          </button>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss"
            style={{
              background: "transparent",
              border: "none",
              color: "#A0A0A0",
              fontSize: 16,
              lineHeight: 1,
              cursor: "pointer",
              padding: 0,
              flexShrink: 0,
            }}
          >
            ×
          </button>
        </div>
      ) : null}
    </div>
  );
}
