export type RenderInput = {
  files: Record<string, Uint8Array>;
  rootPath: string;
  route: string;
  scrollY?: number;
  theme: "light" | "dark";
  reducedMotion: boolean;
  pressSelector?: string;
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
export type CloudRunner = { render(input: RenderInput): Promise<CloudFrame> };
export type CloudControl = {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  unit: "scale" | "px" | "ms" | "%" | "deg" | "number";
};
export type CloudEdit = { section?: string; path: string; find: string; replace: string };
/** Unique immutable option id. In replace, {{controlId}} binds a numeric value. */
export type CloudOption = {
  id: string;
  title: string;
  summary: string;
  edits: CloudEdit[];
  controls: CloudControl[];
};
export type CloudPreference = "visual" | "always" | "manual";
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
  selection?: CloudTarget;
  scope: "instance" | "component" | "screen";
  paths: string[];
  options: CloudOption[];
  activeId: string | null;
  plan?: { command: string; install: string; digest: string };
  consented: boolean;
  canUndo: boolean;
  canRedo: boolean;
  notes: string[];
  availablePaths: string[];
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
  previews?: { optionId: string | null; image: string }[];
  pastChoices?: import("../verify/choice").PastChoices;
  session: CloudSession;
  frame?: CloudFrame;
  sessionUrl: string;
};
export type CloudAction =
  | { action: "open"; taskId: string; intent: string; route?: string; visual?: boolean; explicit?: boolean }
  | { action: "discover"; taskId: string; resume?: boolean }
  | { action: "note"; text: string }
  | { action: "status" | "resume" | "plan" | "render" | "cancel" | "keep" | "undo" | "redo" | "dismiss" }
  | { action: "consent"; digest: string }
  | {
      action: "select";
      intent?: string;
      selector: string;
      paths: string[];
      scope: "instance" | "component" | "screen";
    }
  | { action: "preference"; preference: CloudPreference }
  | { action: "view"; route?: string; scrollY?: number; theme?: "light" | "dark"; reducedMotion?: boolean }
  | { action: "submit"; options: CloudOption[] }
  | { action: "mix"; optionId: string; section: string }
  | { action: "screen" }
  | { action: "source"; path: string; offset?: number }
  | { action: "switch"; optionId: string | null }
  | { action: "tune"; controlId: string; value: number }
  | { action: "approve"; digest: string; reason?: string };
export type CloudRequest = CloudAction & { projectId: string; sessionId?: string; revision?: number };
