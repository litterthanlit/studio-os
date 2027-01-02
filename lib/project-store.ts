"use client";

import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import type { ImageAnalysis } from "@/lib/canvas/analyze-images";
import type { TasteProfile } from "@/types/taste-profile";
import type { AgentDesignHarnessState } from "@/types/agent-design-harness";
import type {
  CanvasStage,
  ComposeDocument,
  GeneratedVariant,
} from "@/lib/canvas/compose";
import type { SiteType } from "@/lib/canvas/templates";
import {
  clearCanvasSyncMetadata,
  loadCanvasSyncMetadata,
} from "@/lib/canvas/canvas-persistence";
import { hashStoredCanvasState } from "@/lib/canvas/canvas-content-hash";
import type { UnifiedCanvasState } from "@/lib/canvas/unified-canvas-state";
import type { LinkedRepoInfo, RepoAnalysisResult } from "@/lib/repo/repo-types";

export type StoredProject = {
  id: string;
  name: string;
  brief: string;
  color: string;
  createdAt: string;
  /** A slug can be reused, even in the same millisecond. Absent on legacy cards. */
  localId?: string;
  convexProjectId?: string;
  linkedRepo?: LinkedRepoInfo;
  linkedRepoKey?: string;
};

export type StoredProjectFont = {
  family: string;
  source: "google" | "fontshare";
  category:
    | "sans-serif"
    | "serif"
    | "display"
    | "handwriting"
    | "monospace";
};

export type StoredReference = {
  id: string;
  imageUrl: string;
  source: "upload" | "arena" | "pinterest" | "url" | "generated";
  sourceUrl?: string;
  title?: string;
  addedAt: string;
  projectId: string;
};

export type StoredTask = {
  id: string;
  text: string;
  projectId: string;
  createdAt: string;
  completed: boolean;
};

export type StoredGeneratedSite = {
  code: string;
  name: string;
  prompt: string;
  siteType?: string;
  updatedAt: string;
};

export type ProjectCanvasState = {
  stage?: CanvasStage;
  referenceSetName?: string;
  analysis?: ImageAnalysis | null;
  tasteProfile?: TasteProfile | null;
  designTokens?: DesignSystemTokens | null;
  designSystemMarkdown?: string;
  componentPrompt?: string;
  siteType?: SiteType;
  generatedVariants?: GeneratedVariant[];
  fidelityMode?: "close" | "balanced" | "push";
  selectedVariantId?: string | null;
  composeDocument?: ComposeDocument | null;
  generatedSite?: StoredGeneratedSite | null;
  agentHarness?: AgentDesignHarnessState;
};

export type ProjectState = {
  /** Local-only projects have no Convex repo snapshot. Keep the index outside the canvas. */
  repoIndex?: Pick<RepoAnalysisResult, "routes" | "components">;
  coverImage?: string | null;
  notes?: string;
  palette?: string[];
  typography?: {
    headingFont?: StoredProjectFont;
    bodyFont?: StoredProjectFont;
  };
  taskPanelExpanded?: boolean;
  canvas?: ProjectCanvasState;
  updatedAt?: string;
};

export const PROJECTS_UPDATED_EVENT = "projects-updated";
export const PROJECT_REFERENCES_UPDATED_EVENT = "project-references-updated";
export const PROJECT_STATE_UPDATED_EVENT = "project-state-updated";
export const PROJECT_TASKS_UPDATED_EVENT = "project-tasks-updated";

