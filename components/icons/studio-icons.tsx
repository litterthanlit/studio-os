import * as React from "react";

export type StudioIconProps = {
  size?: number;
  strokeWidth?: number;
  duotone?: boolean;
  className?: string;
  "aria-label"?: string;
};

export type StudioIconComponent = React.ComponentType<StudioIconProps>;

type StudioSvgShellProps = StudioIconProps & {
  children: React.ReactNode;
};

function StudioSvg({
  size = 16,
  strokeWidth = 1.25,
  className,
  "aria-label": ariaLabel,
  children,
}: StudioSvgShellProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={ariaLabel ? undefined : "true"}
      aria-label={ariaLabel}
      className={className}
    >
      {children}
    </svg>
  );
}

/* ============================================================================
 * 01 · Canvas & Tools (8)
 * ========================================================================== */

/** Pointer selection cursor */
export function IconSelect({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <path
          d="M3 2.5L7.2 13.5L8.9 9.1L13.3 7.4L3 2.5Z"
          fill="currentColor"
          fillOpacity={0.14}
          stroke="none"
        />
      )}
      <path d="M3 2.5L7.2 13.5L8.9 9.1L13.3 7.4L3 2.5Z" />
    </StudioSvg>
  );
}

/** Canvas pan hand */
export function IconHand({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <path
          d="M5 8V3.8a.85.85 0 0 1 1.7 0V7.2V2.8a.85.85 0 0 1 1.7 0v4.4V3.4a.85.85 0 0 1 1.7 0v4.2V5.2a.85.85 0 0 1 1.7 0v4.5a4 4 0 0 1-4 4H7a3.2 3.2 0 0 1-2.9-1.9L2.8 8.7a.85.85 0 0 1 1.5-.8L5 9.1Z"
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <path d="M5 8.5V3.8a.85.85 0 0 1 1.7 0V7.3M6.7 7.3V2.8a.85.85 0 0 1 1.7 0v4.5M8.4 7.3V3.4a.85.85 0 0 1 1.7 0v4.4M10.1 7.8V5.2a.85.85 0 0 1 1.7 0v4.5a4 4 0 0 1-4 4H7a3.2 3.2 0 0 1-2.9-1.9L2.8 8.7a.85.85 0 0 1 1.5-.8l.7 1.2" />
    </StudioSvg>
  );
}

/** Artboard / frame crop marks */
export function IconFrame({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="4.5"
          y="4.5"
          width="7"
          height="7"
          fill="currentColor"
          fillOpacity={0.14}
          stroke="none"
        />
      )}
      <path d="M4.5 2v12M11.5 2v12M2 4.5h12M2 11.5h12" />
    </StudioSvg>
  );
}

/** Crisp geometric serif T */
export function IconText(props: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <path d="M3.2 4.5V3h9.6v1.5M8 3v10M5.8 13h4.4" />
    </StudioSvg>
  );
}

/** Sticky note / canvas annotation */
export function IconNote({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <path
          d="M3 2.5h10v7.5L10 13H3V2.5Z"
          fill="currentColor"
          fillOpacity={0.14}
          stroke="none"
        />
      )}
      <path d="M3 2.5h10v7.5L10 13H3V2.5Z" />
      <path d="M10 13v-3h3" />
    </StudioSvg>
  );
}

/** Code brackets and slash */
export function IconCode(props: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <path d="M5.5 4.5 2.2 8l3.3 3.5M10.5 4.5 13.8 8l-3.3 3.5M9.1 3.2 6.9 12.8" />
    </StudioSvg>
  );
}

/** Diagonal directional arrow */
export function IconArrow(props: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <path d="M3.2 12.8 12.5 3.5M7 3.5h5.5V9" />
    </StudioSvg>
  );
}

/** 4-point architectural spark for Direction / AI Refine */
export function IconDirection({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <path
          d="M8 1.8 9.6 6.4 14.2 8 9.6 9.6 8 14.2 6.4 9.6 1.8 8 6.4 6.4 8 1.8Z"
          fill="currentColor"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      <path d="M8 1.8 9.6 6.4 14.2 8 9.6 9.6 8 14.2 6.4 9.6 1.8 8 6.4 6.4 8 1.8Z" />
    </StudioSvg>
  );
}

