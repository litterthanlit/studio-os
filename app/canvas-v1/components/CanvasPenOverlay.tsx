"use client";

import * as React from "react";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";
import type { CanvasItem, FrameItem } from "@/lib/canvas/unified-canvas-state";
import {
  DEFAULT_VECTOR_STYLE,
  buildBezierPathD,
  buildVectorPathD,
  extractVectorDocumentFromFrame,
  isEditableVectorFrame,
  updateVectorFrameItem,
  vectorDocumentToFrameItem,
} from "@/lib/canvas/pen-path";
import type {
  ConstructionGuide,
  PenAnchor,
  PenPoint,
  VectorDocumentData,
  VectorPath,
  VectorStyle,
  VectorSymmetry,
} from "@/lib/canvas/vector-types";
import {
  angleDegBetween,
  arcThroughThreePoints,
  bendBezierSegment,
  computeGuideIntersections,
  distance,
  findNearestSegment,
  fitAutoCurveHandles,
  guideToSegments,
  midpoint,
  mirrorVectorPath,
  polygonVertices,
  projectPointToLine,
  snapAngleConstraint,
  snapPointWithGuides,
  type SnapResult,
} from "@/lib/canvas/vector-geometry";
import {
  buildShapeArrangement,
  createShapeBuilderPathHitTest,
  hitTestArrangementFace,
  mergeShapeBuilderFaces,
  type ShapeBuilderArrangement,
} from "@/lib/canvas/vector-shape-builder";
import {
  PenModeBar,
  type ConstructPrimitiveKind,
  type PenSubMode,
  type SelectedAnchorInfo,
} from "./PenModeBar";
import type { Breakpoint } from "@/lib/canvas/compose";
import { resolveKeyboardTarget, shouldCanvasHandleKey } from "../hooks/canvas-keyboard-scope";
import { isModalDialogOpen } from "../hooks/useCanvasKeyboard";

type CanvasPenOverlayProps = {
  viewport: { pan: { x: number; y: number }; zoom: number };
  screenToCanvas: (screenX: number, screenY: number) => PenPoint;
  existingItems: CanvasItem[];
  editingFrame?: FrameItem | null;
  activeBreakpoint?: Breakpoint;
  commitRef?: React.MutableRefObject<(() => boolean) | null>;
  spaceHeldRef: React.RefObject<boolean>;
  dispatch: React.Dispatch<CanvasAction>;
  onDone: () => void;
};

type SelectedAnchorRef = {
  pathId: string;
  anchorIndex: number;
};

type VectorSessionSnapshot = {
  paths: VectorPath[];
  guides: ConstructionGuide[];
  symmetry: VectorSymmetry | undefined;
  activeAnchors: PenAnchor[];
};

type PointerSession = {
  pointerId: number;
  snapshot: VectorSessionSnapshot;
  undo: VectorSessionSnapshot[];
  redo: VectorSessionSnapshot[];
  hasEdits: boolean;
};

type ConstructDraftState = {
  kind: ConstructPrimitiveKind;
  start: PenPoint;
  current: PenPoint;
  shift: boolean;
  alt: boolean;
};

type FilletWidgetGeom = {
  vertex: PenPoint;
  bisector: PenPoint;
  handlePos: PenPoint;
  sinHalf: number;
  baseInset: number;
  maxR: number;
  currentR: number;
};

type ActiveDrag =
  | { kind: "pen-handle"; anchorIndex: number }
  | { kind: "curve-anchor"; anchorIndex: number; snapshotPushed: boolean }
  | { kind: "construct"; primitive: ConstructPrimitiveKind; start: PenPoint }
  | { kind: "build-sweep"; subtract: boolean; faceIds: string[] }
  | {
      kind: "edit-anchor";
      pathId: string;
      anchorIndex: number;
      origin: PenPoint;
      snapshotPushed: boolean;
    }
  | {
      kind: "edit-handle";
      pathId: string;
      anchorIndex: number;
      which: "handleIn" | "handleOut";
      snapshotPushed: boolean;
    }
  | {
      kind: "edit-fillet";
      pathId: string;
      anchorIndex: number;
      vertex: PenPoint;
      bisector: PenPoint;
      sinHalf: number;
      baseInset: number;
      maxR: number;
      snapshotPushed: boolean;
    }
  | {
      kind: "bend-segment";
      pathId: string;
      segmentIndex: number;
      t: number;
      startA: PenAnchor;
      startB: PenAnchor;
      snapshotPushed: boolean;
    }
  | {
      kind: "move-guide";
      guideId: string;
      startPt: PenPoint;
      initialGuide: ConstructionGuide;
      snapshotPushed: boolean;
    };

const ACCENT = "#4B57DB";
const GUIDE_STROKE = "#64748B";
const SUBTRACT_COLOR = "#E11D48";
const DEFAULT_CLOSED_FILL = "rgba(75, 87, 219, 0.14)";
const MAX_HISTORY = 100;

function makeUid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

function samePoint(a: PenPoint, b: PenPoint, tol = 0.05): boolean {
  return Math.abs(a.x - b.x) < tol && Math.abs(a.y - b.y) < tol;
}

function hasHandle(anchor: PenAnchor, which: "handleIn" | "handleOut"): boolean {
  const h = anchor[which];
  return Boolean(h && !samePoint(h, anchor));
}

function cloneAnchor(a: PenAnchor): PenAnchor {
  return {
    x: a.x,
    y: a.y,
    ...(a.handleIn ? { handleIn: { x: a.handleIn.x, y: a.handleIn.y } } : {}),
    ...(a.handleOut ? { handleOut: { x: a.handleOut.x, y: a.handleOut.y } } : {}),
    ...(a.cornerRadius !== undefined ? { cornerRadius: a.cornerRadius } : {}),
    ...(a.mode !== undefined ? { mode: a.mode } : {}),
  };
}

function clonePath(p: VectorPath): VectorPath {
  return {
    id: p.id,
    anchors: p.anchors.map(cloneAnchor),
    closed: p.closed,
    ...(p.holes ? { holes: p.holes.map((h) => h.map(cloneAnchor)) } : {}),
    style: { ...p.style },
  };
}

function cloneGuide(g: ConstructionGuide): ConstructionGuide {
  if (g.kind === "axis") {
    return { ...g, origin: { x: g.origin.x, y: g.origin.y } };
  }
  return { ...g };
}

function cloneSnapshot(s: VectorSessionSnapshot): VectorSessionSnapshot {
  return {
    paths: s.paths.map(clonePath),
    guides: s.guides.map(cloneGuide),
    symmetry: s.symmetry
      ? { ...s.symmetry, origin: { x: s.symmetry.origin.x, y: s.symmetry.origin.y } }
      : undefined,
    activeAnchors: s.activeAnchors.map(cloneAnchor),
  };
}

function buildConstructGuide(
  draft: ConstructDraftState,
  polygonSides: number,
  invZoom: number,
  id: string,
): ConstructionGuide | null {
  const { kind, start, current, shift, alt } = draft;
  const minDim = 3 * invZoom;

  switch (kind) {
    case "circle": {
      let r = distance(start, current);
      if (shift) {
        r = Math.max(8, Math.round(r / 8) * 8);
      }
      if (r < minDim) return null;
      return { id, kind: "circle", cx: start.x, cy: start.y, r };
    }
    case "line": {
      if (distance(start, current) < minDim) return null;
      return {
        id,
        kind: "line",
        x1: start.x,
        y1: start.y,
        x2: current.x,
        y2: current.y,
        infinite: false,
      };
    }
    case "rect": {
      let dx = current.x - start.x;
      let dy = current.y - start.y;
      if (shift) {
        const side = Math.max(Math.abs(dx), Math.abs(dy));
        dx = (dx < 0 ? -1 : 1) * side;
        dy = (dy < 0 ? -1 : 1) * side;
      }
      let x: number;
      let y: number;
      let width: number;
      let height: number;
      if (alt) {
        width = Math.abs(dx) * 2;
        height = Math.abs(dy) * 2;
        x = start.x - Math.abs(dx);
        y = start.y - Math.abs(dy);
      } else {
        x = Math.min(start.x, start.x + dx);
        y = Math.min(start.y, start.y + dy);
        width = Math.abs(dx);
        height = Math.abs(dy);
      }
      if (width < minDim || height < minDim) return null;
      return { id, kind: "rect", x, y, width, height };
    }
    case "polygon": {
      const r = distance(start, current);
      if (r < minDim) return null;
      const rawAngle = angleDegBetween(start, current);
      const rotationDeg = shift ? Math.round(rawAngle / 15) * 15 : rawAngle;
      return {
        id,
        kind: "polygon",
        cx: start.x,
        cy: start.y,
        r,
        sides: Math.max(3, Math.min(12, Math.round(polygonSides))),
        rotationDeg,
      };
    }
    case "axis": {
      const dist = distance(start, current);
      const rawAngle = dist < 4 * invZoom ? 90 : angleDegBetween(start, current);
      const angleDeg = shift ? Math.round(rawAngle / 15) * 15 : rawAngle;
      return { id, kind: "axis", origin: { x: start.x, y: start.y }, angleDeg };
    }
  }
}

function translateGuideLocal(guide: ConstructionGuide, dx: number, dy: number): ConstructionGuide {
  switch (guide.kind) {
    case "circle":
      return { ...guide, cx: guide.cx + dx, cy: guide.cy + dy };
    case "line":
      return {
        ...guide,
        x1: guide.x1 + dx,
        y1: guide.y1 + dy,
        x2: guide.x2 + dx,
        y2: guide.y2 + dy,
      };
    case "rect":
      return { ...guide, x: guide.x + dx, y: guide.y + dy };
    case "polygon":
      return { ...guide, cx: guide.cx + dx, cy: guide.cy + dy };
    case "axis":
      return { ...guide, origin: { x: guide.origin.x + dx, y: guide.origin.y + dy } };
  }
}

function hitTestGuide(pt: PenPoint, guide: ConstructionGuide, maxDist: number): boolean {
  if (guide.kind === "circle") {
    const c = { x: guide.cx, y: guide.cy };
    const d = distance(pt, c);
    return Math.abs(d - guide.r) <= maxDist || d <= maxDist;
  }
  const segs = guideToSegments(guide);
  for (const seg of segs) {
    const proj = projectPointToLine(pt, seg.a, seg.b, !seg.infinite);
    if (distance(pt, proj) <= maxDist) return true;
  }
  return false;
}

function computeFilletWidget(
  path: VectorPath,
  anchorIndex: number,
  invZoom: number,
): FilletWidgetGeom | null {
  const n = path.anchors.length;
  if (n < 3 || anchorIndex < 0 || anchorIndex >= n) return null;
  if (!path.closed && (anchorIndex === 0 || anchorIndex === n - 1)) return null;

  const curr = path.anchors[anchorIndex]!;
  if (hasHandle(curr, "handleIn") || hasHandle(curr, "handleOut")) return null;

  const prev = path.anchors[(anchorIndex - 1 + n) % n]!;
  const next = path.anchors[(anchorIndex + 1) % n]!;
  if (hasHandle(prev, "handleOut") || hasHandle(next, "handleIn")) return null;

  const vInX = prev.x - curr.x;
  const vInY = prev.y - curr.y;
  const vOutX = next.x - curr.x;
  const vOutY = next.y - curr.y;
  const lenIn = Math.hypot(vInX, vInY);
  const lenOut = Math.hypot(vOutX, vOutY);
  if (lenIn < 4 || lenOut < 4) return null;

  const uInX = vInX / lenIn;
  const uInY = vInY / lenIn;
  const uOutX = vOutX / lenOut;
  const uOutY = vOutY / lenOut;

  const dot = Math.max(-1, Math.min(1, uInX * uOutX + uInY * uOutY));
  const interiorAngle = Math.acos(dot);
  if (interiorAngle < 0.05 || Math.abs(Math.PI - interiorAngle) < 0.05) return null;

  const bx = uInX + uOutX;
  const by = uInY + uOutY;
  const bLen = Math.hypot(bx, by);
  if (bLen < 1e-4) return null;
  const bisector: PenPoint = { x: bx / bLen, y: by / bLen };

  const halfAngle = interiorAngle * 0.5;
  const tanHalf = Math.tan(halfAngle);
  const sinHalf = Math.max(0.15, Math.sin(halfAngle));
  const maxOffset = Math.min(lenIn, lenOut) * 0.5;
  const maxR = Math.min(120, maxOffset * tanHalf);
  if (maxR < 1) return null;

  const currentR = Math.max(0, Math.min(maxR, curr.cornerRadius ?? 0));
  const baseInset = Math.min(14 * invZoom, Math.min(lenIn, lenOut) * 0.35);
  const distAlongBisector = baseInset + currentR / sinHalf;

  return {
    vertex: { x: curr.x, y: curr.y },
    bisector,
    handlePos: {
      x: curr.x + bisector.x * distAlongBisector,
      y: curr.y + bisector.y * distAlongBisector,
    },
    sinHalf,
    baseInset,
    maxR,
    currentR,
  };
}