const PROJECTS_KEY = "studio-os:projects";
export const SESSION_CLEARED_KEY = "studio:session-cleared";
const PENDING_SIGN_OUT = "studio-os:pending-sign-out";
const TASKS_KEY = "studio-os-tasks";
const EDITOR_THEME_PREFERENCE_KEY = "studio-os:editor-theme-preference";
const PROFILE_UPDATED_EVENT_NAME = "studio-os:profile-updated";
const REFERENCES_PREFIX = "studio-os:references:";
const PROJECT_STATE_PREFIX = "studio-os:project-state:";
const LEGACY_COVER_PREFIX = "studio-os:cover:";
const LEGACY_CANVAS_SYSTEM_PREFIX = "studio-os:canvas-system:";
const COMPOSE_WORKSPACE_PREFIX = "studio-os:compose-workspace:";
const CANVAS_SESSION_PREFIX = "studio-os:canvas-session:";
const CANVAS_V3_PREFIX = "studio-os:canvas-v3:";
const RESPONSIVE_BACKUP_PREFIX = "studio-os:canvas-before-responsive:";
const CANVAS_CONFLICT_BACKUP_PREFIX = "studio-os:canvas-conflict-backup:";
const COMFORT_ZOOM_PREFIX = "studio-os:comfort-zoom-v2:";
const FIT_ON_OPEN_PREFIX = "studio-os:fit-on-open:";
/** With the project's id behind it, the pages of its app that Studio has pictured. Signing out clears it like everything here. */
export const PICTURED_PREFIX = "studio-os:pictured:";
const OPENED_PREFIX = "studio-os:opened:";

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Older input to migrateToV3 has a local project name but no account or project ID. */
export function hasLegacyCanvasInput(projectId: string): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    return [REFERENCES_PREFIX, CANVAS_SESSION_PREFIX, COMPOSE_WORKSPACE_PREFIX, PROJECT_STATE_PREFIX]
      .some(prefix => storage.getItem(prefix + projectId) !== null);
  } catch {
    // A failed read cannot establish that these inputs are safe to migrate online.
    return true;
  }
}

/** A cached card can outlive its canvas. An unreadable body is not an empty one. */
export function hasNoCanvasData(projectId: string): boolean {
  try {
    return getStorage()?.getItem(CANVAS_V3_PREFIX + projectId) === null && !hasLegacyCanvasInput(projectId);
  } catch {
    return false;
  }
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String((err as { name?: unknown }).name ?? "") : "";
  const message = "message" in err ? String((err as { message?: unknown }).message ?? "") : "";
  const code = "code" in err ? (err as { code?: unknown }).code : undefined;
  return (
    name === "QuotaExceededError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    code === 22 ||
    code === 1014 ||
    /quota/i.test(`${name} ${message}`)
  );
}

/** True when the stored canvas is still the one last confirmed in the cloud. Edits made while
 * signed out change the canvas but not its metadata, so `source: "remote"` alone is not proof. */
function isCloudCopy(storage: Storage, projectId: string): boolean {
  const meta = loadCanvasSyncMetadata(projectId);
  if (meta?.source !== "remote" || !meta.contentHash) return false;
  const body = storage.getItem(`${CANVAS_V3_PREFIX}${projectId}`);
  return body !== null && hashStoredCanvasState(body) === meta.contentHash;
}

function hasReadableCanvas(storage: Storage, projectId: string): boolean {
  const canvas = safeParse<{ schemaVersion?: number; items?: unknown } | null>(
    storage.getItem(`${CANVAS_V3_PREFIX}${projectId}`),
    null,
  );
  return (canvas?.schemaVersion === 3 || canvas?.schemaVersion === 4) && Array.isArray(canvas.items);
}

/**
 * What can go without losing work: exact duplicates, inputs a saved canvas has replaced, and
 * canvases that match their last cloud save. Quota recovery and Settings cleanup share this list.
 * Everything else stays, because a project missing from the list can still be someone's draft.
 * Canvases come last, so quota recovery can stop before hashing them.
 */
