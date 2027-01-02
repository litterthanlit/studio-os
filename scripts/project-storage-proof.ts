/** Regression checks for project-local canvas migrations and deletion. */
import assert from "node:assert/strict";
import { hashStoredCanvasState } from "../lib/canvas/canvas-content-hash";
import { getNodeTree } from "../lib/canvas/canvas-item-conversion";
import { loadCanvasSyncMetadata, saveCanvasSyncMetadata } from "../lib/canvas/canvas-persistence";
import { buildProjectPreviewSummary, sanitizePreviewImageUrl, sanitizePreviewPalette } from "../lib/canvas/canvas-preview-summary";
import { decodeStoredCanvasState, encodeStoredCanvasState } from "../lib/canvas/canvas-state-codec";
import { migrateToSingleArtboard } from "../lib/canvas/migrate-responsive";
import { hydrateStarterCanvas, persistStarterCanvas, STARTER_CANVAS_PROJECT_ID } from "../lib/canvas/starter-canvas";
import { hydrateSampleProjectCanvas, SAMPLE_PROJECT_ID } from "../lib/canvas/sample-project";
import {
  createEmptyCanvas,
  loadSavedUnifiedCanvas,
  loadUnifiedCanvas,
  migrateToV3,
  saveUnifiedCanvas,
  type ArtboardItem,
} from "../lib/canvas/unified-canvas-state";
import { clearCachedCopies, deleteProject, getProjectById, saveProject, setProjectReferences, uniqueProjectSlug, upsertProjectState } from "../lib/project-store";
import { mergeStudioProjects } from "../lib/studio-projects";
import { createProjectFromAnalysis } from "../lib/repo/create-project-from-analysis";

const values = new Map<string, string>();
const session = new Map<string, string>();
let full = false;
let maxBytes: number | null = null;
const totalBytes = () => {
  let sum = 0;
  for (const [k, v] of values) sum += k.length + v.length;
  return sum;
};
const storage: Storage = {
  clear: () => values.clear(),
  get length() { return values.size; },
  key: (i) => [...values.keys()][i] ?? null,
  removeItem: (key) => values.delete(key),
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => {
    if (full) throw new Error("QuotaExceededError");
    if (maxBytes !== null) {
      const prevLen = values.has(key) ? key.length + values.get(key)!.length : 0;
      const nextTotal = totalBytes() - prevLen + key.length + value.length;
      if (nextTotal > maxBytes) {
        const err = new Error(`Failed to execute 'setItem' on 'Storage': Setting the value of '${key}' exceeded the quota.`);
        err.name = "QuotaExceededError";
        throw err;
      }
    }
    values.set(key, value);
  },
};

function board(id: string, breakpoint: ArtboardItem["breakpoint"]): ArtboardItem {
  const width = breakpoint === "desktop" ? 1440 : 375;
  return {
    id, breakpoint, width,
    kind: "artboard",
    siteId: "site",
    x: 0, y: 0, height: 800, zIndex: 1, locked: false,
    name: breakpoint === "desktop" ? "Desktop 1440" : "Mobile 375",
    pageTree: {
      id: "page", type: "frame", name: "Page", style: { width },
      children: [{
        id: "title", type: "text", name: "Title",
        style: { fontSize: breakpoint === "desktop" ? 48 : 24 },
        content: { text: "Hello" },
      }],
    },
  };
}

function checkGuestCanvasMigration() {
  const key = "studio-os:canvas-v3:guest-copy";
  const canvas = { ...createEmptyCanvas(), items: [board("guest", "desktop")] };
  // A local rewrite can move the flag to the end of the JSON object.
  storage.setItem(key, JSON.stringify({ ...canvas, browserGuest: true }));
  const migrated = migrateToV3("guest-copy");
  assert.deepEqual(migrated.items, canvas.items);
  assert.deepEqual({
    guest: loadCanvasSyncMetadata("guest-copy")?.guest,
    loadedFlag: "browserGuest" in loadUnifiedCanvas("guest-copy"),
    migratedFlag: "browserGuest" in migrated,
  }, { guest: true, loadedFlag: false, migratedFlag: false });
  storage.removeItem(key);
}

function checkScreenSets() {
  const screens = ["Home", "Search", "Settings"].map((name) => ({
    ...board(name, "mobile"), name, screenRole: name.toLowerCase(),
  }));
  const state = { ...createEmptyCanvas(), items: screens };
  saveUnifiedCanvas("app", state);
  for (let load = 0; load < 4; load++) {
    const next = migrateToSingleArtboard(loadUnifiedCanvas("app"), "app");
    assert.deepEqual(next.items, screens);
    saveUnifiedCanvas("app", next);
  }
  assert.equal(storage.getItem("studio-os:canvas-before-responsive:app"), null);

  const desktop = board("desktop", "desktop");
  const mobile = board("mobile", "mobile");
  const unrelated = board("other", "mobile");
  getNodeTree(unrelated)!.id = "unrelated";
  const distinct = board("different", "mobile");
  getNodeTree(distinct)!.children![0].content = { text: "A separate screen" };
  const missingLayer = board("incomplete", "mobile");
  getNodeTree(missingLayer)!.children = [];
  const overrides = board("overrides", "mobile");
  getNodeTree(overrides)!.responsiveOverrides = { mobile: { width: 380 } };
  for (const items of [
    [desktop, mobile, unrelated],
    [desktop, { ...mobile, screenPurpose: "Account details" }],
    [desktop, { ...mobile, screenRole: "settings" }],
    [desktop, { ...mobile, captureSourceRoute: "/products" }],
    [desktop, { ...mobile, compiledCode: "<article>Custom</article>" }],
    [desktop, { ...mobile, name: "Account" }],
    [desktop, unrelated],
    [desktop, distinct],
    [desktop, missingLayer],
    [desktop, overrides],
    [mobile, board("another", "mobile")],
    [desktop, board("another", "desktop")],
  ]) {
    const original = { ...createEmptyCanvas(), items };
    assert.equal(migrateToSingleArtboard(original, "app"), original);
  }

  const pinned = createEmptyCanvas();
  pinned.items = [desktop, mobile, {
    kind: "note", id: "pin", targetItemId: mobile.id, text: "Keep",
    color: "#000", x: 1, y: 1, width: 10, height: 10, zIndex: 2, locked: false,
  }];
  assert.equal(migrateToSingleArtboard(pinned, "app"), pinned);
  pinned.items = [desktop, mobile];
  pinned.agentDirections = [{
    id: "pick", prompt: "Keep", createdAt: "", updatedAt: "", status: "picked",
    messages: [{
      id: "choice", role: "agent", text: "Choice", createdAt: "",
      options: [{ id: "a", label: "A", title: "Phone", summary: "", artifactItemId: mobile.id }],
    }],
  }];
  assert.equal(migrateToSingleArtboard(pinned, "app"), pinned);
}