function snapArcBulgeShift(
  start: PenPoint,
  end: PenPoint,
  rawPt: PenPoint,
): { point: PenPoint; label: string } {
  const chord = distance(start, end);
  if (chord < 1) return { point: rawPt, label: "180°" };
  const half = chord * 0.5;
  const mid = midpoint(start, end);
  const ux = (end.x - start.x) / chord;
  const uy = (end.y - start.y) / chord;
  const nx = -uy;
  const ny = ux;

  const signedSagitta = (rawPt.x - mid.x) * nx + (rawPt.y - mid.y) * ny;
  const sign = signedSagitta >= 0 ? 1 : -1;
  const mag = Math.abs(signedSagitta);

  const sagitta90 = half * (Math.SQRT2 - 1);
  const sagitta180 = half;
  const use180 = Math.abs(mag - sagitta180) <= Math.abs(mag - sagitta90);
  const targetSagitta = use180 ? sagitta180 : sagitta90;

  return {
    point: {
      x: mid.x + nx * sign * targetSagitta,
      y: mid.y + ny * sign * targetSagitta,
    },
    label: use180 ? "180°" : "90°",
  };
}

function getExtendedLineEndpoints(
  origin: PenPoint,
  angleDeg: number,
  span: number,
): { x1: number; y1: number; x2: number; y2: number } {
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(rad) * span;
  const dy = Math.sin(rad) * span;
  return {
    x1: origin.x - dx,
    y1: origin.y - dy,
    x2: origin.x + dx,
    y2: origin.y + dy,
  };
}

function renderDiamondPoints(cx: number, cy: number, r: number): string {
  return `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`;
}

/**
 * Interactive Geometric Construction Pen Overlay & Round-Trip Vector Editor.
 * Supports Precision Pen, Auto-Curve, 3-Point Arc, Non-Printing Construction Guides,
 * Shape Builder (Unite / Alt+Subtract), Direct Anchor/Handle/Segment/Fillet Editing,
 * Live Mirror Symmetry, Smart Snapping, and Technical Drafting HUD.
 */
