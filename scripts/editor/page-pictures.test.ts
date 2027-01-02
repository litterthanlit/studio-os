import assert from "node:assert/strict";
import { test } from "node:test";
import { canvasReducer, createInitialReducerState, type CanvasAction } from "../../lib/canvas/canvas-reducer";
import { createEmptyCanvas, type CanvasItem, type ReferenceItem } from "../../lib/canvas/unified-canvas-state";
import { screenRoute } from "../../lib/cloud/canvas";
import { MOST_PAGES } from "../../lib/repo/capture-paths";
import type { PageLink } from "../../lib/editor/page/protocol";
import { linkedPages, ownPictures, placePages, takenOff, wantedPictures, type OpenPage } from "../../lib/repo/page-pictures";
import { buildCaptureReferences, SCREEN_GAP, SCREEN_HEIGHT, SCREEN_WIDTH, SCREEN_X, SCREEN_Y } from "../../lib/repo/setup-steps";

const picture = (path: string, hash = path) => ({ path, imageUrl: "https://files.test/" + hash, storageId: "s-" + hash, contentHash: hash, width: 2048, height: 1280 });
const home: OpenPage = { projectId: "p1", designId: "d1", route: "/", commit: "aaa", others: ["/orders", "/settings", "/team"] };
const none: ReadonlySet<string> = new Set();
const column = (n: number) => SCREEN_X + n * (SCREEN_WIDTH + SCREEN_GAP), row = (n: number) => SCREEN_Y + n * (SCREEN_HEIGHT + SCREEN_GAP);
const places = (items: CanvasItem[]) => items.map(it => [screenRoute(it), it.x, it.y]);

const links = (place: PageLink["in"], ...routes: string[]) => routes.map((to): PageLink => ({ to, in: place }));

test("an app's pages are the ones in its navigation, then one of each kind that the page mentions", () => {
  assert.deepEqual(linkedPages([
    ...links("nav", "/", "/orders", "/settings/team", "/settings/billing"),
    ...links("main", "/orders/1", "/orders/2", "/reports/sales", "/login", "/files/plan.pdf"),
    ...links("nav", "/orders/3", "/orders/4"), ...links("footer", "/about"),
  ]), ["/", "/orders", "/settings/team", "/settings/billing", "/orders/1", "/reports/sales", "/about"]);
  assert.deepEqual(linkedPages([]), ["/"]);
  const many = linkedPages(links("nav", ...Array.from({ length: 40 }, (_, i) => "/page-" + i)));
  assert.deepEqual([many.length, many.at(-1)], [MOST_PAGES, "/page-7"]);
});

test("pages that were there stay where they are when another page has links to more", () => {
  const known = linkedPages(links("nav", "/orders", "/team"));
  assert.deepEqual(linkedPages(links("nav", "/dashboard", "/team"), known), ["/", "/orders", "/team", "/dashboard"]);
});

test("an empty canvas wants the open page first, and gets its pages three to a row", () => {
  assert.deepEqual(wantedPictures([], home, none), ["/", "/orders", "/settings", "/team"]);
  const items = placePages(placePages([], ["/", "/orders", "/settings"].map(it => picture(it)), "aaa"), [picture("/team")], "aaa");
  assert.deepEqual(places(items), [["/", column(0), row(0)], ["/orders", column(1), row(0)], ["/settings", column(2), row(0)], ["/team", column(0), row(1)]]);
  assert.equal(new Set(items.map(it => it.id)).size, 4);
  assert.deepEqual(wantedPictures(items, home, none), []);
});

test("newer code gives the open page a new picture where the old one stands, and leaves the others for when they are opened", () => {
  const items = placePages([], ["/", "/orders"].map(it => picture(it)), "aaa").map(it => ({
    ...it, x: it.x + 5, annotation: "Calmer", roles: ["layout"], extracted: { colors: ["#fff"], fonts: [], tags: [] },
  }) as ReferenceItem);
  const moved = { ...home, commit: "bbb", others: ["/orders"] };
  assert.deepEqual(wantedPictures(items, moved, none), ["/"]);
  const next = placePages(items, [picture("/", "new")], "bbb") as ReferenceItem[];
  assert.equal(next.length, 2);
  assert.deepEqual([next[0].id, next[0].x, next[0].annotation, next[0].roles], [items[0].id, items[0].x, "Calmer", ["layout"]]);
  assert.deepEqual([next[0].imageUrl, next[0].extracted], ["https://files.test/new", undefined], "What was read from the old picture goes with it");
  assert.equal(next[1], items[1]);
  assert.deepEqual(wantedPictures(next, moved, none), []);
  assert.deepEqual(wantedPictures(next, { ...moved, route: "/orders", others: ["/"] }, none), ["/orders"]);
});

test("pictures of the public site stay, and new ones stand clear of everything", () => {
  const site = buildCaptureReferences([picture("/"), picture("/orders")], "https://shop.test");
  assert.deepEqual(wantedPictures(site, home, none), ["/settings", "/team"]);
  const note = { id: "n", kind: "note", x: column(2) + 200, y: row(0) + 300, width: 200, height: 200, zIndex: 9, locked: false, text: "Mine" } as CanvasItem;
  const next = placePages([...site, note], [picture("/settings"), picture("/team")], "aaa");
  assert.deepEqual(next.slice(0, 3), [...site, note]);
  assert.deepEqual(places(next).slice(3), [["/settings", column(0), row(1)], ["/team", column(1), row(1)]]);
});

test("a picture they removed stays away until they open that page", () => {
  const placed = new Set(["/", "/orders", "/settings", "/team"]);
  assert.deepEqual(wantedPictures([], home, placed), ["/"]);
});

