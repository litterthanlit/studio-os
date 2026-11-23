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

/** Rounded panel frame with vertical left rail divider at x=5 */
export function IconPanelLeft({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2" width="11" height="10" rx="1.5" />
      <line x1="5" y1="2" x2="5" y2="12" />
    </svg>
  );
}

/** Rounded panel frame with vertical right rail divider at x=9 */
export function IconPanelRight({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2" width="11" height="10" rx="1.5" />
      <line x1="9" y1="2" x2="9" y2="12" />
    </svg>
  );
}

/** Crisp crosshair plus */
export function IconPlus({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M7 3v8M3 7h8" />
    </svg>
  );
}

/** Figma-style `#` frame crop marks */
export function IconArtboardFrame({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M4 1.5v11M10 1.5v11M1.5 4h11M1.5 10h11" />
    </svg>
  );
}

/** Two stacked horizontal rects — vertical auto-layout */
export function IconStackV({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2.5" y="2" width="9" height="3.5" rx="0.8" />
      <rect x="2.5" y="8.5" width="9" height="3.5" rx="0.8" />
    </svg>
  );
}

/** Two side-by-side vertical rects — horizontal auto-layout */
export function IconStackH({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2" y="3.5" width="4" height="7" rx="0.8" />
      <rect x="8" y="3.5" width="4" height="7" rx="0.8" />
    </svg>
  );
}

/** 2×2 crisp mini squares — CSS grid */
export function IconGrid4({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2" y="2" width="4" height="4" rx="0.8" />
      <rect x="8" y="2" width="4" height="4" rx="0.8" />
      <rect x="2" y="8" width="4" height="4" rx="0.8" />
      <rect x="8" y="8" width="4" height="4" rx="0.8" />
    </svg>
  );
}

/** Clean single rounded rect — generic container */
export function IconFrameBox({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2" y="2" width="10" height="10" rx="1.5" />
    </svg>
  );
}

/** Crisp geometric serif `T` */
export function IconTextSerif({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M3 3.5V2.5h8v1M7 2.5v9M5.2 11.5h3.6" />
    </svg>
  );
}

/** Frame + dot + mountain horizon */
export function IconImageHorizon({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="2" y="2.5" width="10" height="9" rx="1.2" />
      <circle cx="5.2" cy="5.5" r="0.9" fill="currentColor" stroke="none" />
      <path d="M2.5 10l3-2.8 2 1.8 2.2-2.2 2 2.2" />
    </svg>
  );
}

/** Pill rect + center horizontal stroke */
export function IconButtonCapsule({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="4" width="11" height="6" rx="2" />
      <line x1="4.5" y1="7" x2="9.5" y2="7" />
    </svg>
  );
}

/** Clean horizontal hairline rule with end ticks */
export function IconDividerLine({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M1.5 7h11M1.5 5v4M12.5 5v4" />
    </svg>
  );
}

/** Input rect with cursor tick */
export function IconInputField({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="3.5" width="11" height="7" rx="1.5" />
      <line x1="4.5" y1="5.5" x2="4.5" y2="8.5" />
    </svg>
  );
}

/** Clean vector node/curve glyph for `svg` / `icon` */
export function IconVectorPen({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="5.75" y="1.75" width="2.5" height="2.5" rx="0.5" />
      <line x1="2.8" y1="3" x2="5.75" y2="3" />
      <line x1="8.25" y1="3" x2="11.2" y2="3" />
      <circle cx="2" cy="3" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="12" cy="3" r="0.9" fill="currentColor" stroke="none" />
      <path d="M2.5 11.75C2.5 7.2 4.1 4.3 5.75 3.5M8.25 3.5C9.9 4.3 11.5 7.2 11.5 11.75" />
    </svg>
  );
}

/** Razor-thin monitor silhouette */
export function IconDesktopDevice({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2" width="11" height="8" rx="1" />
      <line x1="4.5" y1="12" x2="9.5" y2="12" />
    </svg>
  );
}

/** Razor-thin phone silhouette */
export function IconMobileDevice({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="4" y="1.5" width="6" height="11" rx="1" />
    </svg>
  );
}

/** Crisp geometric pointer arrow */
export function IconCursorArrow({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 2l3.8 10 1.4-4 4-1.4L2.5 2Z" />
    </svg>
  );
}

/** Clean minimal pan hand */
export function IconHandPalm({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M4.5 7V3.2a.8.8 0 1 1 1.6 0V6.5M6.1 6.5V2.3a.8.8 0 1 1 1.6 0V6.5M7.7 6.5V2.8a.8.8 0 1 1 1.6 0V7M9.3 7V4.6a.8.8 0 1 1 1.6 0v3.9a3.5 3.5 0 0 1-3.5 3.5H6.2A2.7 2.7 0 0 1 3.7 10L2.5 7.4a.8.8 0 0 1 1.4-.7l.6 1" />
    </svg>
  );
}

/** 4-point geometric star for Direction / Refine */
export function IconSparkDiamond({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M7 1.5 8.4 5.6 12.5 7 8.4 8.4 7 12.5 5.6 8.4 1.5 7 5.6 5.6Z" />
    </svg>
  );
}

/** Crisp curved undo arrow */
export function IconUndoArrow({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M2.5 5.5h5.8a3.2 3.2 0 1 1 0 6.4H6M4.8 3.2 2.5 5.5l2.3 2.3" />
    </svg>
  );
}

/** Crisp curved redo arrow */
export function IconRedoArrow({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M11.5 5.5H5.7a3.2 3.2 0 1 0 0 6.4H8M9.2 3.2l2.3 2.3-2.3 2.3" />
    </svg>
  );
}

/** 4-edge individual-padding toggle icon */
export function IconPaddingSides({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M3.5 2h7M3.5 12h7M2 3.5v7M12 3.5v7" />
    </svg>
  );
}

/** Minimal crescent moon theme icon */
export function IconMoonMinimal({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <path d="M11.8 8.6A5.1 5.1 0 0 1 5.4 2.2a5.1 5.1 0 1 0 6.4 6.4Z" />
    </svg>
  );
}

/** Minimal radial sun theme icon */
export function IconSunMinimal({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <circle cx="7" cy="7" r="2.4" />
      <path d="M7 1.6v1.2M7 11.2v1.2M1.6 7h1.2M11.2 7h1.2M3.2 3.2l.85.85M9.95 9.95l.85.85M10.8 3.2l-.85.85M4.05 9.95l-.85.85" />
    </svg>
  );
}

/** Minimal system-theme monitor icon */
export function IconMonitorMinimal({ size = 14, strokeWidth = 1.3, className }: EditorIconProps) {
  return (
    <svg {...createSvgProps(size, strokeWidth, className)}>
      <rect x="1.5" y="2" width="11" height="7.5" rx="1.2" />
      <path d="M7 9.5v2.5M4.5 12h5" />
    </svg>
  );
}