export function CanvasPenOverlay({
  viewport,
  screenToCanvas,
  existingItems,
  editingFrame = null,
  activeBreakpoint = "desktop",
  commitRef,
  spaceHeldRef,
  dispatch,
  onDone,
}: CanvasPenOverlayProps) {
  const [initialFrame] = React.useState(() => editingFrame);
  const [initialBreakpoint] = React.useState<Breakpoint>(() => activeBreakpoint);
  const [initialDoc] = React.useState<VectorDocumentData | null>(
    () => (editingFrame ? extractVectorDocumentFromFrame(editingFrame, activeBreakpoint) : null),
  );

  const [mode, setMode] = React.useState<PenSubMode>(() =>
    initialDoc && initialDoc.paths.length > 0 ? "edit" : "pen",
  );
  const [constructKind, setConstructKind] = React.useState<ConstructPrimitiveKind>("circle");
  const [polygonSides, setPolygonSides] = React.useState<number>(6);
  const [snapEnabled, setSnapEnabled] = React.useState<boolean>(true);
  const [gridSnap, setGridSnap] = React.useState<boolean>(false);

  const [paths, setPaths] = React.useState<VectorPath[]>(() =>
    initialDoc ? initialDoc.paths.map(clonePath) : [],
  );
  const [guides, setGuides] = React.useState<ConstructionGuide[]>(() =>
    initialDoc ? initialDoc.guides.map(cloneGuide) : [],
  );
  const [symmetry, setSymmetry] = React.useState<VectorSymmetry | undefined>(() =>
    initialDoc?.symmetry
      ? { ...initialDoc.symmetry, origin: { ...initialDoc.symmetry.origin } }
      : undefined,
  );
  const [activeAnchors, setActiveAnchors] = React.useState<PenAnchor[]>([]);

  // Arc 3-click state
  const [arcStart, setArcStart] = React.useState<PenPoint | null>(null);
  const [arcEnd, setArcEnd] = React.useState<PenPoint | null>(null);

  // Construct draft preview state
  const [constructDraft, setConstructDraft] = React.useState<ConstructDraftState | null>(null);

  // Shape Builder state
  const [hoveredFaceId, setHoveredFaceId] = React.useState<string | null>(null);
  const [sweepFaceIds, setSweepFaceIds] = React.useState<string[]>([]);
  const [sweepSubtract, setSweepSubtract] = React.useState<boolean>(false);

  // Edit mode selection state
  const [selectedAnchor, setSelectedAnchor] = React.useState<SelectedAnchorRef | null>(null);
  const [selectedGuideId, setSelectedGuideId] = React.useState<string | null>(null);

  // Cursor & snap feedback state
  const [cursorPt, setCursorPt] = React.useState<PenPoint | null>(null);
  const [cursorScreen, setCursorScreen] = React.useState<PenPoint | null>(null);
  const [snapResult, setSnapResult] = React.useState<SnapResult | null>(null);
  const [shiftHeld, setShiftHeld] = React.useState<boolean>(false);
  const [altHeld, setAltHeld] = React.useState<boolean>(false);
  const [activeFilletReadout, setActiveFilletReadout] = React.useState<number | null>(null);
  const [activeDragKind, setActiveDragKind] = React.useState<ActiveDrag["kind"] | null>(null);
  const [commitError, setCommitError] = React.useState<string | null>(null);

  const overlayRef = React.useRef<HTMLDivElement>(null);
  const dragRef = React.useRef<ActiveDrag | null>(null);
  const pointerSessionRef = React.useRef<PointerSession | null>(null);
  const undoStackRef = React.useRef<VectorSessionSnapshot[]>([]);
  const redoStackRef = React.useRef<VectorSessionSnapshot[]>([]);
  const hasEditsRef = React.useRef<boolean>(false);
  const lastFilletUndoTsRef = React.useRef<number>(0);
  const suppressNextDblClickRef = React.useRef(false);

  const setActiveDrag = React.useCallback((next: ActiveDrag | null) => {
    dragRef.current = next;
    setActiveDragKind(next ? next.kind : null);
  }, []);

  // Latest state ref for event handlers (useLayoutEffect avoids stale reads on rapid taps)
  const stateRef = React.useRef({
    mode,
    paths,
    guides,
    symmetry,
    activeAnchors,
    arcStart,
    arcEnd,
    constructKind,
    polygonSides,
    selectedAnchor,
    selectedGuideId,
    snapEnabled,
    gridSnap,
    sweepFaceIds,
    sweepSubtract,
  });
  React.useLayoutEffect(() => {
    stateRef.current = {
      mode,
      paths,
      guides,
      symmetry,
      activeAnchors,
      arcStart,
      arcEnd,
      constructKind,
      polygonSides,
      selectedAnchor,
      selectedGuideId,
      snapEnabled,
      gridSnap,
      sweepFaceIds,
      sweepSubtract,
    };
  }, [
    mode,
    paths,
    guides,
    symmetry,
    activeAnchors,
    arcStart,
    arcEnd,
    constructKind,
    polygonSides,
    selectedAnchor,
    selectedGuideId,
    snapEnabled,
    gridSnap,
    sweepFaceIds,
    sweepSubtract,
  ]);

  const invZoom = 1 / Math.max(viewport.zoom, 0.25);
  const snapRadius = 10 * invZoom;
  const closeRadius = 11 * invZoom;

  const cancelPointerDrag = React.useCallback(() => {
    const session = pointerSessionRef.current;
    if (!session) return;
    pointerSessionRef.current = null;
    const { pointerId, snapshot } = session;
    if (overlayRef.current?.hasPointerCapture(pointerId)) {
      overlayRef.current.releasePointerCapture(pointerId);
    }
    setPaths(snapshot.paths);
    setGuides(snapshot.guides);
    setSymmetry(snapshot.symmetry);
    setActiveAnchors(snapshot.activeAnchors);
    undoStackRef.current = session.undo;
    redoStackRef.current = session.redo;
    hasEditsRef.current = session.hasEdits;
    suppressNextDblClickRef.current = false;
    setActiveDrag(null);
    setActiveFilletReadout(null);
    setConstructDraft(null);
    setSweepFaceIds([]);
    setSweepSubtract(false);
    setHoveredFaceId(null);
    setSnapResult(null);
  }, [setActiveDrag]);

  const baseStyle = React.useMemo<VectorStyle>(() => {
    if (paths.length > 0) {
      return { ...paths[paths.length - 1]!.style };
    }
    return { ...DEFAULT_VECTOR_STYLE };
  }, [paths]);

  const makePathStyle = React.useCallback(
    (closed: boolean): VectorStyle => ({
      ...baseStyle,
      fill: closed
        ? baseStyle.fill && baseStyle.fill !== "none"
          ? baseStyle.fill
          : DEFAULT_CLOSED_FILL
        : "none",
    }),
    [baseStyle],
  );

  const pushUndoSnapshot = React.useCallback(
    (override?: Partial<VectorSessionSnapshot>) => {
      const cur = stateRef.current;
      const snap = cloneSnapshot({
        paths: override?.paths ?? cur.paths,
        guides: override?.guides ?? cur.guides,
        symmetry: override && "symmetry" in override ? override.symmetry : cur.symmetry,
        activeAnchors: override?.activeAnchors ?? cur.activeAnchors,
      });
      undoStackRef.current.push(snap);
      if (undoStackRef.current.length > MAX_HISTORY) {
        undoStackRef.current.shift();
      }
      redoStackRef.current = [];
      hasEditsRef.current = true;
      setCommitError(null);
    },
    [],
  );

  const handleUndo = React.useCallback(() => {
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    setCommitError(null);
    const cur = stateRef.current;
    redoStackRef.current.push(
      cloneSnapshot({
        paths: cur.paths,
        guides: cur.guides,
        symmetry: cur.symmetry,
        activeAnchors: cur.activeAnchors,
      }),
    );
    setPaths(prev.paths);
    setGuides(prev.guides);
    setSymmetry(prev.symmetry);
    setActiveAnchors(prev.activeAnchors);
    setArcStart(null);
    setArcEnd(null);
    setSelectedAnchor(null);
    setSelectedGuideId(null);
  }, []);

  const handleRedo = React.useCallback(() => {
    const next = redoStackRef.current.pop();
    if (!next) return;
    setCommitError(null);
    const cur = stateRef.current;
    undoStackRef.current.push(
      cloneSnapshot({
        paths: cur.paths,
        guides: cur.guides,
        symmetry: cur.symmetry,
        activeAnchors: cur.activeAnchors,
      }),
    );
    setPaths(next.paths);
    setGuides(next.guides);
    setSymmetry(next.symmetry);
    setActiveAnchors(next.activeAnchors);
    setArcStart(null);
    setArcEnd(null);
    setSelectedAnchor(null);
    setSelectedGuideId(null);
  }, []);

  // Precompute guide intersections for visual diamonds & quick lookup
  const guideIntersections = React.useMemo<PenPoint[]>(
    () => (guides.length > 0 ? computeGuideIntersections(guides, paths) : []),
    [guides, paths],
  );

  // Shape Builder planar arrangement (computed only while in Build mode)
  const arrangement = React.useMemo<ShapeBuilderArrangement | null>(
    () => (mode === "build" ? buildShapeArrangement(guides, paths) : null),
    [mode, guides, paths],
  );

  // Finalize current open activeAnchors into paths[]
  const flushActiveDraft = React.useCallback(
    (closed = false): VectorPath[] => {
      const cur = stateRef.current;
      const draft = cur.activeAnchors;
      if (draft.length < 2) {
        if (draft.length > 0) setActiveAnchors([]);
        return cur.paths;
      }
      const finalizedAnchors =
        cur.mode === "curve" ? fitAutoCurveHandles(draft, closed, 0.5) : draft.map(cloneAnchor);
      const nextPath: VectorPath = {
        id: makeUid("vpath"),
        anchors: finalizedAnchors,
        closed,
        style: makePathStyle(closed),
      };
      const nextPaths = [...cur.paths, nextPath];
      setPaths(nextPaths);
      setActiveAnchors([]);
      setArcStart(null);
      setArcEnd(null);
      return nextPaths;
    },
    [makePathStyle],
  );

  // Commit entire vector document to canvas state
  const commitDocument = React.useCallback((): boolean => {
      if (dragRef.current) return false;
      const cur = stateRef.current;
      let finalPaths = cur.paths;
      if (cur.activeAnchors.length >= 2) {
        const finalizedAnchors =
          cur.mode === "curve"
            ? fitAutoCurveHandles(cur.activeAnchors, false, 0.5)
            : cur.activeAnchors.map(cloneAnchor);
        finalPaths = [
          ...cur.paths,
          {
            id: makeUid("vpath"),
            anchors: finalizedAnchors,
            closed: false,
            style: makePathStyle(false),
          },
        ];
      }

      const validPaths = finalPaths.filter((p) => p.anchors.length >= 2);
      const doc: VectorDocumentData = {
        version: 1,
        paths: validPaths,
        guides: cur.guides,
        ...(cur.symmetry ? { symmetry: cur.symmetry } : {}),
      };

      if (editingFrame) {
        if (!hasEditsRef.current || JSON.stringify(doc) === JSON.stringify(initialDoc)) {
          onDone();
          return true;
        }
        if (editingFrame.locked || !isEditableVectorFrame(editingFrame)) {
          setCommitError("This vector can no longer be edited. Discard the draft to exit.");
          return false;
        }
        if (editingFrame !== initialFrame && (
          JSON.stringify(extractVectorDocumentFromFrame(editingFrame, initialBreakpoint)) !== JSON.stringify(initialDoc) ||
          JSON.stringify(editingFrame.children[0]?.content?.svgElements) !==
            JSON.stringify(initialFrame?.children[0]?.content?.svgElements)
        )) {
          setCommitError("This vector changed during editing. Discard the draft and reopen it to edit the latest version.");
          return false;
        }

        if (validPaths.length === 0) {
          dispatch({ type: "PUSH_HISTORY", description: "Deleted vector" });
          dispatch({ type: "REMOVE_ITEM", itemId: editingFrame.id });
          onDone();
          return true;
        }
        const changes = updateVectorFrameItem(editingFrame, doc, initialBreakpoint);
        if (!changes) {
          setCommitError("This vector exceeds the save limits. Remove some paths, points, or guides and try again.");
          return false;
        }
        dispatch({ type: "PUSH_HISTORY", description: "Edited vector" });
        dispatch({ type: "UPDATE_ITEM", itemId: editingFrame.id, changes });
        dispatch({ type: "SELECT_ITEM", itemId: editingFrame.id });
        onDone();
        return true;
      }

      if (validPaths.length === 0) {
        if (doc.guides.length > 0) {
          setCommitError("Draw a path or build a region to save these guides.");
          return false;
        }
        onDone();
        return true;
      }

      const item = vectorDocumentToFrameItem(doc, existingItems);
      if (!item) {
        setCommitError("This vector exceeds the save limits. Remove some paths, points, or guides and try again.");
        return false;
      }
      dispatch({ type: "PUSH_HISTORY", description: "Drew vector" });
      dispatch({ type: "ADD_ITEM", item });
      dispatch({ type: "SELECT_ITEM", itemId: item.id });
      onDone();
      return true;
    }, [dispatch, editingFrame, existingItems, initialBreakpoint, initialDoc, initialFrame, makePathStyle, onDone]);

  React.useLayoutEffect(() => {
    if (!commitRef) return;
    commitRef.current = commitDocument;
    return () => {
      commitRef.current = null;
    };
  }, [commitDocument, commitRef]);

  const finishOpenDraft = React.useCallback(() => {
    const cur = stateRef.current;
    if (!editingFrame && cur.paths.length === 0 && cur.guides.length === 0) {
      commitDocument();
    } else {
      pushUndoSnapshot();
      flushActiveDraft(false);
    }
  }, [commitDocument, editingFrame, flushActiveDraft, pushUndoSnapshot]);

  // Pen and Curve can share a draft. Finish it before starting an independent Arc or other mode.
  const handleModeChange = React.useCallback(
    (nextMode: PenSubMode) => {
      const cur = stateRef.current;
      if (nextMode === cur.mode || dragRef.current) return;
      const keepsDraft = (cur.mode === "pen" || cur.mode === "curve") &&
        (nextMode === "pen" || nextMode === "curve");
      if (!keepsDraft) {
        if (cur.activeAnchors.length >= 2) {
          pushUndoSnapshot();
          flushActiveDraft(false);
        } else {
          setActiveAnchors([]);
        }
      }
      setArcStart(null);
      setArcEnd(null);
      setConstructDraft(null);
      setHoveredFaceId(null);
      setSweepFaceIds([]);
      if (nextMode !== "edit") {
        setSelectedAnchor(null);
        setSelectedGuideId(null);
      }
      setMode(nextMode);
    },
    [flushActiveDraft, pushUndoSnapshot],
  );

  // Toggle Mirror symmetry
  const handleToggleMirror = React.useCallback(() => {
    const cur = stateRef.current;
    pushUndoSnapshot();
    if (cur.symmetry?.enabled) {
      setSymmetry({ ...cur.symmetry, enabled: false });
      return;
    }

    // Prefer existing axis guide if present
    const axisGuide = cur.guides.find((g) => g.kind === "axis");
    if (axisGuide && axisGuide.kind === "axis") {
      setSymmetry({
        enabled: true,
        origin: { x: axisGuide.origin.x, y: axisGuide.origin.y },
        axisAngleDeg: axisGuide.angleDeg,
      });
      return;
    }

    if (cur.symmetry) {
      setSymmetry({ ...cur.symmetry, enabled: true });
      return;
    }

    // Compute default vertical axis through centroid of existing geometry or viewport center
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const include = (pt: PenPoint) => {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    };
    for (const p of cur.paths) {
      for (const a of p.anchors) include(a);
    }
    for (const a of cur.activeAnchors) include(a);
    for (const g of cur.guides) {
      if (g.kind === "circle" || g.kind === "polygon") include({ x: g.cx, y: g.cy });
      else if (g.kind === "rect") include({ x: g.x + g.width * 0.5, y: g.y + g.height * 0.5 });
      else if (g.kind === "line") {
        include({ x: g.x1, y: g.y1 });
        include({ x: g.x2, y: g.y2 });
      }
    }

    let origin: PenPoint;
    if (Number.isFinite(minX)) {
      origin = { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5 };
    } else {
      const rect = overlayRef.current?.getBoundingClientRect();
      origin = rect
        ? screenToCanvas(rect.left + rect.width * 0.5, rect.top + rect.height * 0.5)
        : screenToCanvas(window.innerWidth * 0.5, window.innerHeight * 0.5);
    }

    setSymmetry({ enabled: true, origin, axisAngleDeg: 90 });
  }, [pushUndoSnapshot, screenToCanvas]);

  const handleClearGuides = React.useCallback(() => {
    if (stateRef.current.guides.length === 0) return;
    pushUndoSnapshot();
    setGuides([]);
    setSelectedGuideId(null);
  }, [pushUndoSnapshot]);

  // Edit mode bar actions
  const selectedAnchorInfo = React.useMemo<SelectedAnchorInfo | null>(() => {
    if (mode !== "edit" || !selectedAnchor) return null;
    const path = paths.find((p) => p.id === selectedAnchor.pathId);
    if (!path) return null;
    const anchor = path.anchors[selectedAnchor.anchorIndex];
    if (!anchor) return null;
    const isSmooth = hasHandle(anchor, "handleIn") || hasHandle(anchor, "handleOut");
    const filletGeom = computeFilletWidget(path, selectedAnchor.anchorIndex, invZoom);
    return {
      isSharpCorner: !isSmooth,
      canFillet: filletGeom !== null,
      cornerRadius: anchor.cornerRadius ?? 0,
      isSmooth,
    };
  }, [invZoom, mode, paths, selectedAnchor]);

  const handleCornerRadiusChange = React.useCallback(
    (radius: number) => {
      const sel = stateRef.current.selectedAnchor;
      if (!sel) return;
      const now = Date.now();
      if (now - lastFilletUndoTsRef.current > 400) {
        pushUndoSnapshot();
      }
      lastFilletUndoTsRef.current = now;
      setPaths((prev) =>
        prev.map((p) => {
          if (p.id !== sel.pathId) return p;
          const nextAnchors = p.anchors.map((a, idx) =>
            idx === sel.anchorIndex
              ? { ...a, cornerRadius: radius > 0 ? radius : undefined }
              : a,
          );
          return { ...p, anchors: nextAnchors };
        }),
      );
    },
    [pushUndoSnapshot],
  );

  const toggleAnchorSmoothAt = React.useCallback(
    (pathId: string, anchorIndex: number) => {
      pushUndoSnapshot();
      setPaths((prev) =>
        prev.map((p) => {
          if (p.id !== pathId) return p;
          const target = p.anchors[anchorIndex];
          if (!target) return p;
          const currentlySmooth = hasHandle(target, "handleIn") || hasHandle(target, "handleOut");
          if (currentlySmooth) {
            const nextAnchors = p.anchors.map((a, idx) =>
              idx === anchorIndex
                ? { x: a.x, y: a.y, mode: "corner" as const }
                : a,
            );
            return { ...p, anchors: nextAnchors };
          }
          // Convert sharp corner -> smooth with auto-fitted collinear handles at this vertex
          const temp = p.anchors.map((a, idx) =>
            idx === anchorIndex
              ? { x: a.x, y: a.y, mode: "smooth" as const }
              : { ...a, mode: "symmetric" as const },
          );
          const fitted = fitAutoCurveHandles(temp, p.closed, 0.5);
          const fittedTarget = fitted[anchorIndex]!;
          const nextAnchors = p.anchors.map((a, idx) =>
            idx === anchorIndex
              ? {
                  x: a.x,
                  y: a.y,
                  ...(fittedTarget.handleIn ? { handleIn: fittedTarget.handleIn } : {}),
                  ...(fittedTarget.handleOut ? { handleOut: fittedTarget.handleOut } : {}),
                  mode: "smooth" as const,
                }
              : a,
          );
          return { ...p, anchors: nextAnchors };
        }),
      );
    },
    [pushUndoSnapshot],
  );

  const handleToggleSelectedAnchorSmooth = React.useCallback(() => {
    const sel = stateRef.current.selectedAnchor;
    if (!sel) return;
    toggleAnchorSmoothAt(sel.pathId, sel.anchorIndex);
  }, [toggleAnchorSmoothAt]);

  const handleDeleteSelection = React.useCallback(() => {
    const cur = stateRef.current;
    if (cur.selectedAnchor) {
      pushUndoSnapshot();
      const { pathId, anchorIndex } = cur.selectedAnchor;
      setPaths((prev) =>
        prev
          .map((p) => {
            if (p.id !== pathId) return p;
            const nextAnchors = p.anchors.filter((_, idx) => idx !== anchorIndex);
            return { ...p, anchors: nextAnchors };
          })
          .filter((p) => p.anchors.length >= 2),
      );
      setSelectedAnchor(null);
      return;
    }
    if (cur.selectedGuideId) {
      pushUndoSnapshot();
      setGuides((prev) => prev.filter((g) => g.id !== cur.selectedGuideId));
      setSelectedGuideId(null);
    }
  }, [pushUndoSnapshot]);

  // Global keyboard shortcuts (capture phase while overlay is mounted)
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || isModalDialogOpen(document) || !shouldCanvasHandleKey(e)) {
        return;
      }
      if (e.key === "Shift") setShiftHeld(true);
      if (e.key === "Alt") setAltHeld(true);

      const isMod = e.metaKey || e.ctrlKey;
      const key = e.key;
      if (!isMod && (key === "Enter" || e.code === "Space") &&
        resolveKeyboardTarget(e.target)?.closest("[data-pen-mode-bar] button")) {
        e.stopPropagation();
        return;
      }
      // Keep native focus traversal while preventing the canvas selection shortcut.
      if (key === "Tab") {
        e.stopPropagation();
        return;
      }
      if (dragRef.current && (isMod || key === "Enter" || key === "Escape" || key === "Backspace" || key === "Delete")) {
        e.preventDefault();
        e.stopPropagation();
        if (key === "Escape") cancelPointerDrag();
        return;
      }

      // Internal session Undo / Redo
      if (isMod && key.toLowerCase() === "z") {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
        return;
      }
      if (isMod && key.toLowerCase() === "y") {
        e.preventDefault();
        e.stopPropagation();
        handleRedo();
        return;
      }

      // Cmd/Ctrl + Enter always commits entire document
      if (isMod && key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        commitDocument();
        return;
      }

      // Sub-mode switching (no modifier keys)
      if (!isMod && !e.altKey) {
        if (key === "1") {
          e.preventDefault();
          e.stopPropagation();
          handleModeChange("pen");
          return;
        }
        if (key === "2") {
          e.preventDefault();
          e.stopPropagation();
          handleModeChange("curve");
          return;
        }
        if (key === "3") {
          e.preventDefault();
          e.stopPropagation();
          handleModeChange("arc");
          return;
        }
        if (key === "4") {
          e.preventDefault();
          e.stopPropagation();
          handleModeChange("construct");
          return;
        }
        if (key === "5") {
          e.preventDefault();
          e.stopPropagation();
          handleModeChange("build");
          return;
        }
        if (key === "a" || key === "A") {
          e.preventDefault();
          e.stopPropagation();
          handleModeChange("edit");
          return;
        }
        if (stateRef.current.mode === "construct" && key === "[") {
          e.preventDefault();
          e.stopPropagation();
          setPolygonSides((s) => Math.max(3, s - 1));
          return;
        }
        if (stateRef.current.mode === "construct" && key === "]") {
          e.preventDefault();
          e.stopPropagation();
          setPolygonSides((s) => Math.min(12, s + 1));
          return;
        }
      }

      if (key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        const cur = stateRef.current;
        if (cur.activeAnchors.length >= 2) {
          finishOpenDraft();
          return;
        }
        commitDocument();
        return;
      }

      if (key === "Backspace" || key === "Delete") {
        e.preventDefault();
        e.stopPropagation();
        const cur = stateRef.current;
        if (cur.arcEnd || cur.arcStart) {
          if (cur.arcEnd) setArcEnd(null);
          else setArcStart(null);
          return;
        }
        if (cur.activeAnchors.length > 0) {
          pushUndoSnapshot();
          setActiveAnchors((prev) => {
            const next = prev.slice(0, -1);
            return cur.mode === "curve" && next.length >= 2
              ? fitAutoCurveHandles(next, false, 0.5)
              : next;
          });
          return;
        }
        if (cur.mode === "edit" && (cur.selectedAnchor || cur.selectedGuideId)) {
          handleDeleteSelection();
          return;
        }
        return;
      }

      if (key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (commitError) {
          onDone();
          return;
        }
        const cur = stateRef.current;
        if (cur.arcStart || cur.arcEnd) {
          setArcStart(null);
          setArcEnd(null);
          return;
        }
        if (cur.activeAnchors.length >= 2) {
          pushUndoSnapshot();
          flushActiveDraft(false);
          return;
        }
        if (cur.activeAnchors.length === 1) {
          setActiveAnchors([]);
          return;
        }
        if (cur.selectedAnchor || cur.selectedGuideId) {
          setSelectedAnchor(null);
          setSelectedGuideId(null);
          return;
        }
        commitDocument();
        return;
      }

      // Allow Space (pan), zoom shortcuts, and panel/ruler toggles to reach canvas listeners
      if (e.code === "Space") return;
      if (
        isMod &&
        !e.altKey &&
        (key === "=" ||
          key === "+" ||
          key === "-" ||
          key === "_" ||
          key === "0" ||
          (key === "1" && !e.shiftKey))
      ) {
        return;
      }
      if (
        !isMod &&
        !e.altKey &&
        e.shiftKey &&
        (key === "1" || key === "!" || e.code === "Digit1")
      ) {
        return;
      }
      if (!isMod && !e.altKey && !e.shiftKey && (key === "l" || key === "L" || key === "i" || key === "I")) {
        return;
      }
      if (!isMod && !e.altKey && e.shiftKey && (key === "r" || key === "R")) {
        return;
      }

      // Tool shortcuts use the same commit-before-switch handler as the dock.
      // Block other canvas mutations while a vector draft owns the canvas.
      const lower = key.toLowerCase();
      if (
        (!isMod &&
          !e.altKey &&
          !e.shiftKey &&
          ["k", "x"].includes(lower)) ||
        (!isMod && !e.altKey && e.shiftKey && ["c", "d"].includes(lower)) ||
        key === "ArrowUp" ||
        key === "ArrowDown" ||
        key === "ArrowLeft" ||
        key === "ArrowRight" ||
        (isMod && ["d", "x", "v", "a", "g", "[", "]", "{", "}"].includes(lower)) ||
        (isMod && !e.shiftKey && ["b", "i", "u", "c"].includes(lower))
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Shift") setShiftHeld(false);
      if (e.key === "Alt") setAltHeld(false);
    };

    const onBlur = () => {
      setShiftHeld(false);
      setAltHeld(false);
      spaceHeldRef.current = false;
      cancelPointerDrag();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [
    cancelPointerDrag,
    commitDocument,
    commitError,
    finishOpenDraft,
    flushActiveDraft,
    handleDeleteSelection,
    handleModeChange,
    handleRedo,
    handleUndo,
    onDone,
    pushUndoSnapshot,
    spaceHeldRef,
  ]);

  // Compute smart snap for a given canvas point
  const computeSnap = React.useCallback(
    (
      rawPt: PenPoint,
      shiftKey: boolean,
      overrides?: {
        fromAnchor?: PenPoint | null;
        prevAnchor?: PenPoint | null;
        allowClose?: boolean;
        pathsOverride?: readonly VectorPath[];
        activeAnchorsOverride?: readonly PenAnchor[];
      },
    ): SnapResult => {
      const cur = stateRef.current;
      const effActive = overrides?.activeAnchorsOverride ?? cur.activeAnchors;
      const defaultFrom = effActive.length > 0 ? effActive[effActive.length - 1]! : null;
      const defaultPrev = effActive.length >= 2 ? effActive[effActive.length - 2]! : null;
      return snapPointWithGuides(rawPt, {
        guides: cur.guides,
        paths: overrides?.pathsOverride ?? cur.paths,
        guideIntersections: overrides?.pathsOverride ? undefined : guideIntersections,
        activeAnchors: effActive,
        fromAnchor: overrides && "fromAnchor" in overrides ? overrides.fromAnchor : defaultFrom,
        prevAnchor: overrides && "prevAnchor" in overrides ? overrides.prevAnchor : defaultPrev,
        snapEnabled: cur.snapEnabled,
        shiftPressed: shiftKey,
        gridStep: cur.gridSnap ? 16 : 0,
        snapRadius,
        closeRadius,
        allowClose:
          overrides?.allowClose !== undefined ? overrides.allowClose : effActive.length >= 3,
      });
    },
    [closeRadius, guideIntersections, snapRadius],
  );

  // Effective arc start (auto-chains from activeAnchors last point if present)
  const effectiveArcStart: PenPoint | null =
    arcStart ?? (mode === "arc" && activeAnchors.length > 0 ? activeAnchors[activeAnchors.length - 1]! : null);

  // Live arc preview when in step 3 (arcStart + arcEnd set)
  const arcPreview = React.useMemo(() => {
    if (mode !== "arc" || !effectiveArcStart || !arcEnd || !cursorPt) return null;
    const through = shiftHeld
      ? snapArcBulgeShift(effectiveArcStart, arcEnd, cursorPt).point
      : (snapResult?.point ?? cursorPt);
    return arcThroughThreePoints(effectiveArcStart, through, arcEnd);
  }, [arcEnd, cursorPt, effectiveArcStart, mode, shiftHeld, snapResult]);

  // ─── Pointer Handlers ────────────────────────────────────────────────────────

  const updateCursorScreen = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect) return;
    setCursorScreen({
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
  };

  const capturePointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const { paths, guides, symmetry, activeAnchors } = stateRef.current;
    pointerSessionRef.current = {
      pointerId: e.pointerId,
      snapshot: { paths, guides, symmetry, activeAnchors },
      undo: [...undoStackRef.current],
      redo: [...redoStackRef.current],
      hasEdits: hasEditsRef.current,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary || spaceHeldRef.current || pointerSessionRef.current) return;
    if (e.detail < 2) suppressNextDblClickRef.current = false;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.focus({ preventScroll: true });
    updateCursorScreen(e);

    const rawPt = screenToCanvas(e.clientX, e.clientY);
    setCursorPt(rawPt);
    const cur = stateRef.current;

    // ── MODE: BUILD (Shape Builder) ──
    if (cur.mode === "build") {
      if (!arrangement) return;
      const hit = hitTestArrangementFace(arrangement, rawPt);
      if (!hit) return;
      capturePointer(e);
      setActiveDrag({ kind: "build-sweep", subtract: e.altKey, faceIds: [hit.id] });
      setSweepSubtract(e.altKey);
      setSweepFaceIds([hit.id]);
      return;
    }

    // ── MODE: CONSTRUCT (Non-printing guides) ──
    if (cur.mode === "construct") {
      const snapped = computeSnap(rawPt, e.shiftKey, {
        fromAnchor: null,
        prevAnchor: null,
        allowClose: false,
      });
      setSnapResult(snapped);
      capturePointer(e);
      setActiveDrag({
        kind: "construct",
        primitive: cur.constructKind,
        start: snapped.point,
      });
      setConstructDraft({
        kind: cur.constructKind,
        start: snapped.point,
        current: snapped.point,
        shift: e.shiftKey,
        alt: e.altKey,
      });
      return;
    }

    // ── MODE: ARC (3-click geometric arc) ──
    if (cur.mode === "arc") {
      const startPt =
        cur.arcStart ??
        (cur.activeAnchors.length > 0
          ? cur.activeAnchors[cur.activeAnchors.length - 1]!
          : null);

      if (!startPt) {
        const snapped = computeSnap(rawPt, e.shiftKey, {
          fromAnchor: null,
          prevAnchor: null,
          allowClose: false,
        });
        setSnapResult(snapped);
        setArcStart(snapped.point);
        return;
      }

      if (!cur.arcEnd) {
        const snapped = computeSnap(rawPt, e.shiftKey, {
          fromAnchor: startPt,
          prevAnchor: null,
          allowClose: cur.activeAnchors.length >= 2,
        });
        setSnapResult(snapped);
        if (distance(startPt, snapped.point) >= 2 * invZoom) {
          setArcEnd(snapped.point);
        }
        return;
      }

      // Step 3: Commit arc through (startPt, throughPt, arcEnd)
      const throughPt = e.shiftKey
        ? snapArcBulgeShift(startPt, cur.arcEnd, rawPt).point
        : computeSnap(rawPt, false, {
            fromAnchor: null,
            prevAnchor: null,
            allowClose: false,
          }).point;
      const arc = arcThroughThreePoints(startPt, throughPt, cur.arcEnd);
      if (!arc || arc.anchors.length < 2) {
        setArcStart(null);
        setArcEnd(null);
        return;
      }

      pushUndoSnapshot();
      const arcAnchors = arc.anchors;

      if (cur.activeAnchors.length === 0) {
        setActiveAnchors(arcAnchors);
      } else {
        // Chain smoothly onto existing activeAnchors
        const firstAnchor = cur.activeAnchors[0]!;
        const closesLoop =
          cur.activeAnchors.length >= 2 && distance(cur.arcEnd, firstAnchor) <= closeRadius;
        const nextAnchors = cur.activeAnchors.map(cloneAnchor);
        const lastIdx = nextAnchors.length - 1;
        nextAnchors[lastIdx] = {
          ...nextAnchors[lastIdx]!,
          ...(arcAnchors[0]!.handleOut ? { handleOut: arcAnchors[0]!.handleOut } : {}),
        };

        if (closesLoop) {
          const midArc = arcAnchors.slice(1, -1);
          const closingEnd = arcAnchors[arcAnchors.length - 1]!;
          nextAnchors.push(...midArc);
          nextAnchors[0] = {
            ...nextAnchors[0]!,
            ...(closingEnd.handleIn ? { handleIn: closingEnd.handleIn } : {}),
          };
          const closedPath: VectorPath = {
            id: makeUid("vpath"),
            anchors: nextAnchors,
            closed: true,
            style: makePathStyle(true),
          };
          setPaths((prev) => [...prev, closedPath]);
          setActiveAnchors([]);
        } else {
          nextAnchors.push(...arcAnchors.slice(1));
          setActiveAnchors(nextAnchors);
        }
      }

      setArcStart(null);
      setArcEnd(null);
      return;
    }

    // ── MODE: EDIT (Direct Anchor / Handle / Segment / Fillet / Guide) ──
    if (cur.mode === "edit") {
      // 1. Corner fillet widget on currently selected anchor
      if (cur.selectedAnchor) {
        const selPath = cur.paths.find((p) => p.id === cur.selectedAnchor!.pathId);
        if (selPath) {
          const widget = computeFilletWidget(selPath, cur.selectedAnchor.anchorIndex, invZoom);
          if (widget && distance(rawPt, widget.handlePos) <= 9 * invZoom) {
            capturePointer(e);
            setActiveDrag({
              kind: "edit-fillet",
              pathId: selPath.id,
              anchorIndex: cur.selectedAnchor.anchorIndex,
              vertex: widget.vertex,
              bisector: widget.bisector,
              sinHalf: widget.sinHalf,
              baseInset: widget.baseInset,
              maxR: widget.maxR,
              snapshotPushed: false,
            });
            setActiveFilletReadout(Math.round(widget.currentR));
            return;
          }
        }
      }

      // 2. Bezier handle hit-test on selected path / anchor
      const handleHitRadius = 8 * invZoom;
      for (const path of cur.paths) {
        for (let i = 0; i < path.anchors.length; i += 1) {
          const a = path.anchors[i]!;
          const showHandlesForAnchor =
            cur.selectedAnchor?.pathId === path.id &&
            (cur.selectedAnchor.anchorIndex === i ||
              Math.abs(cur.selectedAnchor.anchorIndex - i) === 1 ||
              (path.closed &&
                ((cur.selectedAnchor.anchorIndex === 0 && i === path.anchors.length - 1) ||
                  (cur.selectedAnchor.anchorIndex === path.anchors.length - 1 && i === 0))));
          if (!showHandlesForAnchor) continue;
          if (a.handleOut && distance(rawPt, a.handleOut) <= handleHitRadius) {
            capturePointer(e);
            setSelectedAnchor({ pathId: path.id, anchorIndex: i });
            setSelectedGuideId(null);
            setActiveDrag({
              kind: "edit-handle",
              pathId: path.id,
              anchorIndex: i,
              which: "handleOut",
              snapshotPushed: false,
            });
            return;
          }
          if (a.handleIn && distance(rawPt, a.handleIn) <= handleHitRadius) {
            capturePointer(e);
            setSelectedAnchor({ pathId: path.id, anchorIndex: i });
            setSelectedGuideId(null);
            setActiveDrag({
              kind: "edit-handle",
              pathId: path.id,
              anchorIndex: i,
              which: "handleIn",
              snapshotPushed: false,
            });
            return;
          }
        }
      }

      // 3. Anchor hit-test across all paths
      const anchorHitRadius = 9 * invZoom;
      for (let pIdx = cur.paths.length - 1; pIdx >= 0; pIdx -= 1) {
        const path = cur.paths[pIdx]!;
        for (let i = 0; i < path.anchors.length; i += 1) {
          const a = path.anchors[i]!;
          if (distance(rawPt, a) <= anchorHitRadius) {
            setSelectedAnchor({ pathId: path.id, anchorIndex: i });
            setSelectedGuideId(null);
            if (e.detail >= 2) {
              toggleAnchorSmoothAt(path.id, i);
              return;
            }
            capturePointer(e);
            setActiveDrag({
              kind: "edit-anchor",
              pathId: path.id,
              anchorIndex: i,
              origin: { x: a.x, y: a.y },
              snapshotPushed: false,
            });
            return;
          }
        }
      }

      // 4. Direct segment bend hit-test
      const segHitRadius = 8 * invZoom;
      for (let pIdx = cur.paths.length - 1; pIdx >= 0; pIdx -= 1) {
        const path = cur.paths[pIdx]!;
        const hit = findNearestSegment(rawPt, path.anchors, path.closed, segHitRadius);
        if (hit) {
          const a = path.anchors[hit.segmentIndex]!;
          const b = path.anchors[(hit.segmentIndex + 1) % path.anchors.length]!;
          capturePointer(e);
          setSelectedAnchor({ pathId: path.id, anchorIndex: hit.segmentIndex });
          setSelectedGuideId(null);
          setActiveDrag({
            kind: "bend-segment",
            pathId: path.id,
            segmentIndex: hit.segmentIndex,
            t: hit.t,
            startA: cloneAnchor(a),
            startB: cloneAnchor(b),
            snapshotPushed: false,
          });
          return;
        }
      }

      // 5. Construction guide hit-test
      const guideHitRadius = 8 * invZoom;
      for (let gIdx = cur.guides.length - 1; gIdx >= 0; gIdx -= 1) {
        const guide = cur.guides[gIdx]!;
        if (hitTestGuide(rawPt, guide, guideHitRadius)) {
          capturePointer(e);
          setSelectedGuideId(guide.id);
          setSelectedAnchor(null);
          setActiveDrag({
            kind: "move-guide",
            guideId: guide.id,
            startPt: rawPt,
            initialGuide: cloneGuide(guide),
            snapshotPushed: false,
          });
          return;
        }
      }

      // 6. Empty canvas click deselects
      setSelectedAnchor(null);
      setSelectedGuideId(null);
      return;
    }

    // ── MODE: CURVE (Auto-Smooth Curvature Pen) ──
    if (cur.mode === "curve") {
      // Check closing loop on first anchor
      if (cur.activeAnchors.length >= 3 && distance(rawPt, cur.activeAnchors[0]!) <= closeRadius) {
        pushUndoSnapshot();
        const fittedClosed = fitAutoCurveHandles(cur.activeAnchors, true, 0.5);
        const newPath: VectorPath = {
          id: makeUid("vpath"),
          anchors: fittedClosed,
          closed: true,
          style: makePathStyle(true),
        };
        setPaths((prev) => [...prev, newPath]);
        setActiveAnchors([]);
        return;
      }

      // Check clicking an existing active anchor to toggle corner/smooth (double-click) or drag it live
      for (let i = 0; i < cur.activeAnchors.length; i += 1) {
        const a = cur.activeAnchors[i]!;
        if (distance(rawPt, a) <= 8 * invZoom) {
          if (e.detail >= 2) {
            suppressNextDblClickRef.current = true;
            pushUndoSnapshot();
            setActiveAnchors((prev) => {
              const toggled = prev.map((pt, idx) =>
                idx === i
                  ? {
                      x: pt.x,
                      y: pt.y,
                      mode: (pt.mode === "corner" ? "auto" : "corner") as PenAnchor["mode"],
                    }
                  : pt,
              );
              return fitAutoCurveHandles(toggled, false, 0.5);
            });
            return;
          }
          capturePointer(e);
          setActiveDrag({ kind: "curve-anchor", anchorIndex: i, snapshotPushed: false });
          return;
        }
      }

      const snapped = computeSnap(rawPt, e.shiftKey);
      setSnapResult(snapped);
      pushUndoSnapshot();
      const nextRaw: PenAnchor[] = [
        ...cur.activeAnchors,
        { x: snapped.point.x, y: snapped.point.y, mode: "auto" },
      ];
      setActiveAnchors(nextRaw.length >= 2 ? fitAutoCurveHandles(nextRaw, false, 0.5) : nextRaw);
      return;
    }

    // ── MODE: PEN (Precision Bezier Pen) ──
    // Direct segment bending when no active draft is in progress
    if (cur.activeAnchors.length === 0 && cur.paths.length > 0) {
      let nearExistingAnchor = false;
      for (const path of cur.paths) {
        for (const a of path.anchors) {
          if (distance(rawPt, a) <= 7 * invZoom) {
            nearExistingAnchor = true;
            break;
          }
        }
        if (nearExistingAnchor) break;
      }
      if (!nearExistingAnchor) {
        for (let pIdx = cur.paths.length - 1; pIdx >= 0; pIdx -= 1) {
          const path = cur.paths[pIdx]!;
          const hit = findNearestSegment(rawPt, path.anchors, path.closed, 7 * invZoom);
          if (hit) {
            const a = path.anchors[hit.segmentIndex]!;
            const b = path.anchors[(hit.segmentIndex + 1) % path.anchors.length]!;
            capturePointer(e);
            setActiveDrag({
              kind: "bend-segment",
              pathId: path.id,
              segmentIndex: hit.segmentIndex,
              t: hit.t,
              startA: cloneAnchor(a),
              startB: cloneAnchor(b),
              snapshotPushed: false,
            });
            return;
          }
        }
      }
    }

    // Close active path when clicking first anchor
    if (cur.activeAnchors.length >= 3 && distance(rawPt, cur.activeAnchors[0]!) <= closeRadius) {
      pushUndoSnapshot();
      const closedPath: VectorPath = {
        id: makeUid("vpath"),
        anchors: cur.activeAnchors.map(cloneAnchor),
        closed: true,
        style: makePathStyle(true),
      };
      setPaths((prev) => [...prev, closedPath]);
      setActiveAnchors([]);
      return;
    }

    // Click exact last anchor to retract its outgoing handleOut so the next segment starts straight
    if (cur.activeAnchors.length >= 1) {
      const last = cur.activeAnchors[cur.activeAnchors.length - 1]!;
      if (distance(rawPt, last) <= 8 * invZoom && hasHandle(last, "handleOut")) {
        pushUndoSnapshot();
        setActiveAnchors((prev) => {
          if (prev.length === 0) return prev;
          const tail = prev[prev.length - 1]!;
          const nextTail: PenAnchor = {
            x: tail.x,
            y: tail.y,
            ...(tail.handleIn ? { handleIn: tail.handleIn } : {}),
            mode: "corner",
          };
          return [...prev.slice(0, -1), nextTail];
        });
        return;
      }
    }

    // Place new anchor + begin handle drag
    const snapped = computeSnap(rawPt, e.shiftKey);
    setSnapResult(snapped);
    capturePointer(e);
    pushUndoSnapshot();
    const newIndex = cur.activeAnchors.length;
    setActiveAnchors((prev) => [
      ...prev,
      { x: snapped.point.x, y: snapped.point.y, mode: "corner" },
    ]);
    setActiveDrag({ kind: "pen-handle", anchorIndex: newIndex });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || (pointerSessionRef.current && pointerSessionRef.current.pointerId !== e.pointerId)) return;
    updateCursorScreen(e);
    const rawPt = screenToCanvas(e.clientX, e.clientY);
    setCursorPt(rawPt);
    setShiftHeld(e.shiftKey);
    setAltHeld(e.altKey);

    const cur = stateRef.current;
    const drag = dragRef.current;

    if (!drag) {
      if (cur.mode === "build") {
        setSnapResult(null);
        if (arrangement) {
          const hit = hitTestArrangementFace(arrangement, rawPt);
          setHoveredFaceId(hit?.id ?? null);
        }
        return;
      }

      if (cur.mode === "edit") {
        setSnapResult(null);
        return;
      }

      if (cur.mode === "construct") {
        setSnapResult(
          computeSnap(rawPt, e.shiftKey, {
            fromAnchor: null,
            prevAnchor: null,
            allowClose: false,
          }),
        );
        return;
      }

      if (cur.mode === "arc") {
        const startPt =
          cur.arcStart ??
          (cur.activeAnchors.length > 0
            ? cur.activeAnchors[cur.activeAnchors.length - 1]!
            : null);
        if (!startPt) {
          setSnapResult(
            computeSnap(rawPt, e.shiftKey, {
              fromAnchor: null,
              prevAnchor: null,
              allowClose: false,
            }),
          );
        } else if (!cur.arcEnd) {
          setSnapResult(
            computeSnap(rawPt, e.shiftKey, {
              fromAnchor: startPt,
              prevAnchor: null,
              allowClose: cur.activeAnchors.length >= 2,
            }),
          );
        } else {
          setSnapResult(
            computeSnap(rawPt, false, {
              fromAnchor: null,
              prevAnchor: null,
              allowClose: false,
            }),
          );
        }
        return;
      }

      setSnapResult(computeSnap(rawPt, e.shiftKey));
      return;
    }

    // ── Active drags ──
    switch (drag.kind) {
      case "pen-handle": {
        setSnapResult(null);
        setActiveAnchors((prev) => {
          const targetAnchor = prev[drag.anchorIndex];
          if (!targetAnchor) return prev;
          const handlePt = e.shiftKey
            ? snapAngleConstraint(targetAnchor, rawPt, 15).point
            : rawPt;
          if (distance(handlePt, targetAnchor) < 3 * invZoom) {
            return prev.map((a, idx) =>
              idx === drag.anchorIndex
                ? {
                    x: a.x,
                    y: a.y,
                    ...(e.altKey && a.handleIn ? { handleIn: a.handleIn } : {}),
                    mode: "corner",
                  }
                : a,
            );
          }
          const handleOut: PenPoint = { x: handlePt.x, y: handlePt.y };
          const handleIn: PenPoint | undefined = e.altKey
            ? targetAnchor.handleIn
            : {
                x: targetAnchor.x * 2 - handlePt.x,
                y: targetAnchor.y * 2 - handlePt.y,
              };
          return prev.map((a, idx) =>
            idx === drag.anchorIndex
              ? {
                  ...a,
                  handleOut,
                  ...(handleIn ? { handleIn } : {}),
                  mode: e.altKey ? "corner" : "symmetric",
                }
              : a,
          );
        });
        return;
      }

      case "curve-anchor": {
        if (!drag.snapshotPushed) {
          pushUndoSnapshot();
          drag.snapshotPushed = true;
        }
        const others = cur.activeAnchors.filter((_, idx) => idx !== drag.anchorIndex);
        const snapped = computeSnap(rawPt, e.shiftKey, {
          activeAnchorsOverride: others,
          fromAnchor: null,
          prevAnchor: null,
          allowClose: false,
        });
        setSnapResult(snapped);
        setActiveAnchors((prev) => {
          const moved = prev.map((a, idx) =>
            idx === drag.anchorIndex
              ? { ...a, x: snapped.point.x, y: snapped.point.y }
              : a,
          );
          return fitAutoCurveHandles(moved, false, 0.5);
        });
        return;
      }

      case "construct": {
        const snapped = computeSnap(rawPt, e.shiftKey, {
          fromAnchor: drag.start,
          prevAnchor: null,
          allowClose: false,
        });
        setSnapResult(snapped);
        setConstructDraft({
          kind: drag.primitive,
          start: drag.start,
          current: snapped.point,
          shift: e.shiftKey,
          alt: e.altKey,
        });
        return;
      }

      case "build-sweep": {
        if (!arrangement) return;
        const hit = hitTestArrangementFace(arrangement, rawPt);
        setHoveredFaceId(hit?.id ?? null);
        if (hit && !drag.faceIds.includes(hit.id)) {
          drag.faceIds.push(hit.id);
          setSweepFaceIds([...drag.faceIds]);
        }
        return;
      }

      case "edit-anchor": {
        if (!drag.snapshotPushed) {
          pushUndoSnapshot();
          drag.snapshotPushed = true;
        }
        const filteredPaths = cur.paths.map((p) =>
          p.id === drag.pathId
            ? { ...p, anchors: p.anchors.filter((_, idx) => idx !== drag.anchorIndex) }
            : p,
        );
        const snapped = computeSnap(rawPt, e.shiftKey, {
          pathsOverride: filteredPaths,
          activeAnchorsOverride: [],
          fromAnchor: e.shiftKey ? drag.origin : null,
          prevAnchor: null,
          allowClose: false,
        });
        setSnapResult(snapped);
        setPaths((prev) =>
          prev.map((p) => {
            if (p.id !== drag.pathId) return p;
            return {
              ...p,
              anchors: p.anchors.map((a, idx) => {
                if (idx !== drag.anchorIndex) return a;
                const dx = snapped.point.x - a.x;
                const dy = snapped.point.y - a.y;
                return {
                  ...a,
                  x: snapped.point.x,
                  y: snapped.point.y,
                  ...(a.handleIn
                    ? { handleIn: { x: a.handleIn.x + dx, y: a.handleIn.y + dy } }
                    : {}),
                  ...(a.handleOut
                    ? { handleOut: { x: a.handleOut.x + dx, y: a.handleOut.y + dy } }
                    : {}),
                };
              }),
            };
          }),
        );
        return;
      }

      case "edit-handle": {
        if (!drag.snapshotPushed) {
          pushUndoSnapshot();
          drag.snapshotPushed = true;
        }
        setSnapResult(null);
        setPaths((prev) =>
          prev.map((p) => {
            if (p.id !== drag.pathId) return p;
            return {
              ...p,
              anchors: p.anchors.map((a, idx) => {
                if (idx !== drag.anchorIndex) return a;
                const handlePt = e.shiftKey ? snapAngleConstraint(a, rawPt, 15).point : rawPt;
                const nextAnchor: PenAnchor = { ...a, [drag.which]: handlePt };
                if (e.altKey) {
                  nextAnchor.mode = "corner";
                  return nextAnchor;
                }
                const oppKey = drag.which === "handleOut" ? "handleIn" : "handleOut";
                const oppExisting = a[oppKey];
                const isLinked =
                  a.mode === "symmetric" || a.mode === "smooth" || a.mode === "auto";
                if (isLinked && oppExisting) {
                  const dx = handlePt.x - a.x;
                  const dy = handlePt.y - a.y;
                  const len = Math.hypot(dx, dy);
                  if (len > 1e-3) {
                    const existingOppLen = distance(a, oppExisting);
                    const oppLen =
                      a.mode === "symmetric"
                        ? len
                        : existingOppLen > 1e-3
                          ? existingOppLen
                          : len;
                    nextAnchor[oppKey] = {
                      x: a.x - (dx / len) * oppLen,
                      y: a.y - (dy / len) * oppLen,
                    };
                  }
                }
                return nextAnchor;
              }),
            };
          }),
        );
        return;
      }

      case "edit-fillet": {
        if (!drag.snapshotPushed) {
          pushUndoSnapshot();
          drag.snapshotPushed = true;
        }
        const vx = rawPt.x - drag.vertex.x;
        const vy = rawPt.y - drag.vertex.y;
        const proj = vx * drag.bisector.x + vy * drag.bisector.y;
        const rawR = proj <= drag.baseInset ? 0 : (proj - drag.baseInset) * drag.sinHalf;
        const clampedR = Math.max(0, Math.min(drag.maxR, Math.round(rawR)));
        setActiveFilletReadout(clampedR);
        setPaths((prev) =>
          prev.map((p) => {
            if (p.id !== drag.pathId) return p;
            return {
              ...p,
              anchors: p.anchors.map((a, idx) =>
                idx === drag.anchorIndex
                  ? { ...a, cornerRadius: clampedR > 0 ? clampedR : undefined }
                  : a,
              ),
            };
          }),
        );
        return;
      }

      case "bend-segment": {
        if (!drag.snapshotPushed) {
          pushUndoSnapshot();
          drag.snapshotPushed = true;
        }
        setSnapResult(null);
        const { nextA, nextB } = bendBezierSegment(drag.startA, drag.startB, drag.t, rawPt);
        setPaths((prev) =>
          prev.map((p) => {
            if (p.id !== drag.pathId) return p;
            const n = p.anchors.length;
            const nextIdx = (drag.segmentIndex + 1) % n;
            return {
              ...p,
              anchors: p.anchors.map((a, idx) => {
                if (idx === drag.segmentIndex) {
                  return { ...nextA, cornerRadius: undefined };
                }
                if (idx === nextIdx) {
                  return { ...nextB, cornerRadius: undefined };
                }
                return a;
              }),
            };
          }),
        );
        return;
      }

      case "move-guide": {
        setSnapResult(null);
        const dx = rawPt.x - drag.startPt.x;
        const dy = rawPt.y - drag.startPt.y;
        if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) return;
        if (!drag.snapshotPushed) {
          pushUndoSnapshot();
          drag.snapshotPushed = true;
        }
        const moved = translateGuideLocal(drag.initialGuide, dx, dy);
        setGuides((prev) => prev.map((g) => (g.id === drag.guideId ? moved : g)));
        if (moved.kind === "axis" && cur.symmetry) {
          setSymmetry((prev) =>
            prev
              ? { ...prev, origin: { x: moved.origin.x, y: moved.origin.y }, axisAngleDeg: moved.angleDeg }
              : prev,
          );
        }
        return;
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || pointerSessionRef.current?.pointerId !== e.pointerId) return;
    pointerSessionRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setActiveDrag(null);
    setActiveFilletReadout(null);

    const cur = stateRef.current;

    if (drag.kind === "construct") {
      const rawPt = screenToCanvas(e.clientX, e.clientY);
      const snapped = computeSnap(rawPt, e.shiftKey, {
        fromAnchor: drag.start,
        prevAnchor: null,
        allowClose: false,
      });
      const finalGuide = buildConstructGuide(
        {
          kind: drag.primitive,
          start: drag.start,
          current: snapped.point,
          shift: e.shiftKey,
          alt: e.altKey,
        },
        cur.polygonSides,
        invZoom,
        makeUid("guide"),
      );
      setConstructDraft(null);
      if (finalGuide) {
        pushUndoSnapshot();
        setGuides((prev) => [...prev, finalGuide]);
        if (finalGuide.kind === "axis") {
          setSymmetry((prev) => ({
            enabled: prev?.enabled ?? false,
            origin: { x: finalGuide.origin.x, y: finalGuide.origin.y },
            axisAngleDeg: finalGuide.angleDeg,
          }));
        }
      }
      return;
    }

    if (drag.kind === "build-sweep") {
      const sweptIds = drag.faceIds;
      setSweepFaceIds([]);
      setSweepSubtract(false);
      if (!arrangement || sweptIds.length === 0) return;

      const sweptSet = new Set(sweptIds);
      const selectedFaces = arrangement.faces.filter((f) => sweptSet.has(f.id));
      if (selectedFaces.length === 0) return;

      if (!drag.subtract) {
        // Unite swept regions into clean merged VectorPath(s), preserving guides
        const built = mergeShapeBuilderFaces(selectedFaces, makePathStyle(true));
        if (built.length > 0) {
          pushUndoSnapshot();
          setPaths((prev) => [...prev, ...built]);
        }
      } else {
        // Alt+click / Alt+drag subtract: carve swept faces out of existing closed paths
        let didChange = false;
        const nextPaths: VectorPath[] = [];
        for (const path of cur.paths) {
          if (!path.closed || path.anchors.length < 3) {
            nextPaths.push(path);
            continue;
          }
          const containsPoint = createShapeBuilderPathHitTest(path);
          const pathFaces = arrangement.faces.filter((face) => containsPoint(face.centroid));
          const touchesSubtracted = pathFaces.some((f) => sweptSet.has(f.id));
          if (!touchesSubtracted) {
            nextPaths.push(path);
            continue;
          }
          const remainingFaces = pathFaces.filter((f) => !sweptSet.has(f.id));
          if (remainingFaces.length > 0) {
            const carved = mergeShapeBuilderFaces(remainingFaces, path.style);
            if (carved.length === 0) {
              nextPaths.push(path);
              continue;
            }
            nextPaths.push(...carved);
          }
          didChange = true;
        }
        if (didChange) {
          pushUndoSnapshot();
          setPaths(nextPaths);
        }
      }
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerSessionRef.current?.pointerId === e.pointerId) cancelPointerDrag();
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressNextDblClickRef.current) {
      suppressNextDblClickRef.current = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const cur = stateRef.current;
    if (cur.mode !== "pen" && cur.mode !== "curve") return;
    if (cur.activeAnchors.length < 2) return;

    // Dedupe extra anchor dropped by the second click of double-click if nearly identical
    const current = cur.activeAnchors;
    const cleaned =
      current.length >= 2 &&
      distance(current[current.length - 1]!, current[current.length - 2]!) < 4 * invZoom
        ? current.slice(0, -1)
        : current;

    if (cleaned.length < 2) {
      setActiveAnchors([]);
      return;
    }

    pushUndoSnapshot();
    const finalized =
      cur.mode === "curve" ? fitAutoCurveHandles(cleaned, false, 0.5) : cleaned.map(cloneAnchor);
    const newPath: VectorPath = {
      id: makeUid("vpath"),
      anchors: finalized,
      closed: false,
      style: makePathStyle(false),
    };
    setPaths((prev) => [...prev, newPath]);
    setActiveAnchors([]);
  };

  // ─── Derived Render Geometry ─────────────────────────────────────────────────

  const hoveringFirstToClose =
    (mode === "pen" || mode === "curve") &&
    activeAnchors.length >= 3 &&
    cursorPt !== null &&
    distance(cursorPt, activeAnchors[0]!) <= closeRadius;

  const activeDraftPreviewD = React.useMemo(() => {
    if (activeAnchors.length === 0) return "";
    const targetPt = snapResult?.point ?? cursorPt;
    if (mode === "curve") {
      if (!targetPt || hoveringFirstToClose || activeDragKind === "curve-anchor") {
        const fitted = fitAutoCurveHandles(activeAnchors, hoveringFirstToClose, 0.5);
        return buildBezierPathD(fitted, hoveringFirstToClose);
      }
      const fittedWithCursor = fitAutoCurveHandles(
        [...activeAnchors, { x: targetPt.x, y: targetPt.y, mode: "auto" }],
        false,
        0.5,
      );
      return buildBezierPathD(fittedWithCursor, false);
    }
    if (mode === "pen") {
      if (!targetPt || hoveringFirstToClose || activeDragKind === "pen-handle") {
        return buildBezierPathD(activeAnchors, hoveringFirstToClose);
      }
      return buildBezierPathD([...activeAnchors, { x: targetPt.x, y: targetPt.y }], false);
    }
    return buildBezierPathD(activeAnchors, false);
  }, [activeAnchors, activeDragKind, cursorPt, hoveringFirstToClose, mode, snapResult]);

  // Mirrored preview of active draft when symmetry is enabled
  const mirroredActiveDraftD = React.useMemo(() => {
    if (!symmetry?.enabled || activeAnchors.length === 0) return "";
    const targetPt = snapResult?.point ?? cursorPt;
    let draftAnchors = activeAnchors;
    if ((mode === "pen" || mode === "curve") && targetPt && !hoveringFirstToClose) {
      draftAnchors = [...activeAnchors, { x: targetPt.x, y: targetPt.y, mode: mode === "curve" ? "auto" : "corner" }];
    }
    if (mode === "curve" && draftAnchors.length >= 2) {
      draftAnchors = fitAutoCurveHandles(draftAnchors, hoveringFirstToClose, 0.5);
    }
    const tempPath: VectorPath = {
      id: "draft-mirror",
      anchors: draftAnchors,
      closed: hoveringFirstToClose,
      style: makePathStyle(hoveringFirstToClose),
    };
    const mirrored = mirrorVectorPath(tempPath, symmetry);
    return buildVectorPathD(mirrored);
  }, [activeAnchors, cursorPt, hoveringFirstToClose, makePathStyle, mode, snapResult, symmetry]);

  // Live construction guide draft object
  const previewConstructGuide = React.useMemo<ConstructionGuide | null>(() => {
    if (!constructDraft) return null;
    return buildConstructGuide(constructDraft, polygonSides, invZoom, "draft-guide");
  }, [constructDraft, invZoom, polygonSides]);

  // Nearby guide intersections to display as crisp diamonds
  const visibleIntersections = React.useMemo<PenPoint[]>(() => {
    if (!cursorPt || guideIntersections.length === 0 || mode === "build") return [];
    const maxDist = 48 * invZoom;
    return guideIntersections.filter((pt) => distance(pt, cursorPt) <= maxDist);
  }, [cursorPt, guideIntersections, invZoom, mode]);

  // Active fillet widget for Edit mode
  const activeFilletWidget = React.useMemo<FilletWidgetGeom | null>(() => {
    if (mode !== "edit" || !selectedAnchor) return null;
    const path = paths.find((p) => p.id === selectedAnchor.pathId);
    if (!path) return null;
    return computeFilletWidget(path, selectedAnchor.anchorIndex, invZoom);
  }, [invZoom, mode, paths, selectedAnchor]);

  // Axis extension span scaled cleanly to current zoom
  const axisHalfSpan = 6000 * invZoom;

  // Build Technical Drafting HUD content
  const hudContent = React.useMemo<{ metric?: string; tag?: string } | null>(() => {
    if (!cursorScreen) return null;

    if (activeFilletReadout !== null) {
      return { metric: `R ${activeFilletReadout}px`, tag: "Fillet" };
    }

    if (mode === "arc" && arcPreview) {
      const shiftTag =
        shiftHeld && effectiveArcStart && arcEnd
          ? snapArcBulgeShift(effectiveArcStart, arcEnd, cursorPt ?? arcEnd).label
          : snapResult && snapResult.snapKind !== "none"
            ? snapResult.label
            : undefined;
      return {
        metric: `R ${Math.round(arcPreview.r)} · ${Math.round(Math.abs(arcPreview.sweepDeg))}°`,
        tag: shiftTag,
      };
    }

    if (constructDraft && previewConstructGuide) {
      if (previewConstructGuide.kind === "circle") {
        return {
          metric: `R ${Math.round(previewConstructGuide.r)}`,
          tag: constructDraft.shift ? "8px step" : snapResult?.label,
        };
      }
      if (previewConstructGuide.kind === "polygon") {
        return {
          metric: `R ${Math.round(previewConstructGuide.r)} · ${previewConstructGuide.sides} sides`,
          tag: constructDraft.shift ? "15°" : snapResult?.label,
        };
      }
      if (previewConstructGuide.kind === "rect") {
        return {
          metric: `${Math.round(previewConstructGuide.width)} × ${Math.round(previewConstructGuide.height)}`,
          tag: constructDraft.shift ? "Square" : constructDraft.alt ? "Center" : snapResult?.label,
        };
      }
      if (previewConstructGuide.kind === "line") {
        const len = distance(
          { x: previewConstructGuide.x1, y: previewConstructGuide.y1 },
          { x: previewConstructGuide.x2, y: previewConstructGuide.y2 },
        );
        const deg = angleDegBetween(
          { x: previewConstructGuide.x1, y: previewConstructGuide.y1 },
          { x: previewConstructGuide.x2, y: previewConstructGuide.y2 },
        );
        return {
          metric: `L ${Math.round(len)} · ${Math.round(deg)}°`,
          tag: snapResult && snapResult.snapKind !== "none" ? snapResult.label : undefined,
        };
      }
      if (previewConstructGuide.kind === "axis") {
        return {
          metric: `Axis ${Math.round(previewConstructGuide.angleDeg)}°`,
          tag: constructDraft.shift ? "15°" : undefined,
        };
      }
    }

    if (mode === "build") {
      if (sweepFaceIds.length > 0) {
        return {
          metric: `${sweepFaceIds.length} region${sweepFaceIds.length === 1 ? "" : "s"}`,
          tag: sweepSubtract ? "Subtract" : "Unite",
        };
      }
      if (hoveredFaceId) {
        return { tag: altHeld ? "Subtract" : "Unite" };
      }
      return null;
    }

    if (snapResult) {
      const hasMetrics =
        typeof snapResult.distance === "number" &&
        typeof snapResult.angleDeg === "number" &&
        snapResult.distance > 0.5;
      const hasTag = snapResult.snapKind !== "none" && Boolean(snapResult.label);
      if (hasMetrics || hasTag) {
        return {
          metric: hasMetrics
            ? `L ${Math.round(snapResult.distance!)} · ${Math.round(snapResult.angleDeg!)}°`
            : undefined,
          tag: hasTag ? snapResult.label : undefined,
        };
      }
    }

    return null;
  }, [
    activeFilletReadout,
    altHeld,
    arcEnd,
    arcPreview,
    constructDraft,
    cursorPt,
    cursorScreen,
    effectiveArcStart,
    hoveredFaceId,
    mode,
    previewConstructGuide,
    shiftHeld,
    snapResult,
    sweepFaceIds.length,
    sweepSubtract,
  ]);

  // Dynamic status hint override
  const dynamicHint = React.useMemo<string | undefined>(() => {
    if (mode === "arc") {
      if (!effectiveArcStart) return "Click arc start point";
      if (!arcEnd) return "Click arc end point · Shift locks 15°";
      return "Move to set bulge & click to commit · Shift snaps 90° / 180°";
    }
    if (mode === "build") {
      if (arrangement?.tooComplex) return "Too many intersecting shapes. Simplify the drawing to build regions.";
      if (!arrangement || arrangement.faces.length === 0) {
        return "Add overlapping construction guides (4) or paths first to build regions";
      }
      return altHeld
        ? "Alt+click or drag to cut regions out of built shapes"
        : `${arrangement.faces.length} region${arrangement.faces.length === 1 ? "" : "s"} ready · Click or drag across regions to unite · Alt to subtract`;
    }
    if (hoveringFirstToClose) {
      return "Click first anchor to close path";
    }
    return undefined;
  }, [altHeld, arcEnd, arrangement, effectiveArcStart, hoveringFirstToClose, mode]);

  const renderGuideSvg = (guide: ConstructionGuide, isDraft = false) => {
    const isSelected = !isDraft && selectedGuideId === guide.id;
    const stroke = isSelected ? ACCENT : isDraft ? ACCENT : GUIDE_STROKE;
    const opacity = isSelected ? 0.9 : isDraft ? 0.8 : 0.45;
    const dash =
      guide.kind === "axis"
        ? `${7 * invZoom} ${4 * invZoom} ${2 * invZoom} ${4 * invZoom}`
        : `${4 * invZoom} ${3 * invZoom}`;
    const sw = (isSelected ? 1.5 : 1) * invZoom;

    switch (guide.kind) {
      case "circle":
        return (
          <g key={guide.id}>
            <circle
              cx={guide.cx}
              cy={guide.cy}
              r={guide.r}
              fill="none"
              stroke={stroke}
              strokeOpacity={opacity}
              strokeWidth={sw}
              strokeDasharray={dash}
            />
            {/* Center crosshair */}
            <line
              x1={guide.cx - 4 * invZoom}
              y1={guide.cy}
              x2={guide.cx + 4 * invZoom}
              y2={guide.cy}
              stroke={stroke}
              strokeOpacity={opacity}
              strokeWidth={1 * invZoom}
            />
            <line
              x1={guide.cx}
              y1={guide.cy - 4 * invZoom}
              x2={guide.cx}
              y2={guide.cy + 4 * invZoom}
              stroke={stroke}
              strokeOpacity={opacity}
              strokeWidth={1 * invZoom}
            />
            {isDraft && constructDraft && (
              <line
                x1={guide.cx}
                y1={guide.cy}
                x2={constructDraft.current.x}
                y2={constructDraft.current.y}
                stroke={ACCENT}
                strokeOpacity={0.55}
                strokeWidth={1 * invZoom}
                strokeDasharray={`${3 * invZoom} ${3 * invZoom}`}
              />
            )}
          </g>
        );
      case "line":
        return (
          <g key={guide.id}>
            <line
              x1={guide.x1}
              y1={guide.y1}
              x2={guide.x2}
              y2={guide.y2}
              stroke={stroke}
              strokeOpacity={opacity}
              strokeWidth={sw}
              strokeDasharray={dash}
            />
            <circle cx={guide.x1} cy={guide.y1} r={2.2 * invZoom} fill={stroke} fillOpacity={opacity} />
            <circle cx={guide.x2} cy={guide.y2} r={2.2 * invZoom} fill={stroke} fillOpacity={opacity} />
          </g>
        );
      case "rect":
        return (
          <g key={guide.id}>
            <rect
              x={guide.x}
              y={guide.y}
              width={guide.width}
              height={guide.height}
              fill="none"
              stroke={stroke}
              strokeOpacity={opacity}
              strokeWidth={sw}
              strokeDasharray={dash}
            />
            <line
              x1={guide.x + guide.width * 0.5 - 3.5 * invZoom}
              y1={guide.y + guide.height * 0.5}
              x2={guide.x + guide.width * 0.5 + 3.5 * invZoom}
              y2={guide.y + guide.height * 0.5}
              stroke={stroke}
              strokeOpacity={opacity}
              strokeWidth={1 * invZoom}
            />
            <line
              x1={guide.x + guide.width * 0.5}
              y1={guide.y + guide.height * 0.5 - 3.5 * invZoom}
              x2={guide.x + guide.width * 0.5}
              y2={guide.y + guide.height * 0.5 + 3.5 * invZoom}
              stroke={stroke}
              strokeOpacity={opacity}
              strokeWidth={1 * invZoom}
            />
          </g>
        );
      case "polygon": {
        const verts = polygonVertices(
          guide.cx,
          guide.cy,
          guide.r,
          guide.sides,
          guide.rotationDeg ?? -90,
        );
        const ptsAttr = verts.map((v) => `${v.x},${v.y}`).join(" ");
        return (
          <g key={guide.id}>
            <polygon
              points={ptsAttr}
              fill="none"
              stroke={stroke}
              strokeOpacity={opacity}
              strokeWidth={sw}
              strokeDasharray={dash}
            />
            <circle cx={guide.cx} cy={guide.cy} r={2.2 * invZoom} fill={stroke} fillOpacity={opacity} />
          </g>
        );
      }
      case "axis": {
        const ext = getExtendedLineEndpoints(guide.origin, guide.angleDeg, axisHalfSpan);
        return (
          <g key={guide.id}>
            <line
              x1={ext.x1}
              y1={ext.y1}
              x2={ext.x2}
              y2={ext.y2}
              stroke={stroke}
              strokeOpacity={Math.min(0.85, opacity + 0.15)}
              strokeWidth={sw}
              strokeDasharray={dash}
            />
            <polygon
              points={renderDiamondPoints(guide.origin.x, guide.origin.y, 4 * invZoom)}
              fill="#FFFFFF"
              stroke={stroke}
              strokeWidth={1.2 * invZoom}
            />
          </g>
        );
      }
    }
  };

  const overlayCursorClass =
    mode === "edit" || mode === "build" ? "cursor-default" : "cursor-crosshair";

  const canDone = paths.length > 0 || activeAnchors.length >= 2 || Boolean(editingFrame);

  return (
    <>
      <div
        ref={overlayRef}
        data-pen-overlay="true"
        tabIndex={-1}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
        onDoubleClick={handleDoubleClick}
        className={`absolute inset-0 z-20 ${overlayCursorClass} select-none outline-none`}
      >
        <svg className="pointer-events-none h-full w-full overflow-visible">
          <g transform={`translate(${viewport.pan.x}, ${viewport.pan.y}) scale(${viewport.zoom})`}>
            {/* 1. Non-printing construction guides */}
            {guides.map((g) => renderGuideSvg(g, false))}
            {previewConstructGuide && renderGuideSvg(previewConstructGuide, true)}

            {/* 2. Live Mirror Symmetry axis line */}
            {symmetry?.enabled && (() => {
              const ext = getExtendedLineEndpoints(
                symmetry.origin,
                symmetry.axisAngleDeg,
                axisHalfSpan,
              );
              return (
                <g>
                  <line
                    x1={ext.x1}
                    y1={ext.y1}
                    x2={ext.x2}
                    y2={ext.y2}
                    stroke={ACCENT}
                    strokeOpacity={0.55}
                    strokeWidth={1.25 * invZoom}
                    strokeDasharray={`${8 * invZoom} ${4 * invZoom} ${2 * invZoom} ${4 * invZoom}`}
                  />
                  <polygon
                    points={renderDiamondPoints(symmetry.origin.x, symmetry.origin.y, 4.5 * invZoom)}
                    fill={ACCENT}
                    fillOpacity={0.85}
                  />
                </g>
              );
            })()}

            {/* 3. Shape Builder region faces */}
            {mode === "build" && arrangement && (
              <g>
                {arrangement.faces.map((face) => {
                  const isSwept = sweepFaceIds.includes(face.id);
                  const isHovered = hoveredFaceId === face.id;
                  const useSubtractTint = isSwept ? sweepSubtract : altHeld;
                  const fill = isSwept
                    ? useSubtractTint
                      ? "rgba(225, 29, 72, 0.34)"
                      : "rgba(75, 87, 219, 0.32)"
                    : isHovered
                      ? useSubtractTint
                        ? "rgba(225, 29, 72, 0.16)"
                        : "rgba(75, 87, 219, 0.16)"
                      : "transparent";
                  const stroke = isSwept
                    ? useSubtractTint
                      ? SUBTRACT_COLOR
                      : ACCENT
                    : isHovered
                      ? useSubtractTint
                        ? SUBTRACT_COLOR
                        : ACCENT
                      : ACCENT;
                  const strokeOpacity = isSwept ? 0.95 : isHovered ? 0.75 : 0.2;
                  const strokeWidth = (isSwept ? 1.75 : isHovered ? 1.25 : 1) * invZoom;
                  return (
                    <path
                      key={face.id}
                      d={face.pathD}
                      fill={fill}
                      fillRule="evenodd"
                      stroke={stroke}
                      strokeOpacity={strokeOpacity}
                      strokeWidth={strokeWidth}
                    />
                  );
                })}
              </g>
            )}

            {/* 4. Committed paths (and their mirrored ghosts when Mirror is ON) */}
            {paths.map((path) => {
              const d = buildVectorPathD(path);
              if (!d) return null;
              const mirrored = symmetry?.enabled ? mirrorVectorPath(path, symmetry) : null;
              const mirroredD = mirrored ? buildVectorPathD(mirrored) : "";
              return (
                <g key={path.id}>
                  <path
                    d={d}
                    fill={path.style.fill || "none"}
                    fillOpacity={path.style.fillOpacity ?? 1}
                    fillRule={path.style.fillRule ?? "evenodd"}
                    stroke={path.style.stroke || ACCENT}
                    strokeOpacity={path.style.strokeOpacity ?? 1}
                    strokeWidth={Math.max(1, path.style.strokeWidth)}
                    strokeLinecap={path.style.strokeLinecap}
                    strokeLinejoin={path.style.strokeLinejoin}
                    strokeDasharray={path.style.strokeDasharray}
                  />
                  {mirroredD && (
                    <path
                      d={mirroredD}
                      fill={path.style.fill || "none"}
                      fillOpacity={(path.style.fillOpacity ?? 1) * 0.55}
                      fillRule={path.style.fillRule ?? "evenodd"}
                      stroke={path.style.stroke || ACCENT}
                      strokeOpacity={(path.style.strokeOpacity ?? 1) * 0.55}
                      strokeWidth={Math.max(1, path.style.strokeWidth)}
                      strokeLinecap={path.style.strokeLinecap}
                      strokeLinejoin={path.style.strokeLinejoin}
                      strokeDasharray={`${4 * invZoom} ${3 * invZoom}`}
                    />
                  )}
                </g>
              );
            })}

            {/* 5. Active draft path (Pen / Curve / chained Arc) */}
            {activeDraftPreviewD && (
              <path
                d={activeDraftPreviewD}
                fill={hoveringFirstToClose ? DEFAULT_CLOSED_FILL : "none"}
                stroke={ACCENT}
                strokeWidth={2 * invZoom}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            {mirroredActiveDraftD && (
              <path
                d={mirroredActiveDraftD}
                fill={hoveringFirstToClose ? "rgba(75, 87, 219, 0.08)" : "none"}
                stroke={ACCENT}
                strokeOpacity={0.5}
                strokeWidth={1.75 * invZoom}
                strokeDasharray={`${4 * invZoom} ${3 * invZoom}`}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {/* 6. 3-Point Arc construction preview */}
            {mode === "arc" && effectiveArcStart && (
              <g>
                {/* Chord line between start and cursor/end */}
                {!arcEnd && cursorPt && (
                  <line
                    x1={effectiveArcStart.x}
                    y1={effectiveArcStart.y}
                    x2={(snapResult?.point ?? cursorPt).x}
                    y2={(snapResult?.point ?? cursorPt).y}
                    stroke={ACCENT}
                    strokeOpacity={0.65}
                    strokeWidth={1.25 * invZoom}
                    strokeDasharray={`${4 * invZoom} ${3 * invZoom}`}
                  />
                )}
                {arcEnd && arcPreview && (
                  <>
                    {/* Dotted construction circle */}
                    <circle
                      cx={arcPreview.cx}
                      cy={arcPreview.cy}
                      r={arcPreview.r}
                      fill="none"
                      stroke={GUIDE_STROKE}
                      strokeOpacity={0.4}
                      strokeWidth={1 * invZoom}
                      strokeDasharray={`${3 * invZoom} ${3 * invZoom}`}
                    />
                    {/* Radius line to cursor bulge */}
                    {cursorPt && (
                      <line
                        x1={arcPreview.cx}
                        y1={arcPreview.cy}
                        x2={
                          shiftHeld
                            ? snapArcBulgeShift(effectiveArcStart, arcEnd, cursorPt).point.x
                            : (snapResult?.point ?? cursorPt).x
                        }
                        y2={
                          shiftHeld
                            ? snapArcBulgeShift(effectiveArcStart, arcEnd, cursorPt).point.y
                            : (snapResult?.point ?? cursorPt).y
                        }
                        stroke={ACCENT}
                        strokeOpacity={0.5}
                        strokeWidth={1 * invZoom}
                        strokeDasharray={`${3 * invZoom} ${3 * invZoom}`}
                      />
                    )}
                    <circle
                      cx={arcPreview.cx}
                      cy={arcPreview.cy}
                      r={2.5 * invZoom}
                      fill={ACCENT}
                      fillOpacity={0.7}
                    />
                    <path
                      d={buildBezierPathD(arcPreview.anchors, false)}
                      fill="none"
                      stroke={ACCENT}
                      strokeWidth={2 * invZoom}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </>
                )}
                <rect
                  x={effectiveArcStart.x - 3.5 * invZoom}
                  y={effectiveArcStart.y - 3.5 * invZoom}
                  width={7 * invZoom}
                  height={7 * invZoom}
                  fill="#FFFFFF"
                  stroke={ACCENT}
                  strokeWidth={1.5 * invZoom}
                />
                {arcEnd && (
                  <rect
                    x={arcEnd.x - 3.5 * invZoom}
                    y={arcEnd.y - 3.5 * invZoom}
                    width={7 * invZoom}
                    height={7 * invZoom}
                    fill="#FFFFFF"
                    stroke={ACCENT}
                    strokeWidth={1.5 * invZoom}
                  />
                )}
              </g>
            )}

            {/* 7. Nearby guide intersection diamonds */}
            {visibleIntersections.map((pt, idx) => {
              const isSnappedHere =
                snapResult?.snapKind === "intersection" && samePoint(snapResult.point, pt, 0.5);
              return (
                <polygon
                  key={`int-${idx}`}
                  points={renderDiamondPoints(pt.x, pt.y, (isSnappedHere ? 5 : 3.2) * invZoom)}
                  fill={isSnappedHere ? ACCENT : "#FFFFFF"}
                  stroke={ACCENT}
                  strokeOpacity={isSnappedHere ? 1 : 0.7}
                  strokeWidth={(isSnappedHere ? 1.5 : 1) * invZoom}
                />
              );
            })}

            {/* 8. Smart Snap visual guides (alignment, tangent, right-angle, snap target) */}
            {snapResult &&
              snapResult.visualGuides.map((vg, idx) => {
                if (vg.kind === "line") {
                  return (
                    <line
                      key={`svg-snap-${idx}`}
                      x1={vg.x1}
                      y1={vg.y1}
                      x2={vg.x2}
                      y2={vg.y2}
                      stroke={ACCENT}
                      strokeOpacity={0.7}
                      strokeWidth={1 * invZoom}
                      strokeDasharray={
                        vg.dashed !== false ? `${4 * invZoom} ${3 * invZoom}` : undefined
                      }
                    />
                  );
                }
                if (vg.kind === "right-angle") {
                  const s = 8 * invZoom;
                  const p1 = {
                    x: vg.vertex.x + vg.dirA.x * s,
                    y: vg.vertex.y + vg.dirA.y * s,
                  };
                  const p2 = {
                    x: p1.x + vg.dirB.x * s,
                    y: p1.y + vg.dirB.y * s,
                  };
                  const p3 = {
                    x: vg.vertex.x + vg.dirB.x * s,
                    y: vg.vertex.y + vg.dirB.y * s,
                  };
                  return (
                    <polyline
                      key={`svg-ra-${idx}`}
                      points={`${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y}`}
                      fill="none"
                      stroke={ACCENT}
                      strokeWidth={1.2 * invZoom}
                    />
                  );
                }
                if (vg.style === "diamond") {
                  return (
                    <polygon
                      key={`svg-pt-${idx}`}
                      points={renderDiamondPoints(vg.point.x, vg.point.y, 4.5 * invZoom)}
                      fill="#FFFFFF"
                      stroke={ACCENT}
                      strokeWidth={1.5 * invZoom}
                    />
                  );
                }
                if (vg.style === "circle") {
                  return (
                    <circle
                      key={`svg-pt-${idx}`}
                      cx={vg.point.x}
                      cy={vg.point.y}
                      r={4.2 * invZoom}
                      fill="#FFFFFF"
                      stroke={ACCENT}
                      strokeWidth={1.5 * invZoom}
                    />
                  );
                }
                return (
                  <rect
                    key={`svg-pt-${idx}`}
                    x={vg.point.x - 3.5 * invZoom}
                    y={vg.point.y - 3.5 * invZoom}
                    width={7 * invZoom}
                    height={7 * invZoom}
                    fill="#FFFFFF"
                    stroke={ACCENT}
                    strokeWidth={1.5 * invZoom}
                  />
                );
              })}

            {/* 9. Active draft anchors & Bezier handles */}
            {activeAnchors.map((a, idx) => {
              const isFirst = idx === 0;
              const isSmooth = a.mode === "auto" || a.mode === "smooth" || a.mode === "symmetric";
              return (
                <g key={`draft-a-${idx}`}>
                  {a.handleIn && (
                    <>
                      <line
                        x1={a.x}
                        y1={a.y}
                        x2={a.handleIn.x}
                        y2={a.handleIn.y}
                        stroke={ACCENT}
                        strokeOpacity={0.75}
                        strokeWidth={1 * invZoom}
                      />
                      <circle
                        cx={a.handleIn.x}
                        cy={a.handleIn.y}
                        r={3 * invZoom}
                        fill="#FFFFFF"
                        stroke={ACCENT}
                        strokeWidth={1.25 * invZoom}
                      />
                    </>
                  )}
                  {a.handleOut && (
                    <>
                      <line
                        x1={a.x}
                        y1={a.y}
                        x2={a.handleOut.x}
                        y2={a.handleOut.y}
                        stroke={ACCENT}
                        strokeOpacity={0.75}
                        strokeWidth={1 * invZoom}
                      />
                      <circle
                        cx={a.handleOut.x}
                        cy={a.handleOut.y}
                        r={3 * invZoom}
                        fill="#FFFFFF"
                        stroke={ACCENT}
                        strokeWidth={1.25 * invZoom}
                      />
                    </>
                  )}
                  {isFirst && hoveringFirstToClose && (
                    <circle
                      cx={a.x}
                      cy={a.y}
                      r={7 * invZoom}
                      fill="rgba(75, 87, 219, 0.18)"
                      stroke={ACCENT}
                      strokeWidth={1.25 * invZoom}
                    />
                  )}
                  {isSmooth ? (
                    <circle
                      cx={a.x}
                      cy={a.y}
                      r={3.5 * invZoom}
                      fill={isFirst && hoveringFirstToClose ? ACCENT : "#FFFFFF"}
                      stroke={ACCENT}
                      strokeWidth={1.5 * invZoom}
                    />
                  ) : (
                    <rect
                      x={a.x - 3.5 * invZoom}
                      y={a.y - 3.5 * invZoom}
                      width={7 * invZoom}
                      height={7 * invZoom}
                      fill={isFirst && hoveringFirstToClose ? ACCENT : "#FFFFFF"}
                      stroke={ACCENT}
                      strokeWidth={1.5 * invZoom}
                    />
                  )}
                </g>
              );
            })}

            {/* 10. Committed path anchors, handles & live corner fillet widget in Edit mode */}
            {mode === "edit" &&
              paths.map((path) => (
                <g key={`edit-${path.id}`}>
                  {path.anchors.map((a, idx) => {
                    const isSelected =
                      selectedAnchor?.pathId === path.id && selectedAnchor.anchorIndex === idx;
                    const isAdjacentSelected =
                      selectedAnchor?.pathId === path.id &&
                      (Math.abs(selectedAnchor.anchorIndex - idx) === 1 ||
                        (path.closed &&
                          ((selectedAnchor.anchorIndex === 0 && idx === path.anchors.length - 1) ||
                            (selectedAnchor.anchorIndex === path.anchors.length - 1 && idx === 0))));
                    const showHandles = isSelected || isAdjacentSelected;
                    const isSmooth = hasHandle(a, "handleIn") || hasHandle(a, "handleOut");

                    return (
                      <g key={`ea-${path.id}-${idx}`}>
                        {showHandles && a.handleIn && (
                          <>
                            <line
                              x1={a.x}
                              y1={a.y}
                              x2={a.handleIn.x}
                              y2={a.handleIn.y}
                              stroke={ACCENT}
                              strokeOpacity={0.75}
                              strokeWidth={1 * invZoom}
                            />
                            <circle
                              cx={a.handleIn.x}
                              cy={a.handleIn.y}
                              r={3.2 * invZoom}
                              fill="#FFFFFF"
                              stroke={ACCENT}
                              strokeWidth={1.3 * invZoom}
                            />
                          </>
                        )}
                        {showHandles && a.handleOut && (
                          <>
                            <line
                              x1={a.x}
                              y1={a.y}
                              x2={a.handleOut.x}
                              y2={a.handleOut.y}
                              stroke={ACCENT}
                              strokeOpacity={0.75}
                              strokeWidth={1 * invZoom}
                            />
                            <circle
                              cx={a.handleOut.x}
                              cy={a.handleOut.y}
                              r={3.2 * invZoom}
                              fill="#FFFFFF"
                              stroke={ACCENT}
                              strokeWidth={1.3 * invZoom}
                            />
                          </>
                        )}
                        {isSmooth ? (
                          <circle
                            cx={a.x}
                            cy={a.y}
                            r={(isSelected ? 4.2 : 3.4) * invZoom}
                            fill={isSelected ? ACCENT : "#FFFFFF"}
                            stroke={ACCENT}
                            strokeWidth={1.5 * invZoom}
                          />
                        ) : (
                          <rect
                            x={a.x - (isSelected ? 4 : 3.2) * invZoom}
                            y={a.y - (isSelected ? 4 : 3.2) * invZoom}
                            width={(isSelected ? 8 : 6.4) * invZoom}
                            height={(isSelected ? 8 : 6.4) * invZoom}
                            fill={isSelected ? ACCENT : "#FFFFFF"}
                            stroke={ACCENT}
                            strokeWidth={1.5 * invZoom}
                          />
                        )}
                      </g>
                    );
                  })}
                </g>
              ))}

            {/* 11. Live Corner Fillet Handle (Edit mode, selected sharp corner) */}
            {mode === "edit" && activeFilletWidget && (
              <g>
                <line
                  x1={activeFilletWidget.vertex.x}
                  y1={activeFilletWidget.vertex.y}
                  x2={activeFilletWidget.handlePos.x}
                  y2={activeFilletWidget.handlePos.y}
                  stroke={ACCENT}
                  strokeOpacity={0.45}
                  strokeWidth={1 * invZoom}
                  strokeDasharray={`${2.5 * invZoom} ${2.5 * invZoom}`}
                />
                <circle
                  cx={activeFilletWidget.handlePos.x}
                  cy={activeFilletWidget.handlePos.y}
                  r={4.2 * invZoom}
                  fill="#FFFFFF"
                  stroke={ACCENT}
                  strokeWidth={1.5 * invZoom}
                />
                <circle
                  cx={activeFilletWidget.handlePos.x}
                  cy={activeFilletWidget.handlePos.y}
                  r={1.5 * invZoom}
                  fill={ACCENT}
                />
              </g>
            )}
          </g>
        </svg>

        {/* Technical Drafting HUD pill offset from cursor */}
        {cursorScreen && hudContent && (
          <div
            className="pointer-events-none absolute z-30 flex items-center gap-1.5 rounded-[4px] border border-[var(--dock-border)] bg-[var(--dock-bg)] px-1.5 py-0.5 font-mono text-[10px] leading-tight tabular-nums text-[var(--text-primary)]"
            style={{
              left: cursorScreen.x + 14,
              top: cursorScreen.y + 14,
              boxShadow: "var(--pill-shadow)",
            }}
          >
            {hudContent.metric && <span>{hudContent.metric}</span>}
            {hudContent.tag && (
              <span className="font-medium text-[var(--accent-text)]">{hudContent.tag}</span>
            )}
          </div>
        )}
      </div>

      {/* Floating contextual mode bar above bottom dock */}
      <PenModeBar
        mode={mode}
        onModeChange={handleModeChange}
        constructKind={constructKind}
        onConstructKindChange={setConstructKind}
        polygonSides={polygonSides}
        onPolygonSidesChange={setPolygonSides}
        guideCount={guides.length}
        onClearGuides={handleClearGuides}
        snapEnabled={snapEnabled}
        onToggleSnap={() => setSnapEnabled((v) => !v)}
        gridSnap={gridSnap}
        onToggleGridSnap={() => setGridSnap((v) => !v)}
        mirrorEnabled={Boolean(symmetry?.enabled)}
        onToggleMirror={handleToggleMirror}
        selectedAnchorInfo={selectedAnchorInfo}
        onCornerRadiusChange={handleCornerRadiusChange}
        onToggleAnchorSmooth={handleToggleSelectedAnchorSmooth}
        onDeleteSelection={handleDeleteSelection}
        hasSelectedGuide={selectedGuideId !== null}
        canDone={canDone}
        onDone={() => commitDocument()}
        statusHint={dynamicHint}
        error={commitError}
      />
    </>
  );
}
