/**
 * Pure TypeScript data model for geometric vector drawing, construction guides,
 * mirror symmetry, and round-trip SVG persistence in Studio OS.
 *
 * Kept dependency-free so `design-node.ts`, `pen-path.ts`, `vector-geometry.ts`,
 * and `vector-shape-builder.ts` can share these types without circular imports.
 */

export type PenPoint = {
  x: number;
  y: number;
};

export type PenAnchorMode = "corner" | "smooth" | "symmetric" | "auto";

export type PenAnchor = {
  x: number;
  y: number;
  handleIn?: PenPoint;
  handleOut?: PenPoint;
  cornerRadius?: number;
  mode?: PenAnchorMode;
};

export type VectorStyle = {
  stroke: string;
  strokeWidth: number;
  strokeLinecap: "butt" | "round" | "square";
  strokeLinejoin: "miter" | "round" | "bevel";
  strokeDasharray?: string;
  fill: string;
  fillOpacity?: number;
  strokeOpacity?: number;
  fillRule?: "nonzero" | "evenodd";
};

export type VectorPath = {
  id: string;
  anchors: PenAnchor[];
  closed: boolean;
  /** Optional closed interior hole contours (rendered as subpaths with `fill-rule="evenodd"`). */
  holes?: PenAnchor[][];
  style: VectorStyle;
};

export type ConstructionGuide =
  | { id: string; kind: "circle"; cx: number; cy: number; r: number }
  | { id: string; kind: "line"; x1: number; y1: number; x2: number; y2: number; infinite?: boolean }
  | { id: string; kind: "axis"; origin: PenPoint; angleDeg: number }
  | { id: string; kind: "rect"; x: number; y: number; width: number; height: number }
  | { id: string; kind: "polygon"; cx: number; cy: number; r: number; sides: number; rotationDeg?: number };

export type VectorSymmetry = {
  enabled: boolean;
  origin: PenPoint;
  axisAngleDeg: number;
};

export type VectorDocumentData = {
  version: 1;
  paths: VectorPath[];
  guides: ConstructionGuide[];
  symmetry?: VectorSymmetry;
};
