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
import type { UnifiedCanvasState } from "@/lib/canvas/unified-canvas-state";
import type { LinkedRepoInfo, RepoAnalysisResult } from "@/lib/repo/repo-types";

export type StoredProject = {
  id: string;
  name: string;
  brief: string;
  color: string;
  createdAt: string;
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
  repoIndex?: Pick<RepoAnalysisResult, "routes" | "components"> & { previewUrl?: string | null };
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
const BUILTIN_PROJECT_IDS = new Set(["starter-canvas", "sample-project"]);

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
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

function listStorageKeys(storage: Storage): string[] {
  const keys = new Set<string>();
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key) keys.add(key);
    }
  } catch {
    // Ignore storage iteration failures
  }
  try {
    for (const key of Object.keys(storage)) {
      keys.add(key);
    }
  } catch {
    // Ignore enumerable-key fallback failures
  }
  return Array.from(keys);
}

function storageItemSize(storage: Storage, key: string): number {
  try {
    return storage.getItem(key)?.length ?? 0;
  } catch {
    return 0;
  }
}

type EvictionCandidate = {
  key: string;
  size: number;
  clearSyncProjectId?: string;
};

/**
 * Incrementally evict regenerable Studio OS browser caches when localStorage
 * hits its ~5 MB quota, stopping as soon as `storage.setItem(key, value)` fits.
 * Never evicts unsaved local drafts (`source === "local"`) or local-only
 * projects without a `convexProjectId`.
 */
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

    const projects = safeParse<StoredProject[]>(storage.getItem(PROJECTS_KEY) ?? null, []);
    const knownIds = new Set<string>();
    const cloudSyncedIds = new Set<string>();
    for (const proj of projects) {
      knownIds.add(proj.id);
      if (proj.convexProjectId) {
        knownIds.add(proj.convexProjectId);
        cloudSyncedIds.add(proj.id);
      }
    }

    const allKeys = listStorageKeys(storage);
    const seen = new Set<string>([key]);
    const tier1: EvictionCandidate[] = [];
    const tier2: EvictionCandidate[] = [];
    const tier3: EvictionCandidate[] = [];

    const pushCandidate = (tier: EvictionCandidate[], candidateKey: string, clearSyncProjectId?: string) => {
      if (seen.has(candidateKey)) return;
      seen.add(candidateKey);
      tier.push({
        key: candidateKey,
        size: storageItemSize(storage, candidateKey),
        clearSyncProjectId,
      });
    };

    for (const k of allKeys) {
      if (k === key || !k.startsWith("studio-os:")) continue;

      // Tier 1: Legacy / duplicate mirrors that never hold unique user edits.
      if (
        k.startsWith(CANVAS_SESSION_PREFIX) ||
        k.startsWith(COMPOSE_WORKSPACE_PREFIX) ||
        k.startsWith(COMFORT_ZOOM_PREFIX) ||
        k.startsWith(LEGACY_CANVAS_SYSTEM_PREFIX) ||
        k.startsWith(LEGACY_COVER_PREFIX) ||
        (k.startsWith(FIT_ON_OPEN_PREFIX) && k !== `${FIT_ON_OPEN_PREFIX}${protectProjectId ?? ""}`)
      ) {
        pushCandidate(tier1, k);
        continue;
      }

      // Per-project cached payloads.
      const prefix = [
        CANVAS_V3_PREFIX,
        PROJECT_STATE_PREFIX,
        REFERENCES_PREFIX,
        RESPONSIVE_BACKUP_PREFIX,
        CANVAS_CONFLICT_BACKUP_PREFIX,
      ].find((p) => k.startsWith(p));
      if (!prefix) continue;

      const ownerProjectId = k.slice(prefix.length);
      if (!ownerProjectId || ownerProjectId === protectProjectId) continue;

      const syncMeta = prefix === CANVAS_V3_PREFIX ? loadCanvasSyncMetadata(ownerProjectId) : null;
      const hasUnsyncedLocalDraft = syncMeta?.source === "local";

      // Tier 2: Orphaned caches for deleted / unknown projects (excluding built-ins and unsynced drafts).
      if (!knownIds.has(ownerProjectId) && !BUILTIN_PROJECT_IDS.has(ownerProjectId)) {
        if (!hasUnsyncedLocalDraft) {
          pushCandidate(tier2, k, prefix === CANVAS_V3_PREFIX ? ownerProjectId : undefined);
        }
        continue;
      }

      // Tier 3: Clean cloud-synced caches for OTHER Convex projects (Convex owns their state).
      if (cloudSyncedIds.has(ownerProjectId)) {
        if (prefix === CANVAS_V3_PREFIX) {
          if (syncMeta?.source === "remote") {
            pushCandidate(tier3, k, ownerProjectId);
          }
        } else {
          pushCandidate(tier3, k);
        }
      }
    }

    const byLargest = (a: EvictionCandidate, b: EvictionCandidate) => b.size - a.size;
    const ordered = [
      ...tier1.sort(byLargest),
      ...tier2.sort(byLargest),
      ...tier3.sort(byLargest),
    ];

    let lastError: unknown = initialError;
    for (const candidate of ordered) {
      try {
        storage.removeItem(candidate.key);
        if (candidate.clearSyncProjectId) {
          clearCanvasSyncMetadata(candidate.clearSyncProjectId);
        }
      } catch {
        // Ignore individual removal errors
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
    if (key === PROJECTS_KEY || key === null) onChange();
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
    if (!storage || storage.getItem(`${CANVAS_V3_PREFIX}${slug}`) === null) return true;
    return loadCanvasSyncMetadata(slug)?.source === "remote";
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
  const nextProject: StoredProject = {
    ...project,
    convexProjectId: project.convexProjectId ?? existing?.convexProjectId,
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

export function deleteProject(projectId: string) {
  const storage = getStorage();
  if (!storage) return;

  const existingProjects = getProjects();
  const matchedProjects = existingProjects.filter(
    (project) => project.id === projectId || project.convexProjectId === projectId
  );
  const nextProjects = existingProjects.filter(
    (project) => project.id !== projectId && project.convexProjectId !== projectId
  );

  const targetIds = new Set<string>([projectId]);
  for (const matched of matchedProjects) {
    if (matched.id) targetIds.add(matched.id);
    if (matched.convexProjectId) targetIds.add(matched.convexProjectId);
  }

  // Free per-project canvas/state payloads first so shrinking PROJECTS_KEY and
  // TASKS_KEY succeeds even when browser localStorage was previously at quota.
  for (const id of targetIds) {
    storage.removeItem(referencesKey(id));
    storage.removeItem(projectStateKey(id));
    storage.removeItem(legacyCoverKey(id));
    storage.removeItem(`${LEGACY_CANVAS_SYSTEM_PREFIX}${id}`);
    storage.removeItem(`${COMPOSE_WORKSPACE_PREFIX}${id}`);
    storage.removeItem(`${CANVAS_SESSION_PREFIX}${id}`);
    storage.removeItem(`${CANVAS_V3_PREFIX}${id}`);
    clearCanvasSyncMetadata(id);
    storage.removeItem(`${RESPONSIVE_BACKUP_PREFIX}${id}`);
    storage.removeItem(`${CANVAS_CONFLICT_BACKUP_PREFIX}${id}`);
    storage.removeItem(`${COMFORT_ZOOM_PREFIX}${id}`);
    storage.removeItem(`${FIT_ON_OPEN_PREFIX}${id}`);
  }

  writeStorageWithEviction(storage, PROJECTS_KEY, JSON.stringify(nextProjects));

  const otherTasks = getAllTasks().filter((task) => !targetIds.has(task.projectId));
  writeStorageWithEviction(storage, TASKS_KEY, JSON.stringify(otherTasks));

  emit(PROJECTS_UPDATED_EVENT);
  emit(PROJECT_REFERENCES_UPDATED_EVENT);
  emit(PROJECT_STATE_UPDATED_EVENT);
  emit(PROJECT_TASKS_UPDATED_EVENT);
}

export function clearUserSessionStorage() {
  const storage = getStorage();
  if (!storage) return;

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

export function upsertProjectState(
  projectId: string,
  nextState: Partial<ProjectState>
) {
  const storage = getStorage();
  if (!storage) return;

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
  if (!primaryWrite.ok && primaryWrite.quota) {
    // Last-resort: if quota still exceeded even after sanitization & eviction
    // (e.g. large analysis object or many variants), drop the canvas state
    // entirely and keep the rest of the project data intact.
    console.warn("[project-store] localStorage quota exceeded; dropping canvas state for", projectId);
    const fallback: ProjectState = { ...merged, canvas: undefined };
    writeStorageWithEviction(storage, projectStateKey(projectId), JSON.stringify(fallback), projectId);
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