/* ============================================================================
 * 02 · Layers & IR v7 Primitives (9)
 * ========================================================================== */

/** Vertical auto-layout stack */
export function IconStackV({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <>
          <rect
            x="2.5"
            y="2.5"
            width="11"
            height="4.2"
            rx="1"
            fill="currentColor"
            fillOpacity={0.14}
            stroke="none"
          />
          <rect
            x="2.5"
            y="9.3"
            width="11"
            height="4.2"
            rx="1"
            fill="currentColor"
            fillOpacity={0.14}
            stroke="none"
          />
        </>
      )}
      <rect x="2.5" y="2.5" width="11" height="4.2" rx="1" />
      <rect x="2.5" y="9.3" width="11" height="4.2" rx="1" />
    </StudioSvg>
  );
}

/** Horizontal auto-layout stack */
export function IconStackH({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <>
          <rect
            x="2.5"
            y="3"
            width="4.4"
            height="10"
            rx="1"
            fill="currentColor"
            fillOpacity={0.14}
            stroke="none"
          />
          <rect
            x="9.1"
            y="3"
            width="4.4"
            height="10"
            rx="1"
            fill="currentColor"
            fillOpacity={0.14}
            stroke="none"
          />
        </>
      )}
      <rect x="2.5" y="3" width="4.4" height="10" rx="1" />
      <rect x="9.1" y="3" width="4.4" height="10" rx="1" />
    </StudioSvg>
  );
}

/** 2×2 CSS grid container */
export function IconGrid4({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <>
          <rect
            x="2.5"
            y="2.5"
            width="4.5"
            height="4.5"
            rx="1"
            fill="currentColor"
            fillOpacity={0.14}
            stroke="none"
          />
          <rect
            x="9"
            y="9"
            width="4.5"
            height="4.5"
            rx="1"
            fill="currentColor"
            fillOpacity={0.14}
            stroke="none"
          />
        </>
      )}
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
    </StudioSvg>
  );
}

/** Generic box / container frame */
export function IconContainer({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="2.5"
          y="2.5"
          width="11"
          height="11"
          rx="1.5"
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
    </StudioSvg>
  );
}

/** Image frame with horizon and sun dot */
export function IconImage({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="2.2"
          y="2.8"
          width="11.6"
          height="10.4"
          rx="1.4"
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.4" />
      <circle cx="5.7" cy="6.1" r="1" fill="currentColor" stroke="none" />
      <path d="M2.6 11.4 6 8.2l2.4 2.2 2.4-2.5 2.8 2.8" />
    </StudioSvg>
  );
}

/** Pill button primitive */
export function IconButton({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="2"
          y="4.5"
          width="12"
          height="7"
          rx="2"
          fill="currentColor"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      <rect x="2" y="4.5" width="12" height="7" rx="2" />
      <line x1="5.2" y1="8" x2="10.8" y2="8" />
    </StudioSvg>
  );
}

/** Horizontal divider rule with architectural end ticks */
export function IconDividerLine({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="2"
          y="6.2"
          width="12"
          height="3.6"
          rx="0.8"
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <path d="M2 8h12M2 5.5v5M14 5.5v5" />
    </StudioSvg>
  );
}

/** Text input field with insertion cursor */
export function IconInput({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="2"
          y="4.5"
          width="12"
          height="7"
          rx="1.4"
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <rect x="2" y="4.5" width="12" height="7" rx="1.4" />
      <line x1="5" y1="6.4" x2="5" y2="9.6" />
    </StudioSvg>
  );
}

/** Vector / SVG glyph primitive */
export function IconVector({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <path
          d="M8 2.5 13 8 8 13.5 3 8 8 2.5Z"
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <path d="M3 13 8 3l5 10M5.2 9.2h5.6" />
      <circle cx="8" cy="3" r="1" fill="currentColor" stroke="none" />
    </StudioSvg>
  );
}

/* ============================================================================
 * 03 · Layout, Alignment & Spacing (8)
 * ========================================================================== */

