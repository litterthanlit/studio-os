export type CloudValue = { id: string; value: number };
// Deterministic playhead and optional uint32 seed for supporting renderers.
export type CloudRuntime = { timeMs: number; seed?: number };
export type RenderInput = {
  files: Record<string, Uint8Array>;
  /** Transient pinned source for an explicit owner Play request only. */
  before?: RenderInput["files"];
  rootPath: string;
  route: string;
  scrollY?: number;
  theme: "light" | "dark";
  reducedMotion: boolean;
  pressSelector?: string;
  option?: CloudOption;
  runtime?: CloudRuntime;
  signal?: AbortSignal;
};
export type CloudTarget = {
  selector: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  path?: string;
};
export type CloudFrame = {
  motion?: { ms: number; image: string }[];
  scrollY?: number;
  scrollHeight?: number;
  image: string;
  pressImage?: string;
  width: number;
  height: number;
  targets: CloudTarget[];
  pressedScale?: number;
};
// Private server-side context. Never serialized as part of a CloudSession.
export type EditRun = {
  scope: string;
  ticket?: string;
  paths: string[];
  retain(ticket: string): void;
};
export type CloudRunner = {
  render(input: RenderInput, edit?: EditRun): Promise<CloudFrame>;
  /** One isolated build of the pinned, unmodified Vite app, never a generic render. */
  adaptive?(input: RenderInput, paths: string[], recipe?: CloudOption["adaptive"]): Promise<import("./adaptive/types").AdaptiveBuild>;
  attachArtwork?(input: RenderInput, frame: CloudFrame): boolean;
  supportsRuntime?(input: RenderInput, option: CloudOption): boolean;
  canReuse?(ticket: string, scope: string): boolean;
  release?(ticket: string): Promise<void>;
};
export type CloudControl = {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  unit: "scale" | "px" | "ms" | "%" | "deg" | "number";
};
export type CloudEdit = { section?: string; path: string; find: string; replace: string; baseDigest?: string };
/** Unique immutable option id. In replace, {{controlId}} binds a numeric value. */
export type CloudOption = {
  /** Private, server-derived. Never accepted on a submitted option. */
  adaptive?: import("./adaptive/types").AdaptiveRecipe;
  id: string;
  title: string;
  summary: string;
  edits: CloudEdit[];
  controls: CloudControl[];
};
export type CloudComposition = Pick<CloudOption, "id" | "title" | "summary"> & {
  baseId: string;
  variation?: {
    captureId?: string;
    values: CloudValue[];
    guides?: { id: string; label: string; min?: number; max?: number }[];
  };
  edits?: CloudEdit[];
  controls?: CloudControl[];
  take?: { optionId: string; section: string }[];
};
export type CloudCardPosition = { optionId: string | null; x: number; y: number };
export type CloudLayout = { order?: string[]; positions?: CloudCardPosition[] };
export type LayoutChange =
  | { order: string[] }
  | { position: CloudCardPosition }
  | { reset: true };
