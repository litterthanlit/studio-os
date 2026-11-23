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
    strokeLinecap: "square" as const,
    strokeLinejoin: "round" as const,
    className,
    "aria-hidden": true as const,
  };
}

/** Panel frame with a left rail divider at x=5 */
export function IconPanelLeft({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2" width="11" height="10" />
      <line x1="5" y1="2" x2="5" y2="12" />
    </svg>
  );
}

/** Panel frame with a right rail divider at x=9 */
export function IconPanelRight({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2" width="11" height="10" />
      <line x1="9" y1="2" x2="9" y2="12" />
    </svg>
  );
}

/** Plus sign */
export function IconPlus({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M7 3v8M3 7h8" />
    </svg>
  );
}

/** `#` frame glyph: a large middle square with short overhangs past each crossing */
export function IconArtboardFrame({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M3.5 2v10M10.5 2v10M2 3.5h10M2 10.5h10" />
    </svg>
  );
}

/** Two full-width slats stacked vertically (vertical auto-layout), after the logo slats */
export function IconStackV({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2.5" width="11" height="3.5" />
      <rect x="1.5" y="8" width="11" height="3.5" />
    </svg>
  );
}

/** Two side-by-side columns (horizontal auto-layout) */
export function IconStackH({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2" y="2.5" width="4" height="9" />
      <rect x="8" y="2.5" width="4" height="9" />
    </svg>
  );
}

/** 2×2 cells (CSS grid) */
export function IconGrid4({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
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
export function IconFrameBox({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2" y="2" width="10" height="10" />
    </svg>
  );
}

/** Serif `T` with a foot */
export function IconTextSerif({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M3 3.5v-1h8v1M7 2.5v9M5.5 11.5h3" />
    </svg>
  );
}

/** Image frame with a sun dot and a straight-segment horizon */
export function IconImageHorizon({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2" y="2.5" width="10" height="9" />
      <circle cx="5" cy="5.5" r="0.9" fill="currentColor" stroke="none" />
      <path d="M2.5 10.5 5.5 7.5l2 2 1.5-1.5 2.5 2.5" />
    </svg>
  );
}

/** Button rect with a short centred label stroke */
export function IconButtonCapsule({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="4" width="11" height="6" />
      <line x1="5" y1="7" x2="9" y2="7" />
    </svg>
  );
}

/** Horizontal rule with end ticks */
export function IconDividerLine({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M1.5 7h11M1.5 5v4M12.5 5v4" />
    </svg>
  );
}

/** Input frame with a text cursor tick */
export function IconInputField({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="3.5" width="11" height="7" />
      <line x1="4.5" y1="5.5" x2="4.5" y2="8.5" />
    </svg>
  );
}

/** Pen-tool nib built from straight segments, with a slit, a node dot and a base bar (`svg` / `icon`) */
export function IconVectorPen({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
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
export function IconDesktopDevice({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2" width="11" height="8" />
      <line x1="4.5" y1="12" x2="9.5" y2="12" />
    </svg>
  );
}

/** Phone outline */
export function IconMobileDevice({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="4" y="1.5" width="6" height="11" />
    </svg>
  );
}

/** Pointer arrow */
export function IconCursorArrow({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 2l3.8 10 1.4-4 4-1.4L2.5 2Z" />
    </svg>
  );
}

/** Pan hand: one outline with four round-tipped fingers of varied length and a thumb angled out */
export function IconHandPalm({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M3.75 8.25L4.5 6.5V4a1 1 0 0 1 2 0V7V2.5a1 1 0 0 1 2 0V7V3a1 1 0 0 1 2 0V7V4.5a1 1 0 0 1 2 0V9a3.5 3.5 0 0 1-3.5 3.5H8a3.5 3.5 0 0 1-2.8-1.4L1.7 7.6a1 1 0 0 1 1.5-1.3Z" />
    </svg>
  );
}

/** Prompt for Direction: a box holding a `>` caret and an underscore cursor */
export function IconPrompt({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2.5" width="11" height="9" />
      <path d="M4 5.5 5.5 7 4 8.5M7 8.5h3" />
    </svg>
  );
}

/** Undo arrow: straight run to the right, tight corners, back along the bottom; arrowhead at left */
export function IconUndoArrow({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M3.5 5.5h7a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H6M5 3 2.5 5.5 5 8" />
    </svg>
  );
}

/** Redo arrow: mirror of the undo arrow, arrowhead at right */
export function IconRedoArrow({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M10.5 5.5h-7a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1H8M9 3l2.5 2.5L9 8" />
    </svg>
  );
}

/** Four separate edges (per-side padding toggle) */
export function IconPaddingSides({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M3.5 2h7M3.5 12h7M2 3.5v7M12 3.5v7" />
    </svg>
  );
}

/** Crescent moon (dark theme) */
export function IconMoonMinimal({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M11.8 8.6A5.1 5.1 0 0 1 5.4 2.2a5.1 5.1 0 1 0 6.4 6.4Z" />
    </svg>
  );
}

/** Sun: disc with eight short rays set apart from it (light theme) */
export function IconSunMinimal({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <circle cx="7" cy="7" r="2.5" />
      <path d="M7 1.5v1M7 11.5v1M1.5 7h1M11.5 7h1M3.1 3.1l.7.7M10.2 10.2l.7.7M10.9 3.1l-.7.7M3.8 10.2l-.7.7" />
    </svg>
  );
}

/** Monitor on a stand (system theme) */
export function IconMonitorMinimal({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2" width="11" height="7.5" />
      <path d="M7 9.5v2.5M4.5 12h5" />
    </svg>
  );
}

/** Share: open-top box with an arrow rising out of it */
export function IconShare({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 7.5v5h9v-5M7 2.5V9M4.5 4 7 1.5 9.5 4" />
    </svg>
  );
}

/** Export: arrow pointing down into an open tray */
export function IconExport({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M7 1.5V8M4 6l3 3 3-3M2 9.5v3h10v-3" />
    </svg>
  );
}

/** Help: question mark in a circle */
export function IconHelp({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <circle cx="7" cy="7" r="5.5" />
      <path d="M5.25 5.75a1.75 1.75 0 0 1 3.5 0c0 1.25-1.75 1.5-1.75 2.25M7 10h.01" />
    </svg>
  );
}

/** Settings: a gear ring of eight flat teeth around a round hub */
export function IconSettings({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M5.81 2.56L6.06 1.07L7.94 1.07L8.19 2.56A4.6 4.6 0 0 1 9.3 3.02L10.53 2.15L11.85 3.47L10.98 4.7A4.6 4.6 0 0 1 11.44 5.81L12.93 6.06L12.93 7.94L11.44 8.19A4.6 4.6 0 0 1 10.98 9.3L11.85 10.53L10.53 11.85L9.3 10.98A4.6 4.6 0 0 1 8.19 11.44L7.94 12.93L6.06 12.93L5.81 11.44A4.6 4.6 0 0 1 4.7 10.98L3.47 11.85L2.15 10.53L3.02 9.3A4.6 4.6 0 0 1 2.56 8.19L1.07 7.94L1.07 6.06L2.56 5.81A4.6 4.6 0 0 1 3.02 4.7L2.15 3.47L3.47 2.15L4.7 3.02A4.6 4.6 0 0 1 5.81 2.56Z" />
      <circle cx="7" cy="7" r="2" />
    </svg>
  );
}