function checkLegacyPairAndDeletion() {
  const project = {
    id: "review", convexProjectId: "projects:review", name: "Review", brief: "", color: "#4B57DB", createdAt: new Date().toISOString(),
  };
  saveProject(project);
  const legacy = createEmptyCanvas();
  legacy.items = [board("m", "mobile"), board("d", "desktop")];
  getNodeTree(legacy.items[0])!.children!.unshift({
    id: "menu", name: "Menu", type: "button", style: {},
  });
  legacy.selection.activeItemId = "m";
  legacy.selection.selectedItemIds = ["m"];
  legacy.exportArtifact = { siteId: "site", itemId: "m", name: "Mobile", code: "", updatedAt: "" };
  saveUnifiedCanvas("review", legacy);
  full = true;
  assert.equal(migrateToSingleArtboard(legacy, "review"), legacy);
  full = false;

  const merged = migrateToSingleArtboard(legacy, "review");
  const backupKey = "studio-os:canvas-before-responsive:review";
  assert.equal(storage.getItem(backupKey), JSON.stringify(legacy));
  assert.deepEqual(merged.items.map((item) => item.id), ["d"]);
  const tree = getNodeTree(merged.items[0])!;
  assert.equal(tree.responsiveOverrides?.mobile?.width, 375);
  assert.equal(tree.children?.[0].id, "menu");
  assert.equal(tree.children?.[0].hidden?.desktop, true);
  assert.equal(tree.children?.[1].responsiveOverrides?.mobile?.fontSize, 24);
  assert.equal(merged.selection.activeItemId, "d");
  assert.equal(merged.exportArtifact?.itemId, "d");
  assert.deepEqual(merged.selection.selectedItemIds, ["d"]);
  assert.equal(migrateToSingleArtboard(merged, "review"), merged);

  saveUnifiedCanvas("review", merged);
  assert.ok(loadCanvasSyncMetadata("review"));
  const syncKey = "studio-os:canvas-v3-sync:review";
  session.set(syncKey, storage.getItem(syncKey)!);
  deleteProject(project.convexProjectId);
  assert.equal(session.get(syncKey), undefined);
  assert.equal(storage.getItem(backupKey), null);
  assert.equal(storage.getItem("studio-os:canvas-v3:review"), null);
  assert.equal(loadCanvasSyncMetadata("review"), null);
  const id = uniqueProjectSlug(project.name);
  assert.equal(id, project.id);
  saveProject({ ...project, id });
  assert.deepEqual(loadUnifiedCanvas(id).items, []);
  assert.equal(loadUnifiedCanvas("app").items.length, 3);
  assert.ok(loadCanvasSyncMetadata("app"));
}

function checkDemoIsolation() {
  assert.notEqual(uniqueProjectSlug("Starter Canvas"), STARTER_CANVAS_PROJECT_ID);
  assert.notEqual(uniqueProjectSlug("Sample Project"), SAMPLE_PROJECT_ID);
  assert.equal(uniqueProjectSlug("東京"), "project");
  for (const [id, hydrate] of [
    [STARTER_CANVAS_PROJECT_ID, hydrateStarterCanvas],
    [SAMPLE_PROJECT_ID, hydrateSampleProjectCanvas],
  ] as const) {
    full = true;
    assert.ok(hydrate(id, createEmptyCanvas()).items.length > 0);
    full = false;
    const first = hydrate(id, loadUnifiedCanvas(id));
    assert.ok(first.items.length > 0);
    assert.ok(loadSavedUnifiedCanvas(id));
    assert.equal(loadCanvasSyncMetadata(id), null);
    const second = hydrate(id, loadUnifiedCanvas(id));
    assert.deepEqual(second.items.map((item) => item.id), first.items.map((item) => item.id));
  }
  const starter = loadUnifiedCanvas(STARTER_CANVAS_PROJECT_ID);
  const edited = { ...starter, items: starter.items.filter((item) => item.id !== "starter-frame-hero") };
  assert.equal(hydrateStarterCanvas(STARTER_CANVAS_PROJECT_ID, edited), edited);
  const cleared = createEmptyCanvas();
  saveUnifiedCanvas(STARTER_CANVAS_PROJECT_ID, cleared);
  assert.deepEqual(hydrateStarterCanvas(STARTER_CANVAS_PROJECT_ID, loadUnifiedCanvas(STARTER_CANVAS_PROJECT_ID)).items, []);
  deleteProject(SAMPLE_PROJECT_ID);
  assert.ok(hydrateSampleProjectCanvas(SAMPLE_PROJECT_ID, loadUnifiedCanvas(SAMPLE_PROJECT_ID)).items.length > 0);
}

