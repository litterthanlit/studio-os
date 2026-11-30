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
    strokeLinecap: "butt" as const,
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
      <path d="M7 2.5v9M2.5 7h9" />
    </svg>
  );
}

/** Four-corner viewfinder frame with centered side gaps */
export function IconArtboardFrame({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 5.9V2.8A0.8 0.8 0 0 1 2.8 2H5.9" />
      <path d="M8.1 2H11.2A0.8 0.8 0 0 1 12 2.8V5.9" />
      <path d="M12 8.1V11.2A0.8 0.8 0 0 1 11.2 12H8.1" />
      <path d="M5.9 12H2.8A0.8 0.8 0 0 1 2 11.2V8.1" />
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

/** Text */
export function IconTextSerif({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 4.2V2.8A0.8 0.8 0 0 1 3.3 2h7.4a0.8 0.8 0 0 1 0.8 0.8v1.4M7 2v10M5.2 12h3.6" />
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
      <path d="M1.5 7h11M1.5 4.5v5M12.5 4.5v5" />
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

/** Pen-tool nib filling the live area, with a slit and a node dot */
export function IconVectorPen({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M7 2l3.7 5.08a1 1 0 0 1 .14.91L9.5 12h-5L3.16 7.99a1 1 0 0 1 .14-.91Z" />
      <path d="M7 2v4" />
      <circle cx="7" cy="7.5" r="0.9" fill="currentColor" stroke="none" />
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
      <path d="M2.5 2 5.6 11.2l1.7-3.9 3.9-1.7Z" />
    </svg>
  );
}

/** Pan hand: open palm with four round-tipped fingers and an angled thumb */
export function IconHandPalm({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)} strokeLinecap="round" strokeLinejoin="round">
      <path d="M4.6 7.8V3.4a0.95 0.95 0 0 1 1.9 0V6.5" />
      <path d="M6.5 3.4V2.3a0.95 0.95 0 0 1 1.9 0V6.5" />
      <path d="M8.4 3.1a0.95 0.95 0 0 1 1.9 0V6.9" />
      <path d="M10.3 4.8a0.9 0.9 0 0 1 1.8 0V8.4a3.8 3.8 0 0 1-3.8 3.8H6.9a3.1 3.1 0 0 1-2.55-1.34L2.25 7.9a0.92 0.92 0 0 1 1.48-1.08L4.6 7.8" />
    </svg>
  );
}

/**
 * Direction prompt: a `>` caret, a typed slat aligned near its lower arm (`>_`),
 * and the Studio OS mark's full-width base slat below.
 */
export function IconPrompt({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 3 6 5.5 2 8" />
      <path d="M6.5 7.5h5.5M2 11h10" />
    </svg>
  );
}

/** Undo arrow: straight run to the right, tight corners, back along the bottom; arrowhead at left */
export function IconUndoArrow({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 5.5h8a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5.5M5.35 2.65 2.5 5.5l2.85 2.85" />
    </svg>
  );
}

/** Redo arrow: mirror of the undo arrow, arrowhead at right */
export function IconRedoArrow({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M11.5 5.5h-8a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h5M8.65 2.65l2.85 2.85-2.85 2.85" />
    </svg>
  );
}

/** Four separate edges: edit padding per side */
export function IconPaddingSides({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M3.5 2.5h7M3.5 11.5h7M2.5 3.5v7M11.5 3.5v7" />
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
      <path d="M7 1v2M7 11v2M1 7h2M11 7h2M2.7 2.7l1.2 1.2M10.1 10.1l1.2 1.2M11.3 2.7l-1.2 1.2M3.9 10.1l-1.2 1.2" />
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
      <path d="M2.5 7v5.5h9V7M7 1.5v8M4.15 4.35 7 1.5l2.85 2.85" />
    </svg>
  );
}

/** Export: arrow pointing down into an open tray */
export function IconExport({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M7 1v8M3.65 5.65 7 9l3.35-3.35M2 9v3.5h10V9" />
    </svg>
  );
}

/** Help: question mark in a circle; the dot is a filled circle because a zero-length butt-capped segment draws nothing */
export function IconHelp({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <circle cx="7" cy="7" r="5.5" />
      <path d="M5.25 5.75a1.75 1.75 0 0 1 3.5 0c0 1.25-1.75 1.5-1.75 2.25" />
      <circle cx="7" cy="10" r="0.6" fill="currentColor" stroke="none" />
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

// ─── Inspector glyphs (inspector rebuild, step 1) ──────────────────────────

/** Rotation: a baseline and a leg meeting at an angle, with an arc between them */
export function IconRotation({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 11.5h10M2.5 11.5 9.3 2.6" />
      <path d="M6 11.5a3.5 3.5 0 0 0-1-2.5" />
    </svg>
  );
}

/** Aspect ratio locked: two chain links joined by a bar */
export function IconRatioLock({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M5.5 8.5 4.75 9.25a1.77 1.77 0 0 1-2.5-2.5L4.5 4.5a1.77 1.77 0 0 1 2.5 0" />
      <path d="M8.5 5.5l.75-.75a1.77 1.77 0 0 1 2.5 2.5L9.5 9.5a1.77 1.77 0 0 1-2.5 0" />
      <path d="M5.5 8.5l3-3" />
    </svg>
  );
}

/** Aspect ratio unlocked: the two chain links with a slash instead of the bar */
export function IconRatioUnlink({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M5.5 8.5 4.75 9.25a1.77 1.77 0 0 1-2.5-2.5L4.5 4.5a1.77 1.77 0 0 1 2.5 0" />
      <path d="M8.5 5.5l.75-.75a1.77 1.77 0 0 1 2.5 2.5L9.5 9.5a1.77 1.77 0 0 1-2.5 0" />
      <path d="M2 2l10 10" />
    </svg>
  );
}

/** Vertical stack: two slats one above the other */
export function IconFlowColumn({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2.5" y="2.5" width="9" height="3.5" />
      <rect x="2.5" y="8" width="9" height="3.5" />
    </svg>
  );
}

/** Horizontal stack: two columns side by side */
export function IconFlowRow({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2.5" y="2.5" width="3.5" height="9" />
      <rect x="8" y="2.5" width="3.5" height="9" />
    </svg>
  );
}

/** Grid layout: 2x2 cells */
export function IconFlowGrid({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2.5" y="2.5" width="3.5" height="3.5" />
      <rect x="8" y="2.5" width="3.5" height="3.5" />
      <rect x="2.5" y="8" width="3.5" height="3.5" />
      <rect x="8" y="8" width="3.5" height="3.5" />
    </svg>
  );
}

/** Gap between columns: two uprights with a measure between */
export function IconGapColumn({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 2v10M11.5 2v10M4.5 7h5" />
    </svg>
  );
}

/** Gap between rows: two rules with a measure between */
export function IconGapRow({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 2.5h10M2 11.5h10M7 4.5v5" />
    </svg>
  );
}

/** Top padding: an edge above a box */
export function IconPadTop({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 2.5h9" />
      <rect x="4.5" y="5.5" width="5" height="5" />
    </svg>
  );
}

/** Right padding: an edge right of a box */
export function IconPadRight({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M11.5 2.5v9" />
      <rect x="3.5" y="4.5" width="5" height="5" />
    </svg>
  );
}

/** Bottom padding: an edge below a box */
export function IconPadBottom({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 11.5h9" />
      <rect x="4.5" y="3.5" width="5" height="5" />
    </svg>
  );
}

/** Left padding: an edge left of a box */
export function IconPadLeft({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 2.5v9" />
      <rect x="5.5" y="4.5" width="5" height="5" />
    </svg>
  );
}

/** Corner radius: one rounded corner */
export function IconRadius({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 11.5V7a4.5 4.5 0 0 1 4.5-4.5h4.5" />
    </svg>
  );
}

/** Radius per corner: four separate rounded corners */
export function IconRadiusCorners({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 6V4.5a2 2 0 0 1 2-2H6M8 2.5h1.5a2 2 0 0 1 2 2V6M11.5 8v1.5a2 2 0 0 1-2 2H8M6 11.5H4.5a2 2 0 0 1-2-2V8" />
    </svg>
  );
}

/** Opacity: a circle, half filled */
export function IconOpacity({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M7 2.5a4.5 4.5 0 0 1 0 9Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Visible: an eye */
export function IconEye({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M1.5 7S3.5 3 7 3s5.5 4 5.5 4-2 4-5.5 4S1.5 7 1.5 7Z" />
      <circle cx="7" cy="7" r="1.75" />
    </svg>
  );
}

/** Hidden: the eye struck through */
export function IconEyeOff({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M1.5 7S3.5 3 7 3s5.5 4 5.5 4-2 4-5.5 4S1.5 7 1.5 7Z" />
      <path d="M2.5 2.5l9 9" />
    </svg>
  );
}

/** Blend mode: a drop */
export function IconBlend({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M7 2S3.5 6 3.5 8.5a3.5 3.5 0 0 0 7 0C10.5 6 7 2 7 2Z" />
    </svg>
  );
}

/** Clip content: two crop marks */
export function IconClip({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M4 1.5V10h8.5M1.5 4H10v8.5" />
    </svg>
  );
}

/** Remove: a short rule */
export function IconMinus({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 7h9" />
    </svg>
  );
}

/** Unit menu: a small downward chevron */
export function IconChevronDown({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M4.15 5.4 7 8.25l2.85-2.85" />
    </svg>
  );
}

/** Line height: a letter A between two rules */
export function IconLineHeight({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 2.5h10M2 11.5h10M5.07 9.97 7 5l1.93 4.97M5.9 8h2.2" />
    </svg>
  );
}

/** Letter spacing: a letter A between two uprights */
export function IconLetterSpacing({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 2v10M11.5 2v10M5.07 9.97 7 5l1.93 4.97M5.9 8h2.2" />
    </svg>
  );
}

/** Align text left */
export function IconTextAlignLeft({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 3.5h10M2 7h7M2 10.5h9" />
    </svg>
  );
}

/** Align text centre */
export function IconTextAlignCenter({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 3.5h10M3.5 7h7M2.5 10.5h9" />
    </svg>
  );
}

/** Align text right */
export function IconTextAlignRight({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 3.5h10M5 7h7M3 10.5h9" />
    </svg>
  );
}

/** Justify text */
export function IconTextAlignJustify({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 3.5h10M2 7h10M2 10.5h10" />
    </svg>
  );
}

/** Text to top: a rule with an arrow rising to it */
export function IconTextVAlignTop({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 2.5h10M7 5.5V12M4.65 7.85 7 5.5l2.35 2.35" />
    </svg>
  );
}

/** Text to middle: a rule with arrows closing on it from both sides */
export function IconTextVAlignMiddle({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 7h10M7 1.5V5M5.15 3.15 7 5l1.85-1.85M7 12.5V9M5.15 10.85 7 9l1.85 1.85" />
    </svg>
  );
}

/** Text to bottom: a rule with an arrow falling to it */
export function IconTextVAlignBottom({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 11.5h10M7 2v6.5M4.65 6.15 7 8.5l2.35-2.35" />
    </svg>
  );
}

/** Horizontal padding: bars left and right of an inner box */
export function IconPadHorizontal({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 2.5v9M11.5 2.5v9" />
      <rect x="5" y="4.5" width="4" height="5" />
    </svg>
  );
}

/** Vertical padding: bars above and below an inner box */
export function IconPadVertical({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 2.5h9M2.5 11.5h9" />
      <rect x="4.5" y="5" width="5" height="4" />
    </svg>
  );
}

/** Space between: two uprights with the items pushed apart between them */
export function IconSpaceBetween({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 2.5v9M11.5 2.5v9" />
      <rect x="4.5" y="5" width="1.5" height="4" />
      <rect x="8" y="5" width="1.5" height="4" />
    </svg>
  );
}

/** Stretch: the items reach across the cross axis, between two rules */
export function IconAlignStretch({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 2.5h9M2.5 11.5h9" />
      <rect x="4.5" y="4.5" width="1.5" height="5" />
      <rect x="8" y="4.5" width="1.5" height="5" />
    </svg>
  );
}

/** Wrap: a line that runs out and turns back onto the next line */
export function IconWrap({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 3.5h10M2 7h7.75a1.75 1.75 0 0 1 0 3.5H6.5M8.35 8.65 6.5 10.5l1.85 1.85" />
    </svg>
  );
}

/** Grid templates: a frame split into a header band and two cells */
export function IconTemplates({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2.5" y="2.5" width="9" height="9" />
      <path d="M2.5 6.5h9M6.5 6.5v5" />
    </svg>
  );
}

/** Architectural folder with tab */
export function IconFolder({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M1.5 3h4l1.25 1.5H12.5v7h-11Z" />
    </svg>
  );
}

/** Magnifying glass */
export function IconSearch({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <circle cx="6.25" cy="6.25" r="3.75" />
      <path d="M9 9l3 3" />
    </svg>
  );
}

/** Measure: two end stops with a wide, bold double-headed arrow between them (│←→│), for the Ruler & Measure tool */
export function IconRuler({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M1.5 3v8M12.5 3v8M3 7h8M5.5 4.5 3 7l2.5 2.5M8.5 4.5 11 7 8.5 9.5" />
    </svg>
  );
}

/** Comment */
export function IconCommentBubble({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2 3.3a0.8 0.8 0 0 1 0.8-0.8h8.4a0.8 0.8 0 0 1 0.8 0.8V9a0.8 0.8 0 0 1-0.8 0.8H7L4 12V9.8H2.8A0.8 0.8 0 0 1 2 9Z" />
    </svg>
  );
}

/** Dev / Inspect mode: a pair of code brackets `< >` */
export function IconInspectCode({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M5 3.5 2.45 6.48a.8.8 0 0 0 0 1.04L5 10.5M9 3.5l2.55 2.98a.8.8 0 0 1 0 1.04L9 10.5" />
    </svg>
  );
}

/** Freehand sketch & redline marker nib with subtle stroke trail */
export function IconSketchBrush({ size = 14, strokeWidth = 1.1, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 10.5 4 7.5 9.5 2 12 4.5 6.5 10Z" />
      <path d="M8 3.5 10.5 6" />
      <path d="M2.5 12Q5 11 7.5 12T12 11.5" />
    </svg>
  );
}