/** Align left */
export function IconAlignLeft({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <line x1="2.5" y1="2.5" x2="2.5" y2="13.5" />
      {duotone && (
        <rect
          x="5"
          y="4"
          width="8.5"
          height="3"
          rx="0.8"
          fill="currentColor"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      <rect x="5" y="4" width="8.5" height="3" rx="0.8" />
      <rect x="5" y="9" width="5.5" height="3" rx="0.8" />
    </StudioSvg>
  );
}

/** Align center */
export function IconAlignCenter({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <line x1="8" y1="2.2" x2="8" y2="13.8" />
      {duotone && (
        <rect
          x="3.2"
          y="4"
          width="9.6"
          height="3"
          rx="0.8"
          fill="currentColor"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      <rect x="3.2" y="4" width="9.6" height="3" rx="0.8" />
      <rect x="5" y="9" width="6" height="3" rx="0.8" />
    </StudioSvg>
  );
}

/** Align right */
export function IconAlignRight({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <line x1="13.5" y1="2.5" x2="13.5" y2="13.5" />
      {duotone && (
        <rect
          x="2.5"
          y="4"
          width="8.5"
          height="3"
          rx="0.8"
          fill="currentColor"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      <rect x="2.5" y="4" width="8.5" height="3" rx="0.8" />
      <rect x="5.5" y="9" width="5.5" height="3" rx="0.8" />
    </StudioSvg>
  );
}

/** Distribute evenly */
export function IconDistribute({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <line x1="2.5" y1="2.5" x2="2.5" y2="13.5" />
      <line x1="13.5" y1="2.5" x2="13.5" y2="13.5" />
      {duotone && (
        <rect
          x="6"
          y="4"
          width="4"
          height="8"
          rx="0.8"
          fill="currentColor"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      <rect x="6" y="4" width="4" height="8" rx="0.8" />
    </StudioSvg>
  );
}

/** 4-edge individual padding toggle */
export function IconPaddingSides({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="5.2"
          y="5.2"
          width="5.6"
          height="5.6"
          rx="0.8"
          fill="currentColor"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      <path d="M4.5 2.5h7M4.5 13.5h7M2.5 4.5v7M13.5 4.5v7" />
    </StudioSvg>
  );
}

/** Auto-layout gap spacing */
export function IconGap(props: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <rect x="2.5" y="2.5" width="11" height="3" rx="0.8" />
      <rect x="2.5" y="10.5" width="11" height="3" rx="0.8" />
      <line x1="5" y1="8" x2="11" y2="8" />
    </StudioSvg>
  );
}

/** Fill / grow stretch axis */
export function IconGrow(props: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <path d="M2.5 8h11M5 5.5 2.5 8 5 10.5M11 5.5 13.5 8 11 10.5" />
    </StudioSvg>
  );
}

/** Absolute breakout positioning */
export function IconBreakout({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <rect x="2.5" y="2.5" width="11" height="11" rx="1.4" strokeDasharray="2 2" />
      {duotone && (
        <rect
          x="6.5"
          y="6.5"
          width="5"
          height="5"
          rx="0.8"
          fill="currentColor"
          fillOpacity={0.22}
          stroke="none"
        />
      )}
      <rect x="6.5" y="6.5" width="5" height="5" rx="0.8" />
    </StudioSvg>
  );
}

/* ============================================================================
 * 04 · Agent / MCP & Taste Intelligence (8)
 * ========================================================================== */

/** Live MCP agent signal beacon */
export function IconMcpSignal({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <circle
          cx="8"
          cy="8"
          r="2.2"
          fill="currentColor"
          fillOpacity={0.24}
          stroke="none"
        />
      )}
      <circle cx="8" cy="8" r="2.2" />
      <path d="M4.2 4.2a5.4 5.4 0 0 0 0 7.6M11.8 4.2a5.4 5.4 0 0 1 0 7.6" />
    </StudioSvg>
  );
}

/** Taste palette swatch deck */
export function IconTasteSwatch({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="2.5"
          y="2.5"
          width="5"
          height="11"
          rx="1"
          fill="currentColor"
          fillOpacity={0.18}
          stroke="none"
        />
      )}
      <rect x="2.5" y="2.5" width="5" height="11" rx="1" />
      <path d="M7.5 4.5h5a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-5" />
      <circle cx="5" cy="11" r="0.8" fill="currentColor" stroke="none" />
    </StudioSvg>
  );
}

/** On-taste verification check */
export function IconTasteCheck({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="2.5"
          y="2.5"
          width="11"
          height="11"
          rx="1.5"
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
      <path d="M5.2 8.2 7.1 10.1 10.9 6.1" />
    </StudioSvg>
  );
}

/** Starred 2× reference influence */
export function IconStarRef({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <path
          d="M8 2.2 9.7 5.8 13.6 6.3 10.7 9 11.4 13 8 11.1 4.6 13 5.3 9 2.4 6.3 6.3 5.8 8 2.2Z"
          fill="currentColor"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      <path d="M8 2.2 9.7 5.8 13.6 6.3 10.7 9 11.4 13 8 11.1 4.6 13 5.3 9 2.4 6.3 6.3 5.8 8 2.2Z" />
    </StudioSvg>
  );
}

/** Reference X-Ray structural inspection */
export function IconXRay({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <path d="M2.5 5.2V3.5a1 1 0 0 1 1-1h1.7M10.8 2.5h1.7a1 1 0 0 1 1 1v1.7M13.5 10.8v1.7a1 1 0 0 1-1 1h-1.7M5.2 13.5H3.5a1 1 0 0 1-1-1v-1.7" />
      {duotone && (
        <rect
          x="5.5"
          y="5.5"
          width="5"
          height="5"
          rx="0.8"
          fill="currentColor"
          fillOpacity={0.18}
          stroke="none"
        />
      )}
      <rect x="5.5" y="5.5" width="5" height="5" rx="0.8" />
    </StudioSvg>
  );
}

/** Reference region lasso selection */
export function IconLassoRegion({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <ellipse
          cx="8"
          cy="7.5"
          rx="5"
          ry="3.8"
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <ellipse cx="8" cy="7.5" rx="5" ry="3.8" strokeDasharray="2.2 1.8" />
      <circle cx="10.2" cy="11.2" r="1.4" />
    </StudioSvg>
  );
}

/** Restyle / re-run direction */
export function IconRestyle(props: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <path d="M12.8 6.8A5 5 0 0 0 3.6 5.5M3.2 9.2a5 5 0 0 0 9.2 1.3" />
      <path d="M3.2 3v2.7h2.7M12.8 13v-2.7h-2.7" />
    </StudioSvg>
  );
}

/** Muted reference */
export function IconMuteRef(props: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <circle cx="8" cy="8" r="5.2" />
      <line x1="4.4" y1="4.4" x2="11.6" y2="11.6" />
    </StudioSvg>
  );
}