/** Save a canvas and mark it as confirmed in the cloud, as the editor does after a sync. */
function saveCloudCopy(id: string) {
  const canvas = createEmptyCanvas();
  canvas.items = [board(id, "desktop")];
  saveUnifiedCanvas(id, canvas, { touchSyncMeta: false });
  const contentHash = hashStoredCanvasState(storage.getItem(`studio-os:canvas-v3:${id}`));
  saveCanvasSyncMetadata(id, { source: "remote", revision: 1, savedAt: 1, contentHash });
  return canvas;
}

function checkOnlyCopiesAreRemoved() {
  const tokens = { colors: { primary: "#111111" } } as never;
  const seed = () => {
    values.clear();
    session.clear();
    const project = (id: string, convexProjectId?: string) =>
      saveProject({ id, name: id, brief: "", color: "#4B57DB", createdAt: "2026-01-01", convexProjectId });
    project("cloud", "projects:cloud");
    project("edited", "projects:edited");
    project("unlinked");
    project("local");

    // Copies: two confirmed canvases (one opened from another device, so never listed)...
    saveCloudCopy("cloud");
    saveCloudCopy("other-device");
    // ...mirrors of the project state, and inputs that a saved canvas has replaced.
    const local = createEmptyCanvas();
    local.items = [board("local", "desktop")];
    saveUnifiedCanvas("local", local, { touchSyncMeta: false });
    upsertProjectState("local", { coverImage: "cover.png", canvas: { designTokens: tokens } });
    storage.setItem("studio-os:compose-workspace:local", "{}");
    setProjectReferences("local", []);
    const copies = [
      "canvas-v3:cloud", "canvas-v3-sync:cloud", "canvas-v3:other-device", "canvas-v3-sync:other-device",
      "cover:local", "canvas-system:local", "compose-workspace:local", "references:local",
    ].map((key) => `studio-os:${key}`);

    // Only copies. Editing while signed out changes the canvas but not its cloud metadata.
    const edited = saveCloudCopy("edited");
    edited.prompt.value = "Edited while signed out";
    saveUnifiedCanvas("edited", edited, { touchSyncMeta: false });
    saveCloudCopy("unlinked");
    saveUnifiedCanvas("unlisted-draft", local, { touchSyncMeta: false });
    upsertProjectState("cloud", { notes: "note", canvas: { fidelityMode: "push" } });
    for (const key of [
      "project-state:unlisted-draft", "references:unlisted", "canvas-session:never-migrated",
      "compose-workspace:never-migrated", "cover:never-migrated", "canvas-system:never-migrated",
      "canvas-before-responsive:cloud", "canvas-conflict-backup:cloud", "profile",
    ]) storage.setItem(`studio-os:${key}`, '"only copy"');
    storage.setItem("studio-os-tasks", "[]");
    storage.setItem("another-app", "unrelated");

    const kept = new Map(values);
    for (const key of copies) assert.ok(kept.delete(key), `precondition: ${key}`);
    return kept;
  };

  let kept = seed();
  assert.equal(clearCachedCopies(), 6);
  assert.deepEqual([...values.keys()].sort(), [...kept.keys()].sort(), "Settings removes copies only");
  assert.deepEqual(values, kept, "Settings changes nothing it keeps");
  assert.equal(clearCachedCopies(), 0);

  // A write that can never fit drives quota recovery through everything it may remove.
  kept = seed();
  maxBytes = totalBytes();
  assert.equal(upsertProjectState("new", { notes: "x".repeat(maxBytes) }), false);
  maxBytes = null;
  assert.deepEqual([...values.keys()].sort(), [...kept.keys()].sort(), "quota recovery removes copies only");
  assert.deepEqual(values, kept, "quota recovery changes nothing it keeps");

  // Creating a project replaces the canvas under its slug, so an edited one must not be reused.
  assert.equal(uniqueProjectSlug("Edited"), "edited-2");
  deleteProject("edited");
  const orphan = saveCloudCopy("edited");
  assert.equal(uniqueProjectSlug("Edited"), "edited", "a confirmed cloud copy can be replaced");
  orphan.prompt.value = "Edited while signed out";
  saveUnifiedCanvas("edited", orphan, { touchSyncMeta: false });
  assert.equal(uniqueProjectSlug("Edited"), "edited-2", "an unlisted edited canvas keeps its slug");
  for (const key of ["canvas-session", "compose-workspace", "references", "project-state"]) {
    storage.setItem(`studio-os:${key}:old-${key}`, "{}");
    assert.equal(uniqueProjectSlug(`Old ${key}`), `old-${key}-2`, `an unlisted draft held only in ${key} keeps its slug`);
  }
}

function checkFailedStateWriteKeepsDesignSettings() {
  values.clear();
  session.clear();
  upsertProjectState("app", {
    canvas: { tasteProfile: { summary: "x".repeat(1000) } as never, fidelityMode: "push" },
  });
  const before = storage.getItem("studio-os:project-state:app");
  maxBytes = totalBytes() + 80;
  // Larger than the free space, smaller than the settings: dropping them would make it fit.
  const routes = Array.from({ length: 20 }, (_, i) => ({ path: `/page-${i}` }));
  const saved = upsertProjectState("app", { repoIndex: { routes, components: [] } as never });
  maxBytes = null;
  assert.equal(storage.getItem("studio-os:project-state:app"), before, "a write that does not fit leaves the saved settings alone");
  assert.equal(saved, false);
  assert.equal(upsertProjectState("app", { repoIndex: { routes, components: [] } as never }), true);
}