export type CloudPreference = "visual" | "always" | "manual";
/** Coordinates are in the original PNG, with (0,0) at its top left. */
export type MarkPoint = [number, number];
export type CloudMark = { kind: "pin" | "box" | "lasso"; points: MarkPoint[] };
/** Private to the owner. Axes are control IDs in horizontal, vertical order. */
export type PlayFocus = { point?: MarkPoint; axes: string[] };
export type PlayAnnotation = { mark: CloudMark; text: string; controlIds?: string[] };
export type CloudAnnotation = CloudMark & {
  id: string;
  number: number;
  text: string;
  section?: string;
  /** Shared only by an explicit pin. Values identify the exact saved idea. */
  controlIds?: string[];
  values?: CloudValue[];
  runtime?: CloudRuntime;
  target?: CloudTarget;
  bounds: Pick<CloudTarget, "x" | "y" | "width" | "height">;
  revision: number;
  route: string;
  theme: "light" | "dark";
  reducedMotion: boolean;
  optionId: string | null;
  viewport: { width: number; height: number; scrollY: number };
  capture: string;
  context: string;
  resolved?: { by: "owner" | "agent"; optionId: string | null };
};
export type ResolvePin = { id: string; optionId: string };
/** A reversible experiment. Preview and original pixels are private to the owner. */
export type CloudCapture = {
  id: string;
  name: string;
  createdAt: number;
  revision: number;
  optionId: string;
  values: CloudValue[];
  baseSha: string;
  route: string;
  theme: "light" | "dark";
  reducedMotion: boolean;
  scrollY: number;
  runtime?: CloudRuntime;
  /** Framing in Play only. The runner always captures the full viewport. */
  view?: import("./preview-view").PreviewView;
  focus?: PlayFocus;
  sourceDigest: string;
  capture: string;
  image?: string;
  fullSize?: true;
};
export type CloudSession = {
  projectId: string;
  sessionId: string;
  taskId: string;
  revision: number;
  repoKey: string;
  baseSha: string;
  rootPath: string;
  installationId: number;
  intent: string;
  preference: CloudPreference;
  dismissed: boolean;
  route: string;
  scrollY?: number;
  theme: "light" | "dark";
  reducedMotion: boolean;
  runtime?: CloudRuntime;
  /** Pan and zoom of the active adaptive idea. Never a render input. */
  playView?: import("./preview-view").PreviewView;
  playFocus?: PlayFocus;
  selection?: CloudTarget;
  scope: "instance" | "component" | "screen";
  paths: string[];
  options: CloudOption[];
  layout?: CloudLayout;
  activeId: string | null;
  plan?: { command: string; install: string; digest: string; fixedFrame?: true };
  consented: boolean;
  canUndo: boolean;
  canRedo: boolean;
  notes: string[];
  annotations?: CloudAnnotation[];
  availablePaths: string[];
  /** Source suggestion only. The owner must confirm this path before Play. */
  playPath?: string;
  /** Owner-only suggestion for discovery. Does not select or share a file. */
  suggestedDrawing?: string;
  publicationEnabled: boolean;
  status:
    | "new"
    | "consent"
    | "rendering"
    | "waiting_for_agent"
    | "ready"
    | "kept"
    | "verified"
    | "published"
    | "cancelled";
  draft?: { optionId: string; edits: CloudEdit[]; digest: string; capture?: string };
  approval?: { digest: string; reason?: string; verified: boolean; prUrl?: string; dryRun: boolean };
  error?: string;
};
export type CloudResponse = {
  reviewContext?: { line: number; left: string; right: string; ids: string[] }[];
  lastPlaySaveId?: string;
  publishing?: boolean;
  adaptiveOptions?: string[];
  /** Only on a separate owner read. Never replaces the current frame. */
  savedImage?: { id: string; capture: string; image: string; pressImage?: string };
  layoutUndo?: boolean;
  layoutRedo?: boolean;
  untouchedInstrument?: boolean;
  capture?: string;
  captures?: CloudCapture[];
  previews?: { optionId: string | null; image: string }[];
  pastChoices?: import("../verify/choice").PastChoices;
  session: CloudSession;
  frame?: CloudFrame;
  sessionUrl: string;
};
export type SessionFilters = { route?: string; captureName?: string };
export type CloudAction =
  | { action: "open"; taskId: string; intent: string; route?: string; legacyCapture?: true; visual?: boolean; explicit?: boolean }
  /** Can Play start this version of the app? Reads the pinned source and runs nothing. */
  | { action: "check"; taskId: string }
  | { action: "discover"; taskId: string; resume?: boolean; pointed?: { route?: string; pinNumber?: number } }
    & SessionFilters
  | { action: "note"; text: string }
  | ({ action: "annotate"; section?: string } & PlayAnnotation)
  | { action: "pin_status"; id: string; state: "open" | "resolved" | "remove" }
  | { action: "status"; observedError?: boolean }
  | { action: "resume"; pinId?: string }
  | { action: "plan" | "render" | "cancel" | "review_context" | "keep" | "undo" | "redo" | "dismiss" }
  | { action: "play"; confirmPath?: string }
  | { action: "discover_controls" }
  | { action: "consent"; digest: string }
  | {
      action: "select";
      mark?: CloudMark;
      intent?: string;
      selector: string;
      paths: string[];
      scope: "instance" | "component" | "screen";
    }
  | { action: "preference"; preference: CloudPreference }
  | { action: "view"; route?: string; scrollY?: number; theme?: "light" | "dark"; reducedMotion?: boolean }
  | { action: "submit"; options: CloudOption[]; resolvePins?: ResolvePin[] }
  | { action: "compose"; composition: CloudComposition; resolvePins?: ResolvePin[] }
  | { action: "arrange"; change: LayoutChange }
  | { action: "mix"; optionId: string; section: string }
  | { action: "screen"; markup?: boolean }
  | { action: "source"; path: string; offset?: number }
  | { action: "switch"; optionId: string | null }
  | { action: "tune"; controlId: string; value: number }
  | { action: "tune_many"; values: CloudValue[]; runtime?: CloudRuntime | null; view?: CloudCapture["view"];
      focus?: PlayFocus | null; annotation?: PlayAnnotation; saveId?: string }
  | { action: "capture"; name?: string; values?: CloudValue[]; runtime?: CloudRuntime | null; view?: CloudCapture["view"];
      focus?: PlayFocus | null; saveId?: string }
  | { action: "restore_capture"; id: string; fork?: boolean }
  | { action: "capture_image"; id: string }
  | { action: "remove_capture"; id: string }
  | { action: "approve"; digest: string; reason?: string };
export type CloudRequest = CloudAction & { projectId: string; sessionId?: string; revision?: number };