/* ============================================================================
 * 05 · Chrome & Actions (9)
 * ========================================================================== */

/** Left sidebar panel toggle */
export function IconPanelLeft({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="2"
          y="2.5"
          width="4"
          height="11"
          rx="1"
          fill="currentColor"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <line x1="6" y1="2.5" x2="6" y2="13.5" />
    </StudioSvg>
  );
}

/** Right inspector panel toggle */
export function IconPanelRight({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="10"
          y="2.5"
          width="4"
          height="11"
          rx="1"
          fill="currentColor"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <line x1="10" y1="2.5" x2="10" y2="13.5" />
    </StudioSvg>
  );
}

/** Export / download bundle */
export function IconExport(props: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <path d="M8 2.5v7.2M5.2 6.8 8 9.7l2.8-2.9M2.8 11v1.5a1 1 0 0 0 1 1h8.4a1 1 0 0 0 1-1V11" />
    </StudioSvg>
  );
}

/** Share / publish link */
export function IconShare({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <>
          <circle cx="12" cy="3.8" r="1.7" fill="currentColor" fillOpacity={0.18} stroke="none" />
          <circle cx="4" cy="8" r="1.7" fill="currentColor" fillOpacity={0.18} stroke="none" />
          <circle cx="12" cy="12.2" r="1.7" fill="currentColor" fillOpacity={0.18} stroke="none" />
        </>
      )}
      <circle cx="12" cy="3.8" r="1.7" />
      <circle cx="4" cy="8" r="1.7" />
      <circle cx="12" cy="12.2" r="1.7" />
      <line x1="5.6" y1="7.2" x2="10.4" y2="4.6" />
      <line x1="5.6" y1="8.8" x2="10.4" y2="11.4" />
    </StudioSvg>
  );
}

/** Curved undo arrow */
export function IconUndo(props: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <path d="M3 6.2h6.5a3.5 3.5 0 1 1 0 7H6.8M5.4 3.8 3 6.2l2.4 2.4" />
    </StudioSvg>
  );
}