function checkQuotaEvictionAndCloudFallback() {
  values.clear();
  session.clear();
  maxBytes = null;
  full = false;

  const nowIso = new Date().toISOString();
  const syncedOld = {
    id: "synced-old", convexProjectId: "projects:synced-old", name: "Synced Old", brief: "", color: "#4B57DB", createdAt: nowIso,
  };
  const dirtyCloud = {
    id: "dirty-draft", convexProjectId: "projects:dirty-draft", name: "Dirty Draft", brief: "", color: "#4B57DB", createdAt: nowIso,
  };
  const guestOnly = {
    id: "guest-only", name: "Guest Only", brief: "", color: "#4B57DB", createdAt: nowIso,
  };
  assert.equal(saveProject(syncedOld), true);
  assert.equal(saveProject(dirtyCloud), true);
  assert.equal(saveProject(guestOnly), true);

  // Seed caches: legacy mirror + orphan + clean synced cloud canvas + unsynced local draft + guest-only canvas
  storage.setItem("studio-os:canvas-system:synced-old", "x".repeat(400));
  storage.setItem("studio-os:canvas-v3:deleted-orphan", "o".repeat(500));
  saveCloudCopy("synced-old");
  storage.setItem("studio-os:canvas-v3:dirty-draft", "d".repeat(900));
  saveCanvasSyncMetadata("dirty-draft", { revision: 2, savedAt: 2000, source: "local" });
  storage.setItem("studio-os:canvas-v3:guest-only", "g".repeat(900));

  // Cap storage tightly so adding a new project requires evicting stale caches
  maxBytes = totalBytes() + 20;
  const newRepo = {
    id: "litt-md", convexProjectId: "projects:litt-md", name: "Litt.md", brief: "296 components", color: "#4B57DB", createdAt: nowIso,
  };
  assert.equal(saveProject(newRepo), true, "saveProject evicts stale caches to fit new project");
  assert.equal(getProjectById("litt-md")?.convexProjectId, "projects:litt-md");
  // Unsynced local draft and local-only guest project must NEVER be evicted
  assert.equal(storage.getItem("studio-os:canvas-v3:dirty-draft"), "d".repeat(900), "unsynced local draft preserved");
  assert.equal(storage.getItem("studio-os:canvas-v3:guest-only"), "g".repeat(900), "guest-only canvas preserved");

  // Evicting a clean remote canvas must also clear its sync metadata so next open reloads from Convex
  maxBytes = totalBytes() + 10;
  upsertProjectState("litt-md", {
    palette: ["#000000", "#FFFFFF"],
    canvas: { designTokens: { colors: { primary: "#000", secondary: "#111", accent: "#4B57DB", background: "#fff", surface: "#f5f5f5", text: "#000", muted: "#666" } } as never },
  });
  assert.equal(storage.getItem("studio-os:canvas-v3:synced-old"), null);
  assert.equal(loadCanvasSyncMetadata("synced-old"), null, "evicted remote canvas clears sync metadata");
  assert.equal(storage.getItem("studio-os:canvas-v3:deleted-orphan"), "o".repeat(500), "unlisted canvas preserved");
  assert.equal(storage.getItem("studio-os:canvas-v3:dirty-draft"), "d".repeat(900));
  assert.equal(storage.getItem("studio-os:canvas-v3:guest-only"), "g".repeat(900));

  // Even when localStorage is 100% locked/full, signed-in cloud project saves degrade cleanly without crashing
  maxBytes = null;
  full = true;
  assert.equal(
    saveProject({
      id: "wavr", convexProjectId: "projects:wavr", name: "Wavr", brief: "170 components", color: "#4B57DB", createdAt: nowIso,
    }),
    false,
    "signed-in cloud project returns false instead of throwing QuotaExceededError when browser storage is full",
  );
  // upsertProjectState must also never throw on legacy mirrors or primary state when full
  upsertProjectState("wavr", {
    coverImage: "https://example.com/cover.png",
    canvas: { designTokens: { colors: { primary: "#000" } } as never },
  });
  // Local-only guest project with no Convex backing still throws so guests don't silently lose data
  assert.throws(
    () => saveProject({ id: "offline-guest", name: "Offline", brief: "", color: "#4B57DB", createdAt: nowIso }),
    /QuotaExceededError/,
  );

  // deleteProject removes heavy project keys before rewriting PROJECTS_KEY so delete succeeds under tight quota
  full = false;
  maxBytes = totalBytes();
  deleteProject("dirty-draft");
  assert.equal(getProjectById("dirty-draft"), null);
  assert.equal(storage.getItem("studio-os:canvas-v3:dirty-draft"), null);
  maxBytes = null;
}

