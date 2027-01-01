import { captureRoutes, savedPageFor } from "../lib/editor/cloud/pages";
import { ownerDraft } from "../lib/editor/cloud/draft";
import { newDoc, NO_LOOK } from "../lib/editor/document";
import { takeEdit, matchesCanvas, visitTo, returnScreen } from "../app/cloud/editor/visit";
import assert from "node:assert/strict";
import { test } from "node:test";
import { importNotice } from "../lib/repo/setup-requests";
import { REPO_ROUTE_SUMMARY_LIMIT } from "../lib/repo/repo-types";

const connected = { source: "github" as const, fullName: "person/example", installationId: 1 };
const app = { framework: "vite-react" as const, linkedRepo: connected };
const home = { path: "/", status: "captured" as const };
test("an import explains which apps can be edited before leaving setup", () => {
  assert.match(importNotice({ ...app, framework: "astro" }, [home]), /Next.js.*Vite/);
  assert.match(importNotice({ ...app, linkedRepo: { ...connected, installationId: undefined } }, [home]), /connect.*GitHub/i);
  assert.match(importNotice({ ...app, linkedRepo: { ...connected, source: "folder-upload" } }, [home]), /folder/i);
  assert.equal(importNotice(app, [home]), "");
});
test("private pages and missing pictures are distinct from an unsupported app", () => {
  assert.match(importNotice(app, [home, { path: "/checkout", status: "failed", reason: "login_wall" }]), /signed out.*checkout/i);
  assert.match(importNotice(app, [home, { path: "/prices", status: "failed", reason: "timeout" }]), /prices.*time/i);
  assert.match(importNotice(app, []), /picture.*Edit/i);
});

test("a plain or reloaded link never inherits a stale click from this tab", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  try {
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
      getItem: () => JSON.stringify(["project", "/checkout"]), removeItem() {},
    } });
    assert.equal(takeEdit("project", "/checkout"), false);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "sessionStorage", descriptor);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});