function* findRemovableCopies(
  storage: Storage,
  protectProjectId?: string,
): Generator<{ key: string; cloudCanvasId?: string }> {
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? "");
  const idsWith = (prefix: string) =>
    keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
  const savedState = (id: string) =>
    safeParse<ProjectState | null>(storage.getItem(projectStateKey(id)), null);

  for (const id of idsWith(LEGACY_COVER_PREFIX)) {
    const key = legacyCoverKey(id);
    if (savedState(id)?.coverImage === storage.getItem(key)) yield { key };
  }
  for (const id of idsWith(LEGACY_CANVAS_SYSTEM_PREFIX)) {
    const key = `${LEGACY_CANVAS_SYSTEM_PREFIX}${id}`;
    const tokens = savedState(id)?.canvas?.designTokens;
    if (tokens && JSON.stringify(tokens) === storage.getItem(key)) yield { key };
  }

  // `migrateToV3` reads these only while the project has no saved canvas.
  for (const prefix of [COMPOSE_WORKSPACE_PREFIX, CANVAS_SESSION_PREFIX, REFERENCES_PREFIX]) {
    for (const id of idsWith(prefix)) {
      if (hasReadableCanvas(storage, id)) yield { key: `${prefix}${id}` };
    }
  }

  // Projects opened from another device never enter the local list, so only a listed project
  // without a cloud id is known to be local.
  const localOnly = new Set(getProjects().filter((p) => !p.convexProjectId).map((p) => p.id));
  for (const id of idsWith(CANVAS_V3_PREFIX)) {
    if (id === protectProjectId || localOnly.has(id)) continue;
    if (isCloudCopy(storage, id)) yield { key: `${CANVAS_V3_PREFIX}${id}`, cloudCanvasId: id };
  }
}

/** Write, removing one proven copy at a time when localStorage is full until the value fits. */
function writeStorageWithEviction(
  storage: Storage,
  key: string,
  value: string,
  protectProjectId?: string,
): { ok: true } | { ok: false; error: unknown; quota: boolean } {
  try {
    storage.setItem(key, value);
    return { ok: true };
  } catch (initialError) {
    if (!isQuotaExceededError(initialError)) {
      return { ok: false, error: initialError, quota: false };
    }

    let lastError: unknown = initialError;
    for (const candidate of findRemovableCopies(storage, protectProjectId)) {
      if (candidate.key === key) continue;
      try {
        storage.removeItem(candidate.key);
        if (candidate.cloudCanvasId) clearCanvasSyncMetadata(candidate.cloudCanvasId);
      } catch {
        continue;
      }
      try {
        storage.setItem(key, value);
        return { ok: true };
      } catch (retryError) {
        lastError = retryError;
        if (!isQuotaExceededError(retryError)) {
          return { ok: false, error: retryError, quota: false };
        }
      }
    }

    return { ok: false, error: lastError, quota: true };
  }
}

function safeParse<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function emit(eventName: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(eventName));
}

function referencesKey(projectId: string) {
  return `${REFERENCES_PREFIX}${projectId}`;
}

function projectStateKey(projectId: string) {
  return `${PROJECT_STATE_PREFIX}${projectId}`;
}

function legacyCoverKey(projectId: string) {
  return `${LEGACY_COVER_PREFIX}${projectId}`;
}

export const MAX_PROJECT_SLUG_LENGTH = 80;

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, MAX_PROJECT_SLUG_LENGTH)
    .replace(/-+$/g, "");
}

export function getProjects(): StoredProject[] {
  const storage = getStorage();
  return safeParse<StoredProject[]>(storage?.getItem(PROJECTS_KEY) ?? null, []);
}

