import * as React from "react";

export interface EditorIconProps {
  size?: number;
  strokeWidth?: number;
  className?: string;
}

function createSvgProps(size: number, strokeWidth: number, className?: string) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 14 14",
    fill: "none",
    stroke: "currentColor",
    strokeWidth,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className,
    "aria-hidden": true as const,
  };
}

/** Panel frame with a left rail divider at x=5 */
export function IconPanelLeft({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2" width="11" height="10" />
      <line x1="5" y1="2" x2="5" y2="12" />
    </svg>
  );
}

/** Panel frame with a right rail divider at x=9 */
export function IconPanelRight({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2" width="11" height="10" />
      <line x1="9" y1="2" x2="9" y2="12" />
    </svg>
  );
}

/** Plus sign */
export function IconPlus({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M7 3v8M3 7h8" />
    </svg>
  );
}

/** Artboard: a short name-label stroke above a full frame, after the tab slat in the logo */
export function IconArtboardFrame({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M1.5 1.5h4" />
      <rect x="1.5" y="4" width="11" height="8.5" />
    </svg>
  );
}

/** Two full-width slats stacked vertically (vertical auto-layout), after the logo slats */
export function IconStackV({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2.5" width="11" height="3.5" />
      <rect x="1.5" y="8" width="11" height="3.5" />
    </svg>
  );
}

/** Two side-by-side columns (horizontal auto-layout) */
export function IconStackH({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2" y="2.5" width="4" height="9" />
      <rect x="8" y="2.5" width="4" height="9" />
    </svg>
  );
}

/** 2×2 cells (CSS grid) */
export function IconGrid4({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2" y="2" width="4" height="4" />
      <rect x="8" y="2" width="4" height="4" />
      <rect x="2" y="8" width="4" height="4" />
      <rect x="8" y="8" width="4" height="4" />
    </svg>
  );
}

/** Single square frame (generic container) */
export function IconFrameBox({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2" y="2" width="10" height="10" />
    </svg>
  );
}

/** Serif `T` with a foot */
export function IconTextSerif({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M3 3.5v-1h8v1M7 2.5v9M5.5 11.5h3" />
    </svg>
  );
}

/** Image frame with a sun dot and a straight-segment horizon */
export function IconImageHorizon({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2" y="2.5" width="10" height="9" />
      <circle cx="5" cy="5.5" r="0.9" fill="currentColor" stroke="none" />
      <path d="M2.5 10.5 5.5 7.5l2 2 1.5-1.5 2.5 2.5" />
    </svg>
  );
}

/** Button rect with a short centred label stroke */
export function IconButtonCapsule({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="4" width="11" height="6" />
      <line x1="5" y1="7" x2="9" y2="7" />
    </svg>
  );
}

/** Horizontal rule with end ticks */
export function IconDividerLine({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M1.5 7h11M1.5 5v4M12.5 5v4" />
    </svg>
  );
}

/** Input frame with a text cursor tick */
export function IconInputField({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="3.5" width="11" height="7" />
      <line x1="4.5" y1="5.5" x2="4.5" y2="8.5" />
    </svg>
  );
}

/** Pen-tool nib built from straight segments, with a slit, a node dot and a base bar (`svg` / `icon`) */
export function IconVectorPen({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M7 1.5 10.5 6.5 9 10H5L3.5 6.5Z" />
      <line x1="7" y1="1.5" x2="7" y2="5.5" />
      <circle cx="7" cy="6.5" r="0.9" fill="currentColor" stroke="none" />
      <line x1="5" y1="12.5" x2="9" y2="12.5" />
    </svg>
  );
}

/** Monitor screen with a stand bar */
export function IconDesktopDevice({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2" width="11" height="8" />
      <line x1="4.5" y1="12" x2="9.5" y2="12" />
    </svg>
  );
}

/** Phone outline */
export function IconMobileDevice({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="4" y="1.5" width="6" height="11" />
    </svg>
  );
}

/** Pointer arrow */
export function IconCursorArrow({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 2l3.8 10 1.4-4 4-1.4L2.5 2Z" />
    </svg>
  );
}

/** Pan hand drawn as one path: four fingers of varied length with flat tips, a palm and a thumb */
export function IconHandPalm({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M4.5 9V3.8q0-.8.8-.8h.4q.8 0 .8.8V6.5V2.3q0-.8.8-.8h.4q.8 0 .8.8V6V3.3q0-.8.8-.8h.4q.8 0 .8.8V6.5V4.8q0-.8.8-.8h.4q.8 0 .8.8V8.5a4 4 0 0 1-4 4H7.2q-1.6 0-2.6-1L1.6 8.9a.9.9 0 0 1 1.3-1.3L4.5 9.2" />
    </svg>
  );
}

/** Miniature Studio OS mark for Direction / Refine / generate: a short tab slat over two full-width slats, filled */
export function IconSparkDiamond({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2.5" width="5.5" height="2" rx="0.3" fill="currentColor" stroke="none" />
      <rect x="1.5" y="6" width="11" height="2" rx="0.3" fill="currentColor" stroke="none" />
      <rect x="1.5" y="9.5" width="11" height="2" rx="0.3" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Undo arrow: hook back to the left */
export function IconUndoArrow({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 5.5h6a3 3 0 1 1 0 6H6M5 3 2.5 5.5 5 8" />
    </svg>
  );
}

/** Redo arrow: hook forward to the right */
export function IconRedoArrow({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M11.5 5.5h-6a3 3 0 1 0 0 6H8M9 3l2.5 2.5L9 8" />
    </svg>
  );
}

/** Four separate edges (per-side padding toggle) */
export function IconPaddingSides({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M3.5 2h7M3.5 12h7M2 3.5v7M12 3.5v7" />
    </svg>
  );
}

/** Crescent moon (dark theme) */
export function IconMoonMinimal({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M11.8 8.6A5.1 5.1 0 0 1 5.4 2.2a5.1 5.1 0 1 0 6.4 6.4Z" />
    </svg>
  );
}

/** Sun: small disc with eight short rays set well apart from it (light theme) */
export function IconSunMinimal({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <circle cx="7" cy="7" r="2" />
      <path d="M7 1.5v1M7 11.5v1M1.5 7h1M11.5 7h1M3.1 3.1l.7.7M10.2 10.2l.7.7M10.9 3.1l-.7.7M3.8 10.2l-.7.7" />
    </svg>
  );
}

/** Monitor on a stand (system theme) */
export function IconMonitorMinimal({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2" width="11" height="7.5" />
      <path d="M7 9.5v2.5M4.5 12h5" />
    </svg>
  );
}

/** Settings: two slider rails, each with a rectangular knob, after the logo slats */
export function IconSettings({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M1.5 4.5h5M10.5 4.5h2M1.5 9.5h2M7.5 9.5h5" />
      <rect x="6.5" y="3" width="4" height="3" />
      <rect x="3.5" y="8" width="4" height="3" />
    </svg>
  );
}