/** Curved redo arrow */
export function IconRedo(props: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <path d="M13 6.2H6.5a3.5 3.5 0 1 0 0 7h2.7M10.6 3.8 13 6.2l-2.4 2.4" />
    </StudioSvg>
  );
}

/** Layer visibility eye */
export function IconEye({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <path
          d="M2 8s2.4-4 6-4 6 4 6 4-2.4 4-6 4-6-4-6-4Z"
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <path d="M2 8s2.4-4 6-4 6 4 6 4-2.4 4-6 4-6-4-6-4Z" />
      <circle cx="8" cy="8" r="1.6" />
    </StudioSvg>
  );
}

/** Layer lock padlock */
export function IconLock({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="3.2"
          y="7.2"
          width="9.6"
          height="6.3"
          rx="1.2"
          fill="currentColor"
          fillOpacity={0.14}
          stroke="none"
        />
      )}
      <rect x="3.2" y="7.2" width="9.6" height="6.3" rx="1.2" />
      <path d="M5.5 7.2V5a2.5 2.5 0 0 1 5 0v2.2" />
    </StudioSvg>
  );
}

/** Command key keyboard shortcuts */
export function IconShortcuts({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="6"
          y="6"
          width="4"
          height="4"
          fill="currentColor"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      <rect x="6" y="6" width="4" height="4" />
      <path d="M6 6H4.25a1.75 1.75 0 1 1 1.75-1.75V6ZM10 6V4.25a1.75 1.75 0 1 1 1.75 1.75H10ZM10 10h1.75a1.75 1.75 0 1 1-1.75 1.75V10ZM6 10v1.75A1.75 1.75 0 1 1 4.25 10H6Z" />
    </StudioSvg>
  );
}

/* ============================================================================
 * 06 · Devices, Theme & Workspace (9)
 * ========================================================================== */

/** Desktop breakpoint display */
export function IconDesktop({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="2"
          y="2.5"
          width="12"
          height="8.5"
          rx="1.2"
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <rect x="2" y="2.5" width="12" height="8.5" rx="1.2" />
      <line x1="5.2" y1="13.5" x2="10.8" y2="13.5" />
      <line x1="8" y1="11" x2="8" y2="13.5" />
    </StudioSvg>
  );
}

/** Mobile breakpoint device */
export function IconMobile({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <rect
          x="4.5"
          y="2"
          width="7"
          height="12"
          rx="1.3"
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <rect x="4.5" y="2" width="7" height="12" rx="1.3" />
      <line x1="7" y1="11.8" x2="9" y2="11.8" />
    </StudioSvg>
  );
}

/** Light theme sun */
export function IconSun({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <circle cx="8" cy="8" r="2.6" fill="currentColor" fillOpacity={0.18} stroke="none" />
      )}
      <circle cx="8" cy="8" r="2.6" />
      <path d="M8 2v1.3M8 12.7V14M2 8h1.3M12.7 8H14M3.8 3.8l.9.9M11.3 11.3l.9.9M12.2 3.8l-.9.9M4.7 11.3l-.9.9" />
    </StudioSvg>
  );
}

/** Dark theme crescent moon */
export function IconMoon({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <path
          d="M13 9.7A5.4 5.4 0 0 1 6.3 3a5.4 5.4 0 1 0 6.7 6.7Z"
          fill="currentColor"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      <path d="M13 9.7A5.4 5.4 0 0 1 6.3 3a5.4 5.4 0 1 0 6.7 6.7Z" />
    </StudioSvg>
  );
}

/** System-theme monitor with split-plane indicator */
export function IconMonitor({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <path
          d="M3.2 2.5H8v8.5H3.2A1.2 1.2 0 0 1 2 9.8V3.7a1.2 1.2 0 0 1 1.2-1.2Z"
          fill="currentColor"
          fillOpacity={0.16}
          stroke="none"
        />
      )}
      <rect x="2" y="2.5" width="12" height="8.5" rx="1.2" />
      <path d="M8 11v2.5M5.2 13.5h5.6" />
    </StudioSvg>
  );
}