function checkProjectPreviewSummaryAndMerge() {
  // Reject inline data URLs and non-HTTP schemes on coverImageUrl
  assert.equal(sanitizePreviewImageUrl("data:image/jpeg;base64,AAAA"), undefined);
  assert.equal(sanitizePreviewImageUrl("javascript:alert(1)"), undefined);
  assert.equal(sanitizePreviewImageUrl("https://cdn.example.com/home.jpg"), "https://cdn.example.com/home.jpg");

  // Deduplicate and sanitize palette colors
  assert.deepEqual(
    sanitizePreviewPalette(["#4B57DB", "#4b57db", "transparent", "red; background:url(x)", "#0F172A"]),
    ["#4B57DB", "#0F172A"],
  );

  const canvas = {
    items: [
      {
        id: "ref-capture-2-pricing",
        kind: "reference",
        x: 2452,
        y: 146,
        width: 1440,
        height: 900,
        zIndex: 2,
        title: "/pricing",
        imageUrl: "https://cdn.example.com/pricing.jpg",
        referenceKind: "current-screen",
      },
      {
        id: "ref-capture-1-home",
        kind: "reference",
        x: 852,
        y: 146,
        width: 1440,
        height: 900,
        zIndex: 1,
        title: "/",
        imageUrl: "https://cdn.example.com/home.jpg",
        referenceKind: "current-screen",
      },
      {
        id: "artboard-capture-home",
        kind: "artboard",
        x: 5000,
        y: 146,
        width: 1440,
        height: 900,
        zIndex: 3,
        name: "/",
        captureSourceRoute: "/",
        pageTree: { style: { background: "#FFFFFF" }, children: [{ id: "n1" }] },
      },
      {
        id: "artboard-custom",
        kind: "artboard",
        x: 6600,
        y: 146,
        width: 1440,
        height: 900,
        zIndex: 4,
        name: "Exploration",
      },
      {
        id: "ref-inspo-1",
        kind: "reference",
        x: 100,
        y: 146,
        width: 180,
        height: 120,
        zIndex: 5,
        title: "Mood",
        imageUrl: "https://cdn.example.com/inspo.jpg",
        referenceKind: "inspiration",
      },
      {
        id: "code-1",
        kind: "code",
        x: 8200,
        y: 146,
        width: 800,
        height: 600,
        zIndex: 6,
      },
      {
        id: "frame-1",
        kind: "frame",
        x: 9200,
        y: 146,
        width: 400,
        height: 300,
        zIndex: 7,
        style: { background: "#111827" },
      },
    ],
  };

  // Works identically on JSON-encoded stored Convex canvas strings
  const summary = buildProjectPreviewSummary(encodeStoredCanvasState(canvas), {
    palette: ["#4B57DB", "#111827"],
    now: 123456,
  });
  assert.equal(summary.coverImageUrl, "https://cdn.example.com/home.jpg", "prefers captured '/' homepage over other routes");
  assert.deepEqual(summary.pages, [
    { route: "/", image: "https://cdn.example.com/home.jpg" },
    { route: "/pricing", image: "https://cdn.example.com/pricing.jpg" },
  ], "each page with its picture, the homepage first");
  assert.equal(summary.screenCount, 3, "2 captured screens + 1 uncaptured artboard (paired '/' artboard not double-counted)");
  assert.equal(summary.frameCount, 1);
  assert.equal(summary.refCount, 1, "only inspiration references count in refCount");
  assert.equal(summary.codeCount, 1);
  assert.deepEqual(summary.palette, ["#4B57DB", "#111827"]);
  assert.ok(summary.rects && summary.rects.some((r) => r.kind === "code"), "code items appear in compact minimap rects");

  // Inline data URLs are ignored and fall back to public inspiration URL
  const inlineOnly = buildProjectPreviewSummary({
    items: [
      { id: "ref-capture-1", kind: "reference", x: 0, y: 0, width: 1440, height: 900, title: "/", imageUrl: "data:image/jpeg;base64,AAA", referenceKind: "current-screen" },
      { id: "ref-inspo-2", kind: "reference", x: 0, y: 0, width: 180, height: 120, title: "Inspo", imageUrl: "https://cdn.example.com/inspo-only.jpg", referenceKind: "inspiration" },
    ],
  });
  assert.equal(inlineOnly.coverImageUrl, "https://cdn.example.com/inspo-only.jpg");
  assert.equal(inlineOnly.pages, undefined, "a picture that only this browser has stays out of the summary");

  // mergeStudioProjects carries Convex preview forward
  const merged = mergeStudioProjects(
    [],
    [
      {
        _id: "projects:1",
        slug: "litt-md",
        name: "Matter UI Gallery",
        color: "#4B57DB",
        createdAt: 1000,
        preview: summary,
      },
    ],
    true,
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.preview?.coverImageUrl, "https://cdn.example.com/home.jpg");
  assert.equal(merged[0]?.preview?.screenCount, 3);
}

async function checkNonAbortGhostCleanup() {
  values.clear();
  session.clear();
  maxBytes = null;
  full = false;

  const deletedIds: string[] = [];
  let mutationCount = 0;
  const mockConvex = {
    mutation: async (_fn: unknown, args: Record<string, unknown>) => {
      mutationCount += 1;
      if (mutationCount === 1) return "users:1"; // storeCurrent
      if (mutationCount === 2) return "projects:ghost-1"; // upsertBySlug
      if (mutationCount === 3) {
        // saveProjectRepoBootstrap fails with a non-abort server error
        throw new Error("TRANSIENT_BOOTSTRAP_ERROR");
      }
      // deleteProject cleanup
      if (typeof args.projectId === "string") deletedIds.push(args.projectId);
      return null;
    },
    query: async () => null,
  };

  const minimalAnalysis = {
    analyzerVersion: "test",
    suggestedName: "Ghost Repo",
    suggestedBrief: "Test",
    linkedRepo: { source: "github" as const, fullName: "acme/ghost", repoKey: "github.com/acme/ghost" },
    framework: "nextjs" as const,
    tailwindVersion: "4" as const,
    uiLibraries: [],
    fonts: [],
    routes: [],
    components: [],
    extractedCssVars: { light: {}, dark: {} },
    designTokens: {
      colors: { primary: "#111", secondary: "#222", accent: "#4B57DB", background: "#fff", surface: "#f5f5f5", text: "#111", muted: "#666" },
    },
    variableStore: { activeModeId: "light", modes: [{ id: "light", name: "Light" }], variables: [] },
    dtcg: {},
    tasteProfile: {},
    found: { colors: {}, fonts: [] },
    stats: { scannedFileCount: 1, cssVarCount: 0, routeCount: 0, componentCount: 0, hasDarkMode: false },
  };

  await assert.rejects(
    () => createProjectFromAnalysis(minimalAnalysis as never, { convex: mockConvex as never }),
    /TRANSIENT_BOOTSTRAP_ERROR/,
  );
  assert.deepEqual(deletedIds, ["projects:ghost-1"], "non-abort bootstrap failure deletes half-created Convex ghost project");
  assert.equal(getProjectById("ghost-repo"), null, "non-abort failure leaves no local ghost project");
}