test("what they take off the canvas stays off it until they open that page again", () => {
  const asked = new Map([["/", "b1"], ["/orders", "b1"]]);
  const start = takenOff({ on: [], off: [], asked }, ["/", "/orders"], home);
  assert.deepEqual(start.off, []);
  const removed = takenOff(start, ["/orders"], home);
  assert.deepEqual(removed.off, ["/"]);
  assert.deepEqual(takenOff(removed, ["/", "/orders"], home).off, [], "Undo brings it back");
  const elsewhere = takenOff(removed, ["/orders"], { ...home, route: "/orders" });
  assert.deepEqual([elsewhere.off, elsewhere.asked], [["/"], asked], "Another page says nothing about this one");
  const back = takenOff(elsewhere, ["/orders"], { ...home });
  assert.deepEqual([back.off, [...back.asked.keys()]], [[], ["/orders"]], "Opened again, it gets a new picture from the same build");
});

test("two addresses of one page have one picture between them, and the open page always has its own", () => {
  const shot = (route: string, at = route) => ({ path: at, ...(at === route ? {} : { requestedPath: route }), ok: true as const, jpegBase64: "", width: 2048, height: 1280 });
  const seen = new Map<string, string>();
  const first = ownPictures([shot("/", "/dashboard"), shot("/orders"), { path: "/team", ok: false, reason: "timeout" }], "/", seen);
  assert.deepEqual([first.own.map(it => it.path), first.same], [["/", "/orders"], {}]);
  const next = ownPictures([shot("/dashboard"), shot("/settings", "/settings/team"), shot("/settings/team")], "/", seen);
  assert.deepEqual([next.own.map(it => it.path), next.same], [["/settings"], { "/dashboard": "/", "/settings/team": "/settings" }]);
  assert.deepEqual(ownPictures([shot("/dashboard")], "/dashboard", seen).own.map(it => it.path), ["/dashboard"]);
  assert.deepEqual(ownPictures([shot("/orders")], "/", seen).own.map(it => it.path), ["/orders"], "A page with newer code gets a new picture");
});

test("an app with many pages gets as many as fit one look", () => {
  const others = Array.from({ length: 30 }, (_, i) => "/page-" + i);
  const wanted = wantedPictures([], { ...home, others }, none);
  assert.equal(wanted.length, MOST_PAGES);
  const items = placePages([], wanted.slice(0, 8).map(it => picture(it)), "aaa");
  assert.deepEqual(wantedPictures(items, { ...home, others }, none), [wanted[8]]);
  const full = placePages(items, [picture(wanted[8])], "aaa");
  assert.deepEqual(wantedPictures(full, { ...home, route: "/late", others }, none), ["/late"], "The page they open always has its place");
});

test("Undo goes back over their own steps and never takes the pictures with it", () => {
  const note = { id: "n", kind: "note", x: 0, y: 0, width: 200, height: 200, zIndex: 1, locked: false, text: "Mine" } as CanvasItem;
  let state = createInitialReducerState({ ...createEmptyCanvas(), items: [note] });
  const at = () => state.items.map(it => [it.kind === "note" ? "note" : screenRoute(it), it.x]);
  state = canvasReducer(state, { type: "PUSH_HISTORY", description: "Moved" });
  state = canvasReducer(state, { type: "MOVE_ITEM", itemId: "n", x: 50, y: 0 });
  state = canvasReducer(state, { type: "PLACE_PAGES", pictures: [picture("/")], commit: "aaa" });
  state = canvasReducer(state, { type: "UNDO" });
  assert.deepEqual(at(), [["note", 0], ["/", column(0)]]);
  state = canvasReducer(state, { type: "PLACE_PAGES", pictures: [picture("/orders")], commit: "aaa" });
  state = canvasReducer(state, { type: "REDO" });
  assert.deepEqual(at(), [["note", 50], ["/", column(0)], ["/orders", column(1)]]);
});

test("pictures that come while a change waits for a yes or no decide nothing", () => {
  const note = { id: "n", kind: "note", x: 0, y: 0, width: 200, height: 200, zIndex: 1, locked: false, text: "Mine" } as CanvasItem;
  const come: CanvasAction = { type: "PLACE_PAGES", pictures: [picture("/")], commit: "aaa" };
  const on = ({ items }: { items: CanvasItem[] }) => items.map(it => it.kind === "note" ? it.text : screenRoute(it));
  const start = createInitialReducerState({ ...createEmptyCanvas(), items: [note] });

  const asked = canvasReducer(start, { type: "START_AI_PREVIEW", prompt: "Shorter", nodeId: "n" });
  const shown = canvasReducer({ ...asked, items: [{ ...note, text: "Theirs" } as CanvasItem] }, come);
  assert.deepEqual([!!shown.aiPreview, on(shown)], [true, ["Theirs", "/"]]);
  assert.deepEqual(on(canvasReducer(shown, { type: "RESTORE_AI_PREVIEW" })), ["Mine", "/"]);
  assert.deepEqual(on(canvasReducer(shown, { type: "ACCEPT_AI_PREVIEW" })), ["Theirs", "/"]);

  const tree = { id: "m", type: "frame" as const, name: "Card", style: {} };
  const master = { id: "card", name: "Card", category: "cards" as const, source: "user" as const, version: 1, createdAt: "", updatedAt: "", tree };
  const editing = canvasReducer(canvasReducer({ ...start, components: [master] }, { type: "ENTER_MASTER_EDIT", masterId: "card" }), come);
  assert.deepEqual([!!editing.masterEditSession, on(editing)], [true, ["Mine", "/"]]);
  assert.deepEqual(on(canvasReducer(editing, { type: "CANCEL_MASTER_EDIT" })), ["Mine", "/"]);
});