/** Projects folder */
export function IconProjects({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <path
          d="M2.2 5.2a1.2 1.2 0 0 1 1.2-1.2h3l1.3 1.4h4.9a1.2 1.2 0 0 1 1.2 1.2v5a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V5.2Z"
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <path d="M2.2 5.2a1.2 1.2 0 0 1 1.2-1.2h3l1.3 1.4h4.9a1.2 1.2 0 0 1 1.2 1.2v5a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V5.2Z" />
    </StudioSvg>
  );
}

/** Dashboard home */
export function IconHome({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <path
          d="M2.8 7.2 8 2.8l5.2 4.4v5.5a1 1 0 0 1-1 1H3.8a1 1 0 0 1-1-1V7.2Z"
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <path d="M2.8 7.2 8 2.8l5.2 4.4v5.5a1 1 0 0 1-1 1H3.8a1 1 0 0 1-1-1V7.2Z" />
      <path d="M6.4 13.7V9.5h3.2v4.2" />
    </StudioSvg>
  );
}

/** Workspace settings gear */
export function IconSettings({ duotone = true, ...props }: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      {duotone && (
        <circle cx="8" cy="8" r="2.2" fill="currentColor" fillOpacity={0.16} stroke="none" />
      )}
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 2.2v1.6M8 12.2v1.6M2.2 8h1.6M12.2 8h1.6M3.9 3.9l1.1 1.1M11 11l1.1 1.1M12.1 3.9 11 5M5 11l-1.1 1.1" />
    </StudioSvg>
  );
}

/** Architectural crosshair plus */
export function IconPlus(props: StudioIconProps) {
  return (
    <StudioSvg {...props}>
      <path d="M8 3v10M3 8h10" />
    </StudioSvg>
  );
}

/* ============================================================================
 * Compatibility Aliases (EditorIcons & legacy names)
 * ========================================================================== */

export const IconCursorArrow = IconSelect;
export const IconHandPalm = IconHand;
export const IconArtboardFrame = IconFrame;
export const IconTextSerif = IconText;
export const IconSparkDiamond = IconDirection;
export const IconFrameBox = IconContainer;
export const IconImageHorizon = IconImage;
export const IconButtonCapsule = IconButton;
export const IconInputField = IconInput;
export const IconVectorPen = IconVector;
export const IconUndoArrow = IconUndo;
export const IconRedoArrow = IconRedo;
export const IconDesktopDevice = IconDesktop;
export const IconMobileDevice = IconMobile;
export const IconSunMinimal = IconSun;
export const IconMoonMinimal = IconMoon;
export const IconMonitorMinimal = IconMonitor;

/* ============================================================================
 * Introspectable Catalog (51 unique canonical icons)
 * ========================================================================== */

export const STUDIO_ICON_CATALOG = {
  // 01 · Canvas & Tools (8)
  IconSelect,
  IconHand,
  IconFrame,
  IconText,
  IconNote,
  IconCode,
  IconArrow,
  IconDirection,
  // 02 · Layers & IR v7 Primitives (9)
  IconStackV,
  IconStackH,
  IconGrid4,
  IconContainer,
  IconImage,
  IconButton,
  IconDividerLine,
  IconInput,
  IconVector,
  // 03 · Layout, Alignment & Spacing (8)
  IconAlignLeft,
  IconAlignCenter,
  IconAlignRight,
  IconDistribute,
  IconPaddingSides,
  IconGap,
  IconGrow,
  IconBreakout,
  // 04 · Agent / MCP & Taste Intelligence (8)
  IconMcpSignal,
  IconTasteSwatch,
  IconTasteCheck,
  IconStarRef,
  IconXRay,
  IconLassoRegion,
  IconRestyle,
  IconMuteRef,
  // 05 · Chrome & Actions (9)
  IconPanelLeft,
  IconPanelRight,
  IconExport,
  IconShare,
  IconUndo,
  IconRedo,
  IconEye,
  IconLock,
  IconShortcuts,
  // 06 · Devices, Theme & Workspace (9)
  IconDesktop,
  IconMobile,
  IconSun,
  IconMoon,
  IconMonitor,
  IconProjects,
  IconHome,
  IconSettings,
  IconPlus,
} as const satisfies Readonly<Record<string, StudioIconComponent>>;

export type StudioIconName = keyof typeof STUDIO_ICON_CATALOG;