test("Back cannot revive a durable journal another tab recovered and undid", async () => {
  const values = () => Object.create({
    getItem(this: Record<string, string>, name: string) { return this[name] ?? null; },
    setItem(this: Record<string, string>, name: string, value: string) { this[name] = value; },
    removeItem(this: Record<string, string>, name: string) { delete this[name]; },
  });
  const a = values(), b = values(), durable = values();
  const keys = ["navigator", "localStorage", "sessionStorage"];
  const before = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  const install = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, value });
  try {
    install("navigator", { locks: { request: (_: string, _options: object, callback: (lock: object) => unknown) => Promise.resolve(callback({})) } });
    install("localStorage", durable);
    const original = newDoc({ repo: null, root: "", commit: null, files: { "App.jsx": "a" }, entry: { file: "App.jsx", name: "default" }, look: NO_LOOK },
      { title: { tag: "h1", name: "Title", parent: null, file: "App.jsx", line: 1 } });
    const mine = structuredClone(original);
    mine.variants[0].edits.title = { style: { fontSize: 41 } };
    const open = async (session: Storage) => {
      install("sessionStorage", session);
      const controller = new AbortController();
      const host = ownerDraft("owner", "project", "design", () => {});
      await host.reserve(controller.signal);
      return { host, close: () => controller.abort() };
    };
    const first = await open(a);
    first.host.save(original, mine);
    first.close();
    const second = await open(b);
    assert.deepEqual(second.host.restore(original), mine);
    second.host.save(mine, mine);
    second.host.save(original, original);
    second.close();
    assert.equal(Object.keys(durable).length, 0);
    const returned = await open(a);
    assert.deepEqual(returned.host.restore(original), original);
    returned.close();

    // A failed durable write still has a session-only backup. Acknowledging
    // the edit must also clear that fallback even if the last write failed.
    const unavailable = values();
    Object.defineProperty(unavailable, "setItem", { value() { throw new Error("Quota exceeded"); } });
    install("localStorage", unavailable);
    const offline = await open(a);
    offline.host.save(original, mine);
    offline.close();
    const restored = await open(a);
    assert.deepEqual(restored.host.restore(original), mine);
    restored.host.save(mine, original);
    restored.host.save(original, original);
    restored.close();
    const clean = await open(a);
    assert.deepEqual(clean.host.restore(original), original);
    clean.close();
    const stuck = await open(a);
    stuck.host.save(original, mine);
    stuck.host.save(mine, mine);
    stuck.close();
    const again = await open(a);
    assert.deepEqual(again.host.restore(original), original);
    again.close();
  } finally {
    keys.forEach((key, index) => {
      const descriptor = before[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
});

test("a restored overlay belongs to both the selected canvas and the connected project", () => {
  const valid = "projectId=owner&canvas=shop&route=%2F";
  assert(matchesCanvas(valid, "shop", "owner"));
  assert(!matchesCanvas(valid, "shop", undefined));
  assert(!matchesCanvas(valid, "shop", "someoneElse"));
  assert(!matchesCanvas(valid, "otherShop", "owner"));
  assert(!matchesCanvas(valid + "&projectId=someoneElse", "shop", "owner"));
});

test("Back from another page waits for a screen belonging to that route", () => {
  const screens = [{ id: "static", path: "/orders/new" }, { id: "detail", path: "/orders/42" }];
  const routes = ["/orders/new", "/orders/[id]"];
  const origin = { projectId: "owner", canvas: "shop", item: "static" };
  const change = visitTo(origin, "/orders/[id]");
  assert.equal(returnScreen(origin, screens, routes), "static");
  assert.equal(returnScreen(change, [], routes), undefined);
  assert.equal(returnScreen(change, screens, routes), "detail");
  assert.equal(returnScreen(change, screens.slice(0, 1), routes), undefined);
  assert.equal(returnScreen(change, [...screens, { id: "other", path: "/orders/99" }], routes), undefined);
  assert.equal(returnScreen(visitTo(change, "/orders/new"), screens, routes), "static");
});

test("Back never guesses a different capture from a capped route summary", () => {
  const screens = [{ id: "static", path: "/orders/new" }];
  const origin = { projectId: "owner", canvas: "shop", item: "static" };
  const detail = "/orders/[id]";
  const routes = [...Array.from({ length: REPO_ROUTE_SUMMARY_LIMIT - 1 }, (_, i) => "/a" + i), detail];
  assert.equal(returnScreen(visitTo(origin, detail), screens, routes), undefined);
  assert.equal(returnScreen(origin, screens, routes), "static");
  assert.equal(returnScreen(visitTo(origin, "/orders/new"), screens, routes), "static");
  assert.equal(returnScreen(visitTo(origin, detail), [{ id: "detail", path: "/orders/42" }], [detail]), "detail");
});

test("a truncated repository tree cannot match a capture to a dynamic page, even below the route limit", () => {
  const detail = { route: "/orders/[id]" };
  const fixed = { route: "/orders/new" };
  const screens = [{ id: "static", path: fixed.route }];
  const change = { projectId: "shop", screen: detail.route };
  const routes = [{ path: detail.route }];
  const partial = captureRoutes({ routes, summary: { treeTruncated: true } });
  assert.ok(partial, "The repository has finished loading");
  assert.equal(savedPageFor([detail], fixed.route, partial), undefined);
  assert.equal(returnScreen(change, screens, partial), undefined);
  assert.equal(savedPageFor([fixed], fixed.route, partial), fixed);
  assert.equal(returnScreen({ ...change, screen: fixed.route }, screens, partial), "static");
  const complete = captureRoutes({ routes, summary: {} });
  assert.ok(complete);
  assert.equal(savedPageFor([detail], "/orders/42", complete), detail);
  assert.equal(returnScreen(change, [{ id: "detail", path: "/orders/42" }], complete), "detail");
  assert.equal(captureRoutes(undefined), undefined, "Wait for route discovery");
});

test("a save to a removed version keeps the unsaved value visible after reload", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const storage = new Map<string, string>();
  try {
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    } });
    const server = newDoc({ repo: null, root: "", commit: null, files: { "App.jsx": "a" }, entry: { file: "App.jsx", name: "default" }, look: NO_LOOK },
      { title: { tag: "h1", name: "Title", parent: null, file: "App.jsx", line: 1 } });
    const base = structuredClone(server);
    base.variants.push({ ...base.variants[0], id: "b", name: "Version B", edits: {} });
    base.active = "b";
    const mine = structuredClone(base);
    mine.variants[1].edits.title = { style: { fontSize: 41 } };
    let backup = "";
    const draft = () => ownerDraft("owner", "project", "design", warning => { backup = warning?.pending ?? ""; });
    draft().save(base, mine, 1, mine);
    assert.deepEqual(draft().restore(server, 1), server, "No edit reaches version A");
    assert.match(backup, /41/, "The owner can still recover their unsaved value");
    assert.equal(storage.size, 1);
    assert.match([...storage.values()][0], /41/);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "sessionStorage", descriptor);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});


test("a saved dynamic page cannot cover a different static screen", () => {
  const saved = [{ route: "/orders/[id]", designId: "order-detail" }];
  const routes = ["/orders/new", "/orders/[id]"];
  assert.equal(savedPageFor(saved, "/orders/new", routes), undefined);
  assert.equal(savedPageFor(saved, "/orders/new", undefined), undefined, "Wait for route discovery");
  assert.equal(savedPageFor(saved, "/orders/42", routes), saved[0]);
  assert.equal(savedPageFor([{ route: "/orders/new" }], "/orders/new")?.route, "/orders/new");
  const change = { projectId: "shop", screen: "/orders/[id]" };
  assert.equal(returnScreen(change, [{ id: "static", path: "/orders/new" }], []), undefined);
});