async function checkPr183ReviewRegressions() {
  const { getFunctionName } = await import("convex/server");
  const { FakeConvex, installConvexAuthStub, seedOwner } = await import("./lib/fake-convex");
  const { extractExistingRepoProject } = await import("../lib/repo/create-project-from-analysis");
  installConvexAuthStub();
  const projectsMod = await import("../convex/projects");
  const ghReposMod = await import("../convex/githubRepos");

  const makeAnalysis = (name: string, fullName: string, rootPath?: string) => ({
    analyzerVersion: "test",
    suggestedName: name,
    suggestedBrief: "Test",
    linkedRepo: {
      source: "github" as const,
      fullName,
      repoKey: `github.com/${fullName.toLowerCase()}`,
      ...(rootPath ? { rootPath } : {}),
    },
    framework: "nextjs" as const,
    tailwindVersion: "4" as const,
    uiLibraries: [],
    fonts: [],
    routes: [],
    components: [],
    extractedCssVars: { light: {}, dark: {} },
    designTokens: {
      colors: { primary: "#111111", secondary: "#222222", accent: "#4B57DB", background: "#ffffff", surface: "#f5f5f5", text: "#111111", muted: "#666666" },
    },
    variableStore: { activeModeId: "light", modes: [{ id: "light", name: "Light" }], variables: [] },
    dtcg: {},
    tasteProfile: {},
    found: { colors: {}, fonts: [] },
    stats: { scannedFileCount: 1, cssVarCount: 0, routeCount: 0, componentCount: 0, hasDarkMode: false },
  });

  // Without cloud storage, any rejected write fails the import and leaves nothing behind that
  // would make the next attempt look like a duplicate.
  values.clear();
  session.clear();
  full = true;
  assert.equal(persistStarterCanvas(), null);
  full = false;
  const setItem = storage.setItem;
  for (const blocked of ["projects", "project-state:local-test", "canvas-v3:local-test"]) {
    storage.setItem = (key, value) => {
      if (key === `studio-os:${blocked}`) throw new DOMException("Full", "QuotaExceededError");
      setItem(key, value);
    };
    try {
      await assert.rejects(
        () => createProjectFromAnalysis(makeAnalysis("Local test", "acme/local") as never, { convex: null }),
        /free up browser storage/,
        `import succeeded without ${blocked}`,
      );
    } finally {
      storage.setItem = setItem;
    }
    assert.equal(getProjectById("local-test"), null);
    assert.deepEqual([...values.keys()].filter((key) => key.endsWith(":local-test")), []);
  }
  const retried = await createProjectFromAnalysis(makeAnalysis("Local test", "acme/local") as never, { convex: null });
  assert.equal(retried.projectId, "local-test");
  assert.ok(loadSavedUnifiedCanvas("local-test"));

  const makeSixScreens = () =>
    Array.from({ length: 6 }, (_, i) => ({
      id: `ref-capture-${i + 1}-s${i + 1}`,
      kind: "reference" as const,
      x: 852 + (i % 3) * 1600,
      y: 146 + Math.floor(i / 3) * 1060,
      width: 1440,
      height: 900,
      zIndex: i + 1,
      locked: false,
      title: i === 0 ? "/" : `/page-${i + 1}`,
      imageUrl: `https://cdn.example.com/screen-${i + 1}.jpg`,
      referenceKind: "current-screen" as const,
    }));

  const makeRealClient = (db: InstanceType<typeof FakeConvex>, ownerId: string, opts?: { failSaveCanvas?: boolean }) => {
    // Real Convex serializes mutations via OCC; model that per-mutation lock while keeping
    // outer async import steps (storeCurrent, capturedItems, loadCanvas) concurrent.
    let mutationQueue: Promise<unknown> = Promise.resolve();
    const runTx = <T,>(fn: () => Promise<T>): Promise<T> => {
      const next = mutationQueue.then(fn, fn);
      mutationQueue = next.then(() => undefined, () => undefined);
      return next;
    };
    return {
      mutation: async (ref: unknown, args: Record<string, unknown>) => {
        const fnName = getFunctionName(ref as never);
        if (fnName === "users:storeCurrent") return ownerId;
        if (fnName === "projects:upsertBySlug") return await runTx(() => db.run(projectsMod.upsertBySlug, args));
        if (fnName === "projects:deleteProject") return await runTx(() => db.run(projectsMod.deleteProject, args));
        if (fnName === "githubRepos:saveProjectRepoBootstrap") return await runTx(() => db.run(ghReposMod.saveProjectRepoBootstrap, args));
        if (fnName === "projects:saveCanvas") {
          if (opts?.failSaveCanvas) throw new Error("CLOUD_SAVE_FAILED");
          return await runTx(() => db.run(projectsMod.saveCanvas, args));
        }
        throw new Error(`Unexpected mutation: ${fnName}`);
      },
      query: async (ref: unknown, args: Record<string, unknown>) => {
        const fnName = getFunctionName(ref as never);
        if (fnName === "projects:loadCanvas") return await db.run(projectsMod.loadCanvas, args);
        if (fnName === "projects:getBySlug") return await db.run(projectsMod.getBySlug, args);
        if (fnName === "projects:findByLinkedRepo") return await db.run(projectsMod.findByLinkedRepo, args);
        throw new Error(`Unexpected query: ${fnName}`);
      },
    };
  };

  // A published project still opens from Convex if the browser cannot store
  // its card. Even if the pictures fit, nobody can identify their owner here.
  for (const blocked of ["project list", "all writes", "site data"]) {
    values.clear();
    session.clear();
    const db = new FakeConvex();
    const owner = seedOwner(db, "uncached-owner");
    db.as(owner.userId);
    storage.setItem = (key, value) => {
      if (blocked === "site data") throw new DOMException("Blocked", "SecurityError");
      if (blocked === "all writes" || key === "studio-os:projects") throw new DOMException("Full", "QuotaExceededError");
      setItem(key, value);
    };
    try {
      let published: string | undefined;
      const { projectId } = await createProjectFromAnalysis(makeAnalysis("Private", "acme/private") as never, {
        convex: makeRealClient(db, owner.userId) as never,
        references: makeSixScreens(),
        onPublished: id => { published = id; },
      });
      assert.equal(projectId, "private");
      const card = await db.run<{ _id: string }>(projectsMod.getBySlug, { slug: projectId });
      assert.equal(card._id, published, `Published project opens with blocked ${blocked}`);
      const doc = await db.run<{ state: string }>(projectsMod.loadCanvas, { projectId: card._id });
      const canvas = decodeStoredCanvasState(doc.state) as { items: { id: string }[] };
      assert.deepEqual(canvas.items.map(item => item.id), makeSixScreens().map(item => item.id));
      assert.equal(getProjectById(projectId), null);
      assert.equal(loadSavedUnifiedCanvas(projectId)?.items.length ?? 0, 0, "No private pictures without a card");
      assert.equal(storage.getItem(`studio-os:references:${projectId}`), null, "No unbound copy in legacy references");
    } finally {
      storage.setItem = setItem;
    }
  }

  // 1. Critical: stale localStorage canvas under a reused slug must NEVER skip uploading all 6 screenshots.
  {
    values.clear();
    session.clear();
    const db = new FakeConvex();
    const owner = seedOwner(db, "stale-cache-owner");
    db.as(owner.userId);
    const staleCanvas = createEmptyCanvas();
    staleCanvas.items = [{ id: "stale-orphan", kind: "frame", name: "Stale", x: 0, y: 0, width: 100, height: 100, zIndex: 1, locked: false, style: {}, children: [] }];
    saveUnifiedCanvas("stale-app", staleCanvas, { touchSyncMeta: false });
    saveCanvasSyncMetadata("stale-app", { source: "remote", revision: 1, savedAt: Date.now() });
    assert.ok(loadSavedUnifiedCanvas("stale-app"), "precondition: stale browser cache exists for slug");

    let uploadCalls = 0;
    const { projectId } = await createProjectFromAnalysis(makeAnalysis("Stale App", "acme/stale-app") as never, {
      convex: makeRealClient(db, owner.userId) as never,
      failIfRepoExists: true,
      capturedItems: async () => {
        uploadCalls += 1;
        return { references: makeSixScreens(), artboards: [] };
      },
    });
    assert.equal(projectId, "stale-app", "a confirmed cloud cache can reuse the original slug");
    assert.equal(uploadCalls, 1, "stale browser cache must not skip capturedItems upload");
    const list = (await db.run<Array<{ _id: string; slug: string; preview?: { screenCount: number; coverImageUrl?: string } }>>(projectsMod.listMine, {}))
      .filter((p) => p._id !== owner.projectId);
    assert.equal(list.length, 1);
    assert.equal(list[0]?.slug, projectId);
    assert.equal(list[0]?.preview?.screenCount, 6, "all 6 uploaded screens reach Convex and populate preview");
    assert.equal(list[0]?.preview?.coverImageUrl, "https://cdn.example.com/screen-1.jpg");
    assert.equal(
      loadSavedUnifiedCanvas(projectId)?.items.some((i) => i.id === "stale-orphan"),
      false,
      "stale orphan item is purged from local cache",
    );
  }

  // An unlisted draft must survive both a successful import and failed-import cleanup.
  for (const failSaveCanvas of [false, true]) {
    values.clear();
    session.clear();
    const db = new FakeConvex();
    const owner = seedOwner(db, "draft-owner");
    db.as(owner.userId);
    const draft = createEmptyCanvas();
    draft.items = [board("offline-edit", "desktop")];
    assert.ok(saveUnifiedCanvas("portfolio", draft));
    const sync = loadCanvasSyncMetadata("portfolio");
    assert.equal(sync?.source, "local");
    // A second canvas has no sync metadata at all. Preserve it too.
    assert.ok(saveUnifiedCanvas("portfolio-2", draft, { touchSyncMeta: false }));
    const attempt = createProjectFromAnalysis(makeAnalysis("Portfolio", "acme/portfolio") as never, {
      convex: makeRealClient(db, owner.userId, { failSaveCanvas }) as never,
      failIfRepoExists: true,
      capturedItems: async () => ({ references: makeSixScreens(), artboards: [] }),
    });
    if (failSaveCanvas) {
      await assert.rejects(attempt, /CLOUD_SAVE_FAILED/);
      assert.equal(getProjectById("portfolio-3"), null);
    } else {
      const { projectId } = await attempt;
      assert.equal(projectId, "portfolio-3");
      assert.equal(loadSavedUnifiedCanvas(projectId)?.items.length, 6);
    }
    assert.equal(loadSavedUnifiedCanvas("portfolio")?.items[0]?.id, "offline-edit");
    assert.deepEqual(loadCanvasSyncMetadata("portfolio"), sync);
    assert.equal(loadSavedUnifiedCanvas("portfolio-2")?.items[0]?.id, "offline-edit");
  }

  // 2. Critical: a failed cloud canvas save must fail the import and delete the half-created project.
  {
    values.clear();
    session.clear();
    const db = new FakeConvex();
    const owner = seedOwner(db, "cloud-save-fail-owner");
    db.as(owner.userId);

    await assert.rejects(
      () =>
        createProjectFromAnalysis(makeAnalysis("Broken Save", "acme/broken-save") as never, {
          convex: makeRealClient(db, owner.userId, { failSaveCanvas: true }) as never,
          failIfRepoExists: true,
          capturedItems: async () => ({ references: makeSixScreens(), artboards: [] }),
        }),
      /CLOUD_SAVE_FAILED/,
      "failed cloud canvas save rejects instead of reporting success",
    );
    const list = (await db.run<Array<{ _id: string; slug: string }>>(projectsMod.listMine, {}))
      .filter((p) => p._id !== owner.projectId);
    assert.equal(list.length, 0, "failed cloud canvas save cleans up half-created Convex project");
    assert.equal(getProjectById("broken-save"), null, "failed cloud canvas save cleans up local project");
  }

  // 3. High: two simultaneous imports of the same repo + rootPath cannot both create projects.
  {
    values.clear();
    session.clear();
    const db = new FakeConvex();
    const owner = seedOwner(db, "race-owner");
    db.as(owner.userId);
    const client = makeRealClient(db, owner.userId);
    const analysis = makeAnalysis("Hypher Web", "acme/hypher", "hypher-web");

    const results = await Promise.allSettled([
      createProjectFromAnalysis(analysis as never, {
        convex: client as never,
        failIfRepoExists: true,
        capturedItems: async () => ({ references: makeSixScreens(), artboards: [] }),
      }),
      createProjectFromAnalysis(analysis as never, {
        convex: client as never,
        failIfRepoExists: true,
        capturedItems: async () => ({ references: makeSixScreens(), artboards: [] }),
      }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    assert.equal(fulfilled.length, 1, "exactly one simultaneous import succeeds");
    assert.equal(rejected.length, 1, "concurrent duplicate import is rejected atomically");
    const conflict = extractExistingRepoProject(rejected[0]!.reason);
    assert.ok(conflict && conflict.slug === "hypher-web", "conflict surfaces the winning project slug");
    const list = (await db.run<Array<{ _id: string; slug: string }>>(projectsMod.listMine, {}))
      .filter((p) => p._id !== owner.projectId);
    assert.equal(list.length, 1, "only one project exists after simultaneous imports");

    // Different monorepo subfolder succeeds cleanly, and explicit allowDuplicate (failIfRepoExists: false) works.
    await createProjectFromAnalysis(makeAnalysis("Hypher Chrome", "acme/hypher", "extensions/chrome") as never, {
      convex: client as never,
      failIfRepoExists: true,
    });
    await createProjectFromAnalysis(analysis as never, {
      convex: client as never,
      failIfRepoExists: false,
    });
    const listAfter = (await db.run<Array<{ _id: string; slug: string }>>(projectsMod.listMine, {}))
      .filter((p) => p._id !== owner.projectId);
    assert.equal(listAfter.length, 3, "distinct monorepo rootPath and explicit new-copy imports are still allowed");
  }

  // 4. High: re-syncing a legacy 6-screen project before visiting Home must preserve all 6 screens in preview.
  {
    values.clear();
    session.clear();
    const db = new FakeConvex();
    const owner = seedOwner(db, "legacy-resync-owner");
    db.as(owner.userId);

    const legacyProjectId = await db.run<string>(projectsMod.upsertBySlug, {
      slug: "legacy-six",
      name: "Legacy Six",
      linkedRepo: { source: "github", fullName: "acme/legacy-six", repoKey: "github.com/acme/legacy-six" },
      linkedRepoKey: "github.com/acme/legacy-six",
    });
    // Seed a legacy 6-screen canvasDocuments row while project.preview is still undefined (user never visited /home).
    const sixCanvas = { ...createEmptyCanvas(), items: makeSixScreens() };
    db.insertRaw("canvasDocuments", {
      ownerId: owner.userId,
      projectId: legacyProjectId,
      schemaVersion: 4,
      documentVersion: 1,
      revision: 1,
      state: encodeStoredCanvasState(sixCanvas),
      status: "active",
      lastSavedAt: db.now(),
      createdAt: db.now(),
      updatedAt: db.now(),
    });

    // Re-sync runs saveProjectRepoBootstrap before Home ever runs ensureProjectPreview.
    const analysis = makeAnalysis("Legacy Six", "acme/legacy-six");
    await db.run(ghReposMod.saveProjectRepoBootstrap, {
      projectId: legacyProjectId,
      linkedRepo: analysis.linkedRepo,
      analysis: {
        analyzerVersion: analysis.analyzerVersion,
        framework: analysis.framework,
        tailwindVersion: analysis.tailwindVersion,
        fonts: analysis.fonts,
        routes: analysis.routes,
        components: analysis.components,
        extractedCssVars: analysis.extractedCssVars,
        designTokens: analysis.designTokens,
        variableStore: analysis.variableStore,
        dtcg: JSON.stringify(analysis.dtcg),
        tasteProfile: analysis.tasteProfile,
        summary: { stats: analysis.stats },
      },
    });

    const list = await db.run<Array<{ _id: string; preview?: { screenCount: number; coverImageUrl?: string; palette?: string[] } }>>(projectsMod.listMine, {});
    const after = list.find((p) => p._id === legacyProjectId);
    assert.equal(after?.preview?.screenCount, 6, "Re-syncing before visiting Home preserves all 6 screens in preview");
    assert.equal(after?.preview?.coverImageUrl, "https://cdn.example.com/screen-1.jpg", "Re-sync derives coverImageUrl from existing canvas");
    assert.ok(after?.preview?.palette?.includes("#4B57DB"), "Re-sync also attaches repo palette");
  }
}

// The proof runs in a dedicated Node process. Use a disposable browser store.
Object.defineProperties(globalThis, {
  window: { value: {
    localStorage: storage,
    sessionStorage: {
      getItem: (key: string) => session.get(key) ?? null,
      setItem: (key: string, value: string) => session.set(key, value),
      removeItem: (key: string) => session.delete(key),
    },
    dispatchEvent: () => true,
  } },
  localStorage: { value: storage },
});
checkScreenSets();
checkGuestCanvasMigration();
checkLegacyPairAndDeletion();
checkDemoIsolation();
checkOnlyCopiesAreRemoved();
checkFailedStateWriteKeepsDesignSettings();
checkQuotaEvictionAndCloudFallback();
checkProjectPreviewSummaryAndMerge();
void checkNonAbortGhostCleanup()
  .then(() => checkPr183ReviewRegressions())
  .then(() => {
    console.log("proof:project-storage passed");
  });
