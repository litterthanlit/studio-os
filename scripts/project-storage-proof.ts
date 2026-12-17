/** Regression checks for project-local canvas migrations and deletion. */
import assert from "node:assert/strict";
import { getNodeTree } from "../lib/canvas/canvas-item-conversion";
import { loadCanvasSyncMetadata } from "../lib/canvas/canvas-persistence";
import { migrateToSingleArtboard } from "../lib/canvas/migrate-responsive";
import { hydrateStarterCanvas, STARTER_CANVAS_PROJECT_ID } from "../lib/canvas/starter-canvas";
import { hydrateSampleProjectCanvas, SAMPLE_PROJECT_ID } from "../lib/canvas/sample-project";
import {
  createEmptyCanvas,
  loadSavedUnifiedCanvas,
  loadUnifiedCanvas,
  saveUnifiedCanvas,
  type ArtboardItem,
} from "../lib/canvas/unified-canvas-state";
import { deleteProject, saveProject, uniqueProjectSlug } from "../lib/project-store";

const values = new Map<string, string>();
const session = new Map<string, string>();
let full = false;
const storage: Storage = {
  clear: () => values.clear(),
  get length() { return values.size; },
  key: (i) => [...values.keys()][i] ?? null,
  removeItem: (key) => values.delete(key),
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => {
    if (full) throw new Error("QuotaExceededError");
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
checkLegacyPairAndDeletion();
checkDemoIsolation();
console.log("proof:project-storage passed");