export function subscribeToProjects(onChange: () => void) {
  function onStorage({ key }: StorageEvent) {
    // A null key means another tab cleared all of localStorage.
    if (key === PROJECTS_KEY || key === SESSION_CLEARED_KEY || key === null) onChange();
  }

  window.addEventListener(PROJECTS_UPDATED_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(PROJECTS_UPDATED_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function getProjectById(projectId: string): StoredProject | null {
  return getProjects().find((project) => project.id === projectId) ?? null;
}

/** The page of its app that was on screen last in this browser, and when it came. Home leads back to it. */
export type OpenedPage = { route: string; at: number };
export function noteOpened(projectId: string, route: string) {
  try { getStorage()?.setItem(OPENED_PREFIX + projectId, JSON.stringify({ route, at: Date.now() } satisfies OpenedPage)); } catch { /* A full browser only forgets the place. */ }
}
export function openedPage(projectId: string): OpenedPage | undefined {
  try {
    const { route, at } = JSON.parse(getStorage()?.getItem(OPENED_PREFIX + projectId) ?? "{}") as Partial<OpenedPage>;
    return typeof route === "string" && typeof at === "number" ? { route, at } : undefined;
  } catch { return undefined; }
}

type LocalIdentity = Pick<StoredProject, "createdAt" | "localId">;

export function sameLocalProject(project: StoredProject, original: LocalIdentity) {
  return !project.convexProjectId && project.localId === original.localId && project.createdAt === original.createdAt;
}

/** Match the original browser-only card, even if a new sample uses the same
 * slug. A direct link can have a draft without a card, so it also needs to
 * recognize a sign-out before a delayed pagehide or unmount writes it back. */
export function localProjectRemovalCheck(projectId: string): (() => boolean) | null {
  const storage = getStorage();
  if (!storage) return null;
  const read = () => {
    try {
      const projects = safeParse<StoredProject[] | null>(storage.getItem(PROJECTS_KEY) ?? "[]", null);
      return {
        cleared: storage.getItem(SESSION_CLEARED_KEY),
        projects: Array.isArray(projects) ? projects : null,
      };
    } catch {
      // Losing storage access tells us nothing about whether a card was deleted.
      return null;
    }
  };
  const opened = read();
  const original = opened?.projects?.find(project => project.id === projectId);
  if (!opened || original?.convexProjectId) return null;
  return () => {
    const current = read();
    if (!current) return false;
    if (current.cleared !== opened.cleared) return true;
    return !!original && !!current.projects && !current.projects.some(project =>
      project.id === projectId && sameLocalProject(project, original));
  };
}

export function uniqueProjectSlug(name: string, extraTaken?: Iterable<string>): string {
  const base = slugify(name) || "project";
  const existing = new Set(getProjects().map((project) => project.id));
  // Built-in canvases can seed their own data before they appear in the list.
  existing.add("starter-canvas");
  existing.add("sample-project");
  if (extraTaken) {
    for (const slug of extraTaken) existing.add(slug);
  }
  // The project list and canvas are separate writes. A missing list entry
  // can still have an offline draft, including a body without sync metadata.
  const storage = getStorage();
  const isAvailable = (slug: string) => {
    if (existing.has(slug)) return false;
    if (!storage) return true;
    if (storage.getItem(`${CANVAS_V3_PREFIX}${slug}`) === null) {
      return [CANVAS_SESSION_PREFIX, COMPOSE_WORKSPACE_PREFIX, REFERENCES_PREFIX, PROJECT_STATE_PREFIX]
        .every((prefix) => storage.getItem(`${prefix}${slug}`) === null);
    }
    const meta = loadCanvasSyncMetadata(slug);
    // Metadata from before content hashes can only be taken at its word.
    return meta?.source === "remote" && (!meta.contentHash || isCloudCopy(storage, slug));
  };
  if (isAvailable(base)) return base;
  let suffix = 2;
  while (true) {
    const tail = `-${suffix}`;
    const trimmedBase =
      base.slice(0, Math.max(1, MAX_PROJECT_SLUG_LENGTH - tail.length)).replace(/-+$/g, "") || "p";
    const candidate = `${trimmedBase}${tail}`;
    if (isAvailable(candidate)) return candidate;
    suffix += 1;
  }
}

export function saveProject(project: StoredProject): boolean {
  const storage = getStorage();
  if (!storage) return false;
  const projects = getProjects();
  const existing = projects.find((item) => item.id === project.id);
  if (existing && !project.convexProjectId && project.localId && !sameLocalProject(existing, project)) return false;
  const convexProjectId = project.convexProjectId ?? existing?.convexProjectId;
  const nextProject: StoredProject = {
    ...project,
    // Keep an old card's identity (including a missing ID) across ordinary edits.
    localId: convexProjectId ? undefined : existing ? existing.localId : project.localId ?? crypto.randomUUID(),
    convexProjectId,
    linkedRepo: project.linkedRepo ?? existing?.linkedRepo,
    linkedRepoKey: project.linkedRepoKey ?? existing?.linkedRepoKey,
  };
  const nextProjects = [
    nextProject,
    ...projects.filter((item) => item.id !== project.id),
  ];
  const result = writeStorageWithEviction(
    storage,
    PROJECTS_KEY,
    JSON.stringify(nextProjects),
    project.id,
  );
  if (!result.ok) {
    // Signed-in projects are owned by Convex; a full browser cache must not fail
    // onboarding or block opening the canvas. Local-only projects still surface
    // quota errors so guests do not silently lose their only copy.
    if (nextProject.convexProjectId && result.quota) {
      console.warn(
        "[project-store] localStorage quota exceeded; cloud project saved without local cache:",
        project.id,
      );
      return false;
    }
    throw result.error;
  }
  emit(PROJECTS_UPDATED_EVENT);
  return true;
}

export const LOCAL_PROJECT_SAVE_ERROR =
  "Couldn’t save this project. Allow site data or free up browser storage, then try again.";

/** For projects whose only copy is this browser: false when it was not stored, for any reason. */
export function trySaveLocalProject(project: StoredProject): boolean {
  try {
    return saveProject(project);
  } catch {
    return false;
  }
}

export function setProjectConvexId(projectId: string, convexProjectId: string) {
  const project = getProjectById(projectId);
  if (!project || project.convexProjectId === convexProjectId) return;
  saveProject({ ...project, convexProjectId });
}

export function clearProjectConvexId(projectId: string) {
  const storage = getStorage();
  if (!storage) return;
  const projects = getProjects();
  let changed = false;
  const nextProjects = projects.map((project) => {
    if (project.id !== projectId || !project.convexProjectId) return project;
    changed = true;
    const next = { ...project };
    delete next.convexProjectId;
    next.localId = crypto.randomUUID();
    return next;
  });
  if (!changed) return;
  const result = writeStorageWithEviction(
    storage,
    PROJECTS_KEY,
    JSON.stringify(nextProjects),
    projectId,
  );
  if (result.ok) {
    emit(PROJECTS_UPDATED_EVENT);
  }
}

/** Only replace a stored breakpoint pair once a recoverable copy fits. */
export function backupResponsiveCanvas(projectId: string, state: UnifiedCanvasState): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.setItem(`${RESPONSIVE_BACKUP_PREFIX}${projectId}`, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

/** Confirm the original card before removing any slug-keyed work. */
export function deleteProject(projectId: string, scope?: { local: LocalIdentity } | { cloudSlug: string }) {
  const storage = getStorage();
  if (!storage) return false;

  const existingProjects = getProjects();
  const matches = (project: StoredProject) => {
    if (!scope) return project.id === projectId || project.convexProjectId === projectId;
    if ("local" in scope) return project.id === projectId && sameLocalProject(project, scope.local);
    return project.convexProjectId === projectId;
  };
  const matchedProjects = existingProjects.filter(matches);
  const nextProjects = existingProjects.filter(project => !matches(project));
  if (scope && "local" in scope && !matchedProjects.length) return false;

  const targetIds = new Set<string>([projectId]);
  for (const matched of matchedProjects) {
    if (matched.id) targetIds.add(matched.id);
    if (matched.convexProjectId) targetIds.add(matched.convexProjectId);
  }
  if (scope && "cloudSlug" in scope) {
    // A project opened on a second device can have only the canvas metadata.
    // A matching slug alone says nothing about which account owns the work.
    if (loadCanvasSyncMetadata(scope.cloudSlug)?.cloudId === projectId) targetIds.add(scope.cloudSlug);
    for (const id of targetIds) {
      const owner = loadCanvasSyncMetadata(id)?.cloudId;
      if ((owner && owner !== projectId) || nextProjects.some(project => project.id === id)) targetIds.delete(id);
    }
  }

  // Keep the card and canvas binding until the slug-keyed work is gone.
  // A retry must still find this slug without trusting its name alone.
  for (const id of targetIds) {
    storage.removeItem(referencesKey(id));
    storage.removeItem(projectStateKey(id));
    storage.removeItem(legacyCoverKey(id));
    storage.removeItem(`${LEGACY_CANVAS_SYSTEM_PREFIX}${id}`);
    storage.removeItem(`${COMPOSE_WORKSPACE_PREFIX}${id}`);
    storage.removeItem(`${CANVAS_SESSION_PREFIX}${id}`);
    storage.removeItem(`studio-os:canvas-guides:${id}`);
    storage.removeItem(`${RESPONSIVE_BACKUP_PREFIX}${id}`);
    storage.removeItem(`${CANVAS_CONFLICT_BACKUP_PREFIX}${id}`);
    storage.removeItem(`${COMFORT_ZOOM_PREFIX}${id}`);
    storage.removeItem(`${FIT_ON_OPEN_PREFIX}${id}`);
    storage.removeItem(`${PICTURED_PREFIX}${id}`);
    storage.removeItem(`${OPENED_PREFIX}${id}`);
  }

  const tasks = getAllTasks();
  const otherTasks = tasks.filter((task) => !targetIds.has(task.projectId));
  const protectedSlug = scope && "cloudSlug" in scope ? scope.cloudSlug : projectId;
  if (tasks.length !== otherTasks.length &&
      !writeStorageWithEviction(storage, TASKS_KEY, JSON.stringify(otherTasks), protectedSlug).ok) return false;

  // Session-only sync metadata is valid only while the canvas body exists.
  // Release that body just before its binding, then remove the project card.
  for (const id of targetIds) {
    storage.removeItem(`${CANVAS_V3_PREFIX}${id}`);
    clearCanvasSyncMetadata(id);
  }
  const listed = !matchedProjects.length || writeStorageWithEviction(storage, PROJECTS_KEY, JSON.stringify(nextProjects)).ok;

  emit(PROJECTS_UPDATED_EVENT);
  emit(PROJECT_REFERENCES_UPDATED_EVENT);
  emit(PROJECT_STATE_UPDATED_EVENT);
  emit(PROJECT_TASKS_UPDATED_EVENT);
  return listed;
}

/** Settings cleanup. Returns how many entries were removed. */
export function clearCachedCopies(): number {
  const storage = getStorage();
  if (!storage) return 0;
  let cleared = 0;
  for (const { key, cloudCanvasId } of findRemovableCopies(storage)) {
    storage.removeItem(key);
    if (cloudCanvasId) clearCanvasSyncMetadata(cloudCanvasId);
    cleared += 1;
  }
  return cleared;
}

/** A new canvas can open via a direct link before Settings sees a new
 * login. Its edits belong to that visit. A sleeping tab's older marker
 * must not stop a more recent clean-up. */
export function protectNewCanvas(marker: string | null | undefined) {
  if (!marker) return;
  try {
    const storage = window.localStorage;
    if (storage.getItem(PENDING_SIGN_OUT) === marker) storage.removeItem(PENDING_SIGN_OUT);
  } catch { /* Storage is unavailable. */ }
}

/** Return the cleanup marker. A delayed second pass belongs to that sign-out
 * only, even if this tab hasn't seen a newer account or sign-out yet. */
export function clearUserSessionStorage(expectedMarker?: string) {
  if (typeof window === "undefined") return;
  // Sign-out must see a blocked storage getter so it can stop before the
  // browser changes accounts with the previous user's private copies intact.
  const storage = window.localStorage;
  // The first pass removed every card. A new one is never an old write
  // to a canvas. Opening a fresh direct link also ends this cleanup.
  if (expectedMarker !== undefined && (storage.getItem(SESSION_CLEARED_KEY) !== expectedMarker ||
      storage.getItem(PENDING_SIGN_OUT) !== expectedMarker || storage.getItem(PROJECTS_KEY) !== null)) return;

  const keysToRemove = new Set<string>();
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key && key.startsWith("studio-os") && key !== EDITOR_THEME_PREFERENCE_KEY) {
      keysToRemove.add(key);
    }
  }
  for (const key of Object.keys(storage)) {
    if (key.startsWith("studio-os") && key !== EDITOR_THEME_PREFERENCE_KEY) {
      keysToRemove.add(key);
    }
  }
  for (const key of keysToRemove) {
    storage.removeItem(key);
  }
  // No account or project details. Sleeping tabs check this before flushing.
  const marker = crypto.randomUUID();
  storage.setItem(SESSION_CLEARED_KEY, marker);
  if (expectedMarker === undefined) storage.setItem(PENDING_SIGN_OUT, marker);

  emit(PROJECTS_UPDATED_EVENT);
  emit(PROJECT_REFERENCES_UPDATED_EVENT);
  emit(PROJECT_STATE_UPDATED_EVENT);
  emit(PROJECT_TASKS_UPDATED_EVENT);
  if (typeof window !== "undefined") {
    if (typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent(PROFILE_UPDATED_EVENT_NAME, { detail: { name: "" } }));
    } else {
      window.dispatchEvent(new Event(PROFILE_UPDATED_EVENT_NAME));
    }
  }
  return marker;
}

function normalizeReference(
  value: unknown,
  projectId: string
): StoredReference | null {
  if (!value || typeof value !== "object") return null;
  const ref = value as Partial<StoredReference> & {
    url?: string;
    thumbnail?: string;
    name?: string;
    tags?: string[];
  };

  const imageUrl = ref.imageUrl ?? ref.url ?? ref.thumbnail;
  if (typeof imageUrl !== "string" || imageUrl.length === 0) return null;

  const safeSource =
    ref.source === "upload" ||
    ref.source === "arena" ||
    ref.source === "pinterest" ||
    ref.source === "url"
      ? ref.source
      : "url";

  return {
    id:
      typeof ref.id === "string" && ref.id.length > 0
        ? ref.id
        : `ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    imageUrl,
    source: safeSource,
    sourceUrl: ref.sourceUrl,
    title:
      typeof ref.title === "string"
        ? ref.title
        : typeof ref.name === "string"
        ? ref.name
        : "Reference",
    addedAt:
      typeof ref.addedAt === "string"
        ? ref.addedAt
        : new Date().toISOString(),
    projectId:
      typeof ref.projectId === "string" && ref.projectId.length > 0
        ? ref.projectId
        : projectId,
  };
}

export function listProjectReferences(projectId: string): StoredReference[] {
  const storage = getStorage();
  if (!storage) return [];
  const parsed = safeParse<unknown[]>(
    storage.getItem(referencesKey(projectId)),
    []
  );
  return parsed
    .map((item) => normalizeReference(item, projectId))
    .filter((item): item is StoredReference => item !== null);
}

export function setProjectReferences(
  projectId: string,
  references: StoredReference[]
) {
  const storage = getStorage();
  if (!storage) return;
  const result = writeStorageWithEviction(
    storage,
    referencesKey(projectId),
    JSON.stringify(references),
    projectId,
  );
  if (!result.ok) {
    console.warn("[project-store] could not cache project references in localStorage:", projectId);
    return;
  }
  emit(PROJECT_REFERENCES_UPDATED_EVENT);
}

export function createProjectReference(
  projectId: string,
  reference: StoredReference
) {
  setProjectReferences(projectId, [reference, ...listProjectReferences(projectId)]);
}

export function appendProjectReferences(
  projectId: string,
  references: StoredReference[]
) {
  setProjectReferences(projectId, [...references, ...listProjectReferences(projectId)]);
}

function legacyCanvasTokens(projectId: string): DesignSystemTokens | null {
  const storage = getStorage();
  if (!storage) return null;
  return safeParse<DesignSystemTokens | null>(
    storage.getItem(`${LEGACY_CANVAS_SYSTEM_PREFIX}${projectId}`),
    null
  );
}

export function getProjectState(projectId: string): ProjectState {
  const storage = getStorage();
  if (!storage) return {};

  const state = safeParse<ProjectState>(storage.getItem(projectStateKey(projectId)), {});
  const legacyCover = storage.getItem(legacyCoverKey(projectId));
  const legacyTokens = legacyCanvasTokens(projectId);

  return {
    ...state,
    coverImage: state.coverImage ?? legacyCover ?? null,
    canvas: {
      ...state.canvas,
      designTokens: state.canvas?.designTokens ?? legacyTokens ?? null,
    },
  };
}

// Strip large fields before writing to localStorage to avoid QuotaExceededError.
// compiledCode (~40KB per variant) is kept in React state for preview rendering
// but stripped here since it can be regenerated on demand.
function sanitizeForStorage(state: ProjectState): ProjectState {
  if (!state.canvas) return state;

  const canvas = { ...state.canvas };

  if (canvas.generatedVariants) {
    canvas.generatedVariants = canvas.generatedVariants.map((v) =>
      v.compiledCode ? { ...v, compiledCode: null } : v
    );
  }

  if (canvas.generatedSite?.code) {
    canvas.generatedSite = { ...canvas.generatedSite, code: "" };
  }

  return { ...state, canvas };
}

/** Returns false, leaving the previously stored state as it was, when the update does not fit. */
export function upsertProjectState(
  projectId: string,
  nextState: Partial<ProjectState>
): boolean {
  const storage = getStorage();
  if (!storage) return false;

  const current = getProjectState(projectId);
  const merged: ProjectState = {
    ...current,
    ...nextState,
    typography: {
      ...current.typography,
      ...nextState.typography,
    },
    canvas: {
      ...current.canvas,
      ...nextState.canvas,
    },
    updatedAt: new Date().toISOString(),
  };

  const primaryWrite = writeStorageWithEviction(
    storage,
    projectStateKey(projectId),
    JSON.stringify(sanitizeForStorage(merged)),
    projectId,
  );
  if (!primaryWrite.ok) {
    console.warn("[project-store] could not save project state in localStorage:", projectId);
    return false;
  }

  // Legacy mirror keys are best-effort only (already persisted inside projectStateKey).
  if (typeof nextState.coverImage !== "undefined") {
    try {
      if (nextState.coverImage) storage.setItem(legacyCoverKey(projectId), nextState.coverImage);
      else storage.removeItem(legacyCoverKey(projectId));
    } catch {
      // Non-critical legacy cover mirror
    }
  }

  if (nextState.canvas?.designTokens) {
    try {
      storage.setItem(
        `${LEGACY_CANVAS_SYSTEM_PREFIX}${projectId}`,
        JSON.stringify(nextState.canvas.designTokens)
      );
    } catch {
      // Non-critical legacy tokens mirror
    }
  }

  emit(PROJECT_STATE_UPDATED_EVENT);
  return true;
}

export function getProjectCover(projectId: string): string | null {
  return getProjectState(projectId).coverImage ?? null;
}

export function setProjectCover(projectId: string, imageUrl: string | null) {
  upsertProjectState(projectId, { coverImage: imageUrl });
  emit(PROJECTS_UPDATED_EVENT);
}

export function getProjectTasks(projectId: string): StoredTask[] {
  const storage = getStorage();
  if (!storage) return [];
  const tasks = safeParse<StoredTask[]>(storage.getItem(TASKS_KEY), []);
  return tasks.filter((task) => task.projectId === projectId);
}

export function getAllTasks(): StoredTask[] {
  const storage = getStorage();
  return safeParse<StoredTask[]>(storage?.getItem(TASKS_KEY) ?? null, []);
}

export function setProjectTasks(projectId: string, tasks: StoredTask[]) {
  const storage = getStorage();
  if (!storage) return;
  const otherTasks = getAllTasks().filter((task) => task.projectId !== projectId);
  const result = writeStorageWithEviction(
    storage,
    TASKS_KEY,
    JSON.stringify([...otherTasks, ...tasks]),
    projectId,
  );
  if (!result.ok) {
    console.warn("[project-store] could not save tasks in localStorage:", projectId);
    return;
  }
  emit(PROJECT_TASKS_UPDATED_EVENT);
}

export function appendProjectTask(task: StoredTask) {
  setProjectTasks(task.projectId, [...getProjectTasks(task.projectId), task]);
}

export function getProjectTaskPanelExpanded(projectId: string): boolean {
  return Boolean(getProjectState(projectId).taskPanelExpanded);
}

export function setProjectTaskPanelExpanded(projectId: string, expanded: boolean) {
  upsertProjectState(projectId, { taskPanelExpanded: expanded });
}
