/**
 * Proof gate — three-way merge of a DesignNode tree by node id and item-level
 * integration (plan 021).
 *
 * Run: npm run proof:node-merge
 */
import assert from "node:assert/strict";
import { stableSerialize } from "../lib/canvas/canvas-content-hash";
import {
  describeMergeConflicts,
  mergeCanvasItems,
  mergeItemContents,
  type CanvasMergeConflict,
} from "../lib/canvas/canvas-merge";
import type { DesignNode } from "../lib/canvas/design-node";
import type { PageNode } from "../lib/canvas/compose";
import type { ArtboardItem, CanvasItem, FrameItem, NoteItem } from "../lib/canvas/unified-canvas-state";
import { flattenTree } from "../lib/sync/node-map";
import { mergeNodeTrees } from "../lib/sync/node-merge";

// ─── Helpers ────────────────────────────────────────────────────────────────

const frame = (id: string, children: DesignNode[] = [], style: Record<string, unknown> = {}) =>
  ({ id, type: "frame", name: id, style, children }) as DesignNode;

const text = (id: string, value: string, style: Record<string, unknown> = {}) =>
  ({ id, type: "text", name: id, style, content: { text: value } }) as DesignNode;

const base = frame("root", [
  frame("hero", [text("h1", "Hello", { fontSize: 48, color: "#111" }), text("sub", "Sub")], {
    padding: 24,
    background: "#fff",
  }),
  frame("features", [text("f1", "One"), text("f2", "Two"), text("f3", "Three")]),
  frame("footer", [text("legal", "Legal")]),
]);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function find(tree: DesignNode, id: string): DesignNode | null {
  if (tree.id === id) return tree;
  for (const child of tree.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function edit(tree: DesignNode, id: string, fn: (node: DesignNode) => void): DesignNode {
  const copy = clone(tree);
  const target = find(copy, id);
  assert.ok(target, `node "${id}" not found in tree`);
  fn(target);
  return copy;
}

function childIds(tree: DesignNode, id: string): string[] {
  const node = find(tree, id);
  assert.ok(node, `node "${id}" not found`);
  return (node.children ?? []).map((c) => c.id);
}

function countNodes(tree: DesignNode): number {
  return 1 + (tree.children ?? []).reduce((sum, c) => sum + countNodes(c), 0);
}

/** Merge wrapper that also asserts inputs are never mutated. */
function mergeChecked(b: DesignNode, l: DesignNode, r: DesignNode) {
  const before = [stableSerialize(b), stableSerialize(l), stableSerialize(r)];
  const result = mergeNodeTrees({ base: b, local: l, remote: r });
  const after = [stableSerialize(b), stableSerialize(l), stableSerialize(r)];
  assert.deepEqual(after, before, "mergeNodeTrees must not mutate its inputs");
  return result;
}

const cases: Array<[string, () => void]> = [];
function proofCase(name: string, fn: () => void) {
  cases.push([name, fn]);
}

// ─── Tree cases (1–23, including 16a–16c) ───────────────────────────────────

proofCase("1. different nodes", () => {
  const local = edit(base, "h1", (n) => {
    n.content = { ...n.content, text: "Designer" };
  });
  const remote = edit(base, "f2", (n) => {
    (n.style as Record<string, unknown>).color = "red";
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(find(result.tree, "h1")?.content?.text, "Designer");
  assert.equal((find(result.tree, "f2")?.style as Record<string, unknown>).color, "red");
  assert.equal(result.conflicts, 0);
  assert.ok(result.localKept > 0);
});

proofCase("2. same node, different properties", () => {
  const local = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).fontSize = 64;
  });
  const remote = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).color = "#00f";
    n.content = { ...n.content, text: "Agent" };
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(find(result.tree, "h1")?.style, { fontSize: 64, color: "#00f" });
  assert.equal(find(result.tree, "h1")?.content?.text, "Agent");
  assert.equal(result.conflicts, 0);
});

proofCase("3. same property", () => {
  const local = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).color = "green";
  });
  const remote = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).color = "blue";
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal((find(result.tree, "h1")?.style as Record<string, unknown>).color, "blue");
  assert.equal(result.conflicts, 1);
});

proofCase("4. identical edits", () => {
  const local = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).color = "blue";
  });
  const remote = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).color = "blue";
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(result.conflicts, 0);
  assert.equal(stableSerialize(result.tree), stableSerialize(local));
});

proofCase("5. no local change", () => {
  const local = clone(base);
  const remote = edit(base, "features", (n) => {
    n.children!.push(text("f4", "Four"));
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(stableSerialize(result.tree), stableSerialize(remote));
  assert.equal(result.conflicts, 0);
  assert.equal(result.localKept, 0);
});

proofCase("6. no remote change", () => {
  const local = edit(base, "features", (n) => {
    n.children!.splice(1, 0, text("mine", "Mine"));
  });
  const remote = clone(base);
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(stableSerialize(result.tree), stableSerialize(local));
});

proofCase("7. both add under one parent", () => {
  const local = edit(base, "features", (n) => {
    n.children!.splice(1, 0, text("mine", "Mine"));
  });
  const remote = edit(base, "features", (n) => {
    n.children!.push(text("f4", "Four"));
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "features"), ["f1", "mine", "f2", "f3", "f4"]);
  assert.equal(result.conflicts, 0);
});

proofCase("8. designer deletes, agent did not touch", () => {
  const local = edit(base, "features", (n) => {
    n.children = n.children!.filter((c) => c.id !== "f2");
  });
  const remote = edit(base, "h1", (n) => {
    n.content = { ...n.content, text: "Updated" };
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(find(result.tree, "f2"), null);
  assert.equal(find(result.tree, "h1")?.content?.text, "Updated");
  assert.equal(result.conflicts, 0);
});

proofCase("9. designer deletes, agent edited", () => {
  const local = edit(base, "features", (n) => {
    n.children = n.children!.filter((c) => c.id !== "f2");
  });
  const remote = edit(base, "f2", (n) => {
    n.content = { ...n.content, text: "Agent Two" };
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(find(result.tree, "f2")?.content?.text, "Agent Two");
  assert.deepEqual(childIds(result.tree, "features"), ["f1", "f2", "f3"]);
  assert.equal(result.conflicts, 1);
});

proofCase("10. agent deletes", () => {
  const remote = edit(base, "features", (n) => {
    n.children = n.children!.filter((c) => c.id !== "f2");
  });
  const localElsewhere = edit(base, "h1", (n) => {
    n.content = { ...n.content, text: "Designer" };
  });
  const r1 = mergeChecked(base, localElsewhere, remote);
  assert.ok(r1);
  assert.equal(find(r1.tree, "f2"), null);
  assert.equal(r1.conflicts, 0);

  const localOnDeleted = edit(base, "f2", (n) => {
    n.content = { ...n.content, text: "Designer Two" };
  });
  const r2 = mergeChecked(base, localOnDeleted, remote);
  assert.ok(r2);
  assert.equal(find(r2.tree, "f2"), null);
  assert.equal(r2.conflicts, 1);
});

proofCase("11. designer deletes a section, agent edits inside it", () => {
  const local = edit(base, "root", (n) => {
    n.children = n.children!.filter((c) => c.id !== "hero");
  });
  const remote = edit(base, "sub", (n) => {
    n.content = { ...n.content, text: "Agent Sub" };
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "root"), ["hero", "features", "footer"]);
  assert.deepEqual(childIds(result.tree, "hero"), ["h1", "sub"]);
  assert.equal(find(result.tree, "sub")?.content?.text, "Agent Sub");
  assert.ok(result.conflicts >= 1);
});

proofCase("12. designer adds under a section the agent removed", () => {
  const local = edit(base, "hero", (n) => {
    n.children!.push(text("mine", "Mine"));
  });
  const remote = edit(base, "root", (n) => {
    n.children = n.children!.filter((c) => c.id !== "hero");
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(find(result.tree, "hero"), null);
  assert.equal(find(result.tree, "mine"), null);
  assert.ok(result.conflicts >= 1);
});

proofCase("13. designer moves, agent restyles", () => {
  const local = edit(base, "root", (rootNode) => {
    const hero = find(rootNode, "hero")!;
    const footer = find(rootNode, "footer")!;
    const subIdx = hero.children!.findIndex((c) => c.id === "sub");
    const [sub] = hero.children!.splice(subIdx, 1);
    footer.children!.unshift(sub!);
  });
  const remote = edit(base, "sub", (n) => {
    (n.style as Record<string, unknown>).color = "red";
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "hero"), ["h1"]);
  assert.deepEqual(childIds(result.tree, "footer"), ["sub", "legal"]);
  assert.equal((find(result.tree, "sub")?.style as Record<string, unknown>).color, "red");
  assert.equal(result.conflicts, 0);
});

proofCase("14. both move one node to different parents", () => {
  const local = edit(base, "root", (rootNode) => {
    const hero = find(rootNode, "hero")!;
    const footer = find(rootNode, "footer")!;
    const [sub] = hero.children!.splice(
      hero.children!.findIndex((c) => c.id === "sub"),
      1,
    );
    footer.children!.push(sub!);
  });
  const remote = edit(base, "root", (rootNode) => {
    const hero = find(rootNode, "hero")!;
    const features = find(rootNode, "features")!;
    const [sub] = hero.children!.splice(
      hero.children!.findIndex((c) => c.id === "sub"),
      1,
    );
    features.children!.push(sub!);
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  const featIds = childIds(result.tree, "features");
  assert.equal(featIds[featIds.length - 1], "sub");
  assert.deepEqual(childIds(result.tree, "footer"), ["legal"]);
  assert.ok(result.conflicts >= 1);
  assert.equal(countNodes(result.tree), countNodes(base));
});

proofCase("15. designer reorders, agent edits a child", () => {
  const local = edit(base, "features", (n) => {
    n.children!.reverse();
  });
  const remote = edit(base, "f1", (n) => {
    n.content = { ...n.content, text: "Agent One" };
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "features"), ["f3", "f2", "f1"]);
  assert.equal(find(result.tree, "f1")?.content?.text, "Agent One");
  assert.equal(result.conflicts, 0);
});

proofCase("16. both change one list", () => {
  const local = edit(base, "features", (n) => {
    n.children!.reverse();
  });
  const remote = edit(base, "features", (n) => {
    n.children!.push(text("f4", "Four"));
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "features"), ["f1", "f2", "f3", "f4"]);
  assert.equal(result.conflicts, 1);
});

proofCase("16a. a removal is not a reorder", () => {
  const local = edit(base, "root", (n) => {
    n.children = n.children!.filter((c) => c.id !== "features");
  });
  const remote = edit(base, "root", (n) => {
    n.children!.reverse();
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "root"), ["footer", "hero"]);
  assert.equal(result.conflicts, 0);
});

proofCase("16b. an addition is not a reorder", () => {
  const local = edit(base, "features", (n) => {
    n.children!.splice(1, 0, text("mine", "Mine"));
  });
  const remote = edit(base, "features", (n) => {
    n.children!.reverse();
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  const ids = childIds(result.tree, "features");
  assert.ok(ids.includes("mine"));
  assert.deepEqual(
    ids.filter((id) => id !== "mine"),
    ["f3", "f2", "f1"],
  );
  assert.equal(result.conflicts, 0);
});

proofCase("16c. both reorder differently", () => {
  const local = edit(base, "features", (n) => {
    n.children!.reverse();
  });
  const remote = edit(base, "features", (n) => {
    const [first, second, ...rest] = n.children!;
    n.children = [second!, first!, ...rest];
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "features"), ["f2", "f1", "f3"]);
  assert.equal(result.conflicts, 1);
});

proofCase("17. a cycle returns null", () => {
  const local = edit(base, "root", (rootNode) => {
    const heroIdx = rootNode.children!.findIndex((c) => c.id === "hero");
    const [hero] = rootNode.children!.splice(heroIdx, 1);
    find(rootNode, "footer")!.children!.push(hero!);
  });
  const remote = edit(base, "root", (rootNode) => {
    const footerIdx = rootNode.children!.findIndex((c) => c.id === "footer");
    const [footer] = rootNode.children!.splice(footerIdx, 1);
    find(rootNode, "hero")!.children!.push(footer!);
  });
  assert.equal(mergeChecked(base, local, remote), null);
});

proofCase("18. duplicate ids and a different root return null", () => {
  const dupLocal = edit(base, "footer", (n) => {
    n.children!.push(text("f1", "Duplicate"));
  });
  assert.equal(mergeChecked(base, dupLocal, clone(base)), null);

  const diffRootRemote = edit(base, "root", (n) => {
    n.id = "other";
  });
  assert.equal(mergeChecked(base, clone(base), diffRootRemote), null);
});

proofCase("19. nested values (gradient, responsiveOverrides, hidden)", () => {
  const nestedBase = {
    id: "a",
    type: "frame",
    name: "a",
    style: { gradient: { type: "linear", stops: [1, 2] }, padding: 8 },
    responsiveOverrides: { mobile: { padding: 4 } },
    hidden: {},
    children: [],
  } as unknown as DesignNode;

  const local = edit(nestedBase, "a", (n) => {
    const node = n as unknown as Record<string, unknown>;
    (node.responsiveOverrides as Record<string, Record<string, unknown>>).mobile.fontSize = 12;
    (node.hidden as Record<string, unknown>).mobile = true;
    (node.style as Record<string, unknown>).gradient = { type: "radial", stops: [1, 2] };
  });
  const remote = edit(nestedBase, "a", (n) => {
    const node = n as unknown as Record<string, unknown>;
    (node.responsiveOverrides as Record<string, Record<string, unknown>>).mobile.padding = 2;
    (node.responsiveOverrides as Record<string, Record<string, unknown>>).desktop = { gap: 1 };
    (node.style as Record<string, unknown>).gradient = { type: "linear", stops: [3] };
  });

  const result = mergeChecked(nestedBase, local, remote);
  assert.ok(result);
  assert.deepEqual(result.tree.responsiveOverrides, {
    mobile: { padding: 2, fontSize: 12 },
    desktop: { gap: 1 },
  });
  assert.deepEqual(result.tree.hidden, { mobile: true });
  assert.deepEqual((result.tree.style as Record<string, unknown>).gradient, {
    type: "linear",
    stops: [3],
  });
  assert.equal(result.conflicts, 1);
});

proofCase("20. removing a style key", () => {
  const local = edit(base, "h1", (n) => {
    delete (n.style as Record<string, unknown>).color;
  });
  const remote = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).fontSize = 50;
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(find(result.tree, "h1")?.style, { fontSize: 50 });
  assert.equal(result.conflicts, 0);
});

proofCase("21. the shape of children survives", () => {
  const r1 = mergeChecked(base, clone(base), clone(base));
  assert.ok(r1);
  assert.equal("children" in find(r1.tree, "h1")!, false);

  const withEmptyFrame = frame("root", [frame("empty", [])]);
  const r2 = mergeChecked(withEmptyFrame, clone(withEmptyFrame), clone(withEmptyFrame));
  assert.ok(r2);
  assert.deepEqual(find(r2.tree, "empty")?.children, []);
});

proofCase("22. the agent replaces a section", () => {
  const local = edit(base, "h1", (n) => {
    n.content = { ...n.content, text: "Designer Hero" };
  });
  const remote = edit(base, "root", (n) => {
    n.children![0] = frame("hero2", [text("h1b", "New Hero")]);
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "root"), ["hero2", "features", "footer"]);
  assert.equal(find(result.tree, "h1"), null);
  assert.ok(result.conflicts >= 1);
});

proofCase("23. random merges (3,000 seeded rounds)", () => {
  // Deterministic Mulberry32 PRNG (never Math.random).
  let seed = 0x51a7b3c9;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(arr: T[]): T => arr[Math.floor(rand() * arr.length)]!;

  const STYLE_KEYS = ["color", "fontSize", "background", "padding", "opacity", "gap"];
  const STYLE_VALUES: Record<string, unknown[]> = {
    color: ["#111", "#222", "#f00", "#0a0", "#00f"],
    fontSize: [14, 16, 24, 32, 48, 64],
    background: ["#fff", "#000", "#eee", "#fafaf8"],
    padding: [0, 8, 16, 24, 32],
    opacity: [0.5, 0.8, 1],
    gap: [4, 8, 12, 16],
  };

  function collectAll(root: DesignNode): Array<{ node: DesignNode; parent: DesignNode | null }> {
    const out: Array<{ node: DesignNode; parent: DesignNode | null }> = [];
    const visit = (node: DesignNode, parent: DesignNode | null) => {
      out.push({ node, parent });
      for (const child of node.children ?? []) visit(child, node);
    };
    visit(root, null);
    return out;
  }

  function isDescendant(ancestor: DesignNode, targetId: string): boolean {
    if (ancestor.id === targetId) return true;
    return (ancestor.children ?? []).some((c) => isDescendant(c, targetId));
  }

  let addedCounter = 0;
  function mutate(tree: DesignNode, prefix: string): DesignNode {
    const copy = clone(tree);
    for (let step = 0; step < 4; step++) {
      const entries = collectAll(copy);
      const frames = entries.filter((e) => e.node.type === "frame").map((e) => e.node);
      const nonRoot = entries.filter((e) => e.parent !== null);
      const op = Math.floor(rand() * 5);

      if (op === 0) {
        // Set a style key
        const target = pick(entries).node;
        const key = pick(STYLE_KEYS);
        (target.style as Record<string, unknown>)[key] = pick(STYLE_VALUES[key]!);
      } else if (op === 1 && frames.length > 0) {
        // Add a text child to a frame
        const parent = pick(frames);
        const id = `${prefix}_${++addedCounter}`;
        parent.children = parent.children ?? [];
        const at = Math.floor(rand() * (parent.children.length + 1));
        parent.children.splice(at, 0, text(id, id));
      } else if (op === 2 && nonRoot.length > 0) {
        // Delete a non-root node
        const entry = pick(nonRoot);
        entry.parent!.children = (entry.parent!.children ?? []).filter((c) => c.id !== entry.node.id);
      } else if (op === 3 && frames.length > 0) {
        // Reverse a frame's children
        const target = pick(frames);
        if (target.children && target.children.length > 1) {
          target.children.reverse();
        }
      } else if (op === 4 && nonRoot.length > 0 && frames.length > 0) {
        // Move a non-root node under another frame that is not inside it
        const entry = pick(nonRoot);
        const validTargets = frames.filter(
          (f) => f.id !== entry.parent!.id && !isDescendant(entry.node, f.id),
        );
        if (validTargets.length > 0) {
          const dest = pick(validTargets);
          entry.parent!.children = (entry.parent!.children ?? []).filter((c) => c.id !== entry.node.id);
          dest.children = dest.children ?? [];
          const at = Math.floor(rand() * (dest.children.length + 1));
          dest.children.splice(at, 0, entry.node);
        }
      }
    }
    return copy;
  }

  const ROUNDS = 3000;
  const baseMap = flattenTree(base)!;
  let evaluated = 0;
  let nullCount = 0;

  for (let round = 0; round < ROUNDS; round++) {
    const local = mutate(base, `l${round}`);
    const remote = mutate(base, `r${round}`);
    const localMap = flattenTree(local);
    const remoteMap = flattenTree(remote);
    if (!localMap || !remoteMap) continue;
    evaluated += 1;

    const result = mergeNodeTrees({ base, local, remote });
    if (!result) {
      nullCount += 1;
      continue;
    }

    const resultMap = flattenTree(result.tree);
    assert.ok(resultMap, `round ${round}: merged tree had duplicate ids`);

    // Every node in the result exists in local or remote.
    for (const id of resultMap.nodes.keys()) {
      assert.ok(
        localMap.nodes.has(id) || remoteMap.nodes.has(id),
        `round ${round}: node ${id} missing from both local and remote`,
      );
    }

    // Every node the agent added (in remote, not in base) is in the result.
    for (const id of remoteMap.nodes.keys()) {
      if (!baseMap.nodes.has(id)) {
        assert.ok(resultMap.nodes.has(id), `round ${round}: agent-added node ${id} missing`);
      }
    }

    // For every node in both base and the result, every style key the agent changed has the agent's value.
    for (const [id, resNode] of resultMap.nodes) {
      const bNode = baseMap.nodes.get(id);
      if (!bNode) continue;
      const rNode = remoteMap.nodes.get(id);
      assert.ok(rNode, `round ${round}: base node ${id} in result must exist in remote`);
      const bStyle = (bNode.fields.style ?? {}) as Record<string, unknown>;
      const rStyle = (rNode.fields.style ?? {}) as Record<string, unknown>;
      const resStyle = (resNode.fields.style ?? {}) as Record<string, unknown>;
      for (const key of new Set([...Object.keys(bStyle), ...Object.keys(rStyle)])) {
        if (stableSerialize(rStyle[key]) !== stableSerialize(bStyle[key])) {
          assert.equal(
            stableSerialize(resStyle[key]),
            stableSerialize(rStyle[key]),
            `round ${round}: agent style ${id}.${key} was not preserved`,
          );
        }
      }
    }

    // Identity properties: only remote changed -> remote; only local changed -> local.
    const remoteOnly = mergeNodeTrees({ base, local: base, remote });
    assert.ok(remoteOnly);
    assert.equal(
      stableSerialize(remoteOnly.tree),
      stableSerialize(remote),
      `round ${round}: local=base merge must equal remote`,
    );
    const localOnly = mergeNodeTrees({ base, local, remote: base });
    assert.ok(localOnly);
    assert.equal(
      stableSerialize(localOnly.tree),
      stableSerialize(local),
      `round ${round}: remote=base merge must equal local`,
    );

    // When conflicts is 0, every node the designer added is in the result.
    if (result.conflicts === 0) {
      for (const id of localMap.nodes.keys()) {
        if (!baseMap.nodes.has(id)) {
          assert.ok(
            resultMap.nodes.has(id),
            `round ${round}: designer-added node ${id} lost despite 0 conflicts`,
          );
        }
      }
    }
  }

  assert.ok(evaluated > 0);
  assert.ok(
    nullCount / evaluated < 0.05,
    `expected < 5% null merges, got ${nullCount}/${evaluated}`,
  );
});

// ─── Item cases (24–31) ─────────────────────────────────────────────────────

function makeArtboard(
  id: string,
  pageTree: DesignNode | PageNode = clone(base),
  overrides: Partial<ArtboardItem> = {},
): ArtboardItem {
  return {
    id,
    kind: "artboard",
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    zIndex: 1,
    locked: false,
    siteId: "site-1",
    breakpoint: "desktop",
    name: "Desktop",
    pageTree,
    compiledCode: "/* v1 */",
    ...overrides,
  };
}

function makeNote(id: string, overrides: Partial<NoteItem> = {}): NoteItem {
  return {
    id,
    kind: "note",
    x: 0,
    y: 0,
    width: 200,
    height: 120,
    zIndex: 1,
    locked: false,
    text: "initial",
    color: "#FFFFFF",
    ...overrides,
  };
}

function makeFrameItem(id: string, overrides: Partial<FrameItem> = {}): FrameItem {
  return {
    id,
    kind: "frame",
    x: 10,
    y: 20,
    width: 240,
    height: 160,
    zIndex: 1,
    locked: false,
    name: "Card",
    style: { width: 240, height: 160, background: "#ffffff" },
    children: [text("card-title", "Title")],
    ...overrides,
  };
}

proofCase("24. one artboard, everything kept", () => {
  const b = makeArtboard("ab-1");
  const l = makeArtboard(
    "ab-1",
    edit(base, "h1", (n) => {
      n.content = { ...n.content, text: "Designer Headline" };
    }),
    { x: 120 },
  );
  const r = makeArtboard(
    "ab-1",
    edit(base, "f2", (n) => {
      (n.style as Record<string, unknown>).color = "#00f";
    }),
    { name: "Landing Desktop" },
  );

  const result = mergeCanvasItems({ base: [b], local: [l], remote: [r] });
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.localChangesKept, 1);
  const merged = result.items[0] as ArtboardItem;
  assert.equal(merged.x, 120);
  assert.equal(merged.name, "Landing Desktop");
  const mergedTree = merged.pageTree as DesignNode;
  assert.equal(find(mergedTree, "h1")?.content?.text, "Designer Headline");
  assert.equal((find(mergedTree, "f2")?.style as Record<string, unknown>).color, "#00f");
});

proofCase("25. same property inside an artboard", () => {
  const b = makeArtboard("ab-1");
  const localTree = edit(
    edit(base, "h1", (n) => {
      (n.style as Record<string, unknown>).color = "green";
    }),
    "sub",
    (n) => {
      n.content = { ...n.content, text: "Designer Sub" };
    },
  );
  const remoteTree = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).color = "purple";
  });
  const l = makeArtboard("ab-1", localTree);
  const r = makeArtboard("ab-1", remoteTree);

  const result = mergeCanvasItems({ base: [b], local: [l], remote: [r] });
  const merged = result.items[0] as ArtboardItem;
  const mergedTree = merged.pageTree as DesignNode;
  assert.equal((find(mergedTree, "h1")?.style as Record<string, unknown>).color, "purple");
  assert.equal(find(mergedTree, "sub")?.content?.text, "Designer Sub");
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0]!.kind, "both-edited");
  assert.equal(result.conflicts[0]!.propertyConflicts, 1);
  assert.equal(stableSerialize(result.conflicts[0]!.localItem), stableSerialize(l));
});

proofCase("26. a canvas frame", () => {
  const b = makeFrameItem("fr-1");
  const l: FrameItem = {
    ...clone(b),
    x: 50,
    width: 300,
    style: { ...b.style, width: 300 },
  };
  const r: FrameItem = {
    ...clone(b),
    style: { ...b.style, background: "#111111" },
    children: [text("card-title", "Agent Title")],
  };

  const result = mergeCanvasItems({ base: [b], local: [l], remote: [r] });
  assert.deepEqual(result.conflicts, []);
  const merged = result.items[0] as FrameItem;
  assert.equal(merged.x, 50);
  assert.equal(merged.width, 300);
  assert.equal(merged.style.width, 300);
  assert.equal(merged.style.background, "#111111");
  assert.equal(merged.children[0]?.content?.text, "Agent Title");
});

proofCase("27. an item without a tree", () => {
  const b = makeNote("n1");
  const l = makeNote("n1", { x: 80 });
  const r = makeNote("n1", { text: "agent text" });

  const result = mergeCanvasItems({ base: [b], local: [l], remote: [r] });
  assert.deepEqual(result.conflicts, []);
  const merged = result.items[0] as NoteItem;
  assert.equal(merged.x, 80);
  assert.equal(merged.text, "agent text");
});

proofCase("28. fallback on legacy pageTree", () => {
  const legacyBase = { id: "p-root", type: "page", children: [] } as unknown as PageNode;
  const legacyLocal = { id: "p-root", type: "page", children: [{ id: "s1", type: "hero" }] } as unknown as PageNode;
  const legacyRemote = { id: "p-root", type: "page", children: [{ id: "s2", type: "footer" }] } as unknown as PageNode;

  const b = makeArtboard("ab-legacy", legacyBase);
  const l = makeArtboard("ab-legacy", legacyLocal);
  const r = makeArtboard("ab-legacy", legacyRemote);

  assert.equal(mergeItemContents(b, l, r), null);

  const result = mergeCanvasItems({ base: [b], local: [l], remote: [r] });
  assert.equal(stableSerialize(result.items[0]), stableSerialize(r));
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0]!.kind, "both-edited");
  assert.equal(result.conflicts[0]!.propertyConflicts, undefined);
});

proofCase("29. compiledCode takes the agent's version", () => {
  const b = makeArtboard("ab-1", clone(base), { compiledCode: "/* base */" });
  const l = makeArtboard(
    "ab-1",
    edit(base, "h1", (n) => {
      n.content = { ...n.content, text: "Designer" };
    }),
    { compiledCode: "/* local */" },
  );
  const r = makeArtboard(
    "ab-1",
    edit(base, "f2", (n) => {
      (n.style as Record<string, unknown>).color = "red";
    }),
    { compiledCode: "/* agent compiled */" },
  );

  const result = mergeCanvasItems({ base: [b], local: [l], remote: [r] });
  assert.deepEqual(result.conflicts, []);
  assert.equal((result.items[0] as ArtboardItem).compiledCode, "/* agent compiled */");
});

proofCase('30. whenRemoteDeletedLocalEdited: default vs "drop"', () => {
  const a = makeNote("a");
  const b = makeNote("b");
  const c = makeNote("c");
  const aEdited = makeNote("a", { x: 42 });

  const baseItems: CanvasItem[] = [a, b, c];
  const localItems: CanvasItem[] = [aEdited, b, c];
  const remoteItems: CanvasItem[] = [b, c];

  const defaultResult = mergeCanvasItems({ base: baseItems, local: localItems, remote: remoteItems });
  assert.ok(defaultResult.items.some((item) => item.id === "a"));
  assert.equal(defaultResult.conflicts.length, 1);
  assert.equal(defaultResult.conflicts[0]!.kind, "remote-deleted-local-edited");

  const dropResult = mergeCanvasItems({
    base: baseItems,
    local: localItems,
    remote: remoteItems,
    whenRemoteDeletedLocalEdited: "drop",
  });
  assert.equal(
    dropResult.items.some((item) => item.id === "a"),
    false,
  );
});

proofCase("31. describeMergeConflicts toast sentences", () => {
  assert.equal(describeMergeConflicts([]), "");

  const oneProp: CanvasMergeConflict[] = [
    { itemId: "ab-1", kind: "both-edited", localItem: makeNote("ab-1"), propertyConflicts: 1 },
  ];
  assert.ok(describeMergeConflicts(oneProp).includes("1 of your changes was replaced"));

  const multiProp: CanvasMergeConflict[] = [
    { itemId: "ab-1", kind: "both-edited", localItem: makeNote("ab-1"), propertyConflicts: 2 },
    { itemId: "ab-2", kind: "both-edited", localItem: makeNote("ab-2"), propertyConflicts: 1 },
  ];
  assert.ok(describeMergeConflicts(multiProp).includes("3 of your changes were replaced"));

  const fallback: CanvasMergeConflict[] = [
    { itemId: "ab-1", kind: "both-edited", localItem: makeNote("ab-1") },
  ];
  assert.ok(
    describeMergeConflicts(fallback).includes(
      "1 item you were editing was also changed by the agent",
    ),
  );
});

proofCase("32. site structural sync: same-siteId desktop and mobile never drift apart", () => {
  const desktopBaseTree = frame("site-root", [
    frame(
      "section-1",
      [
        text("h1", "Hero", { fontSize: 48, color: "#111" }),
        text("sub", "Subhead", { fontSize: 18 }),
      ],
      { padding: 48 },
    ),
    frame("section-2", [text("body", "Body", { fontSize: 16 })], { padding: 40 }),
  ]);
  const mobileBaseTree = frame("site-root", [
    {
      ...frame(
        "section-1",
        [
          text("h1", "Hero", { fontSize: 28, color: "#111" }),
          text("sub", "Subhead", { fontSize: 14 }),
        ],
        { padding: 16 },
      ),
      responsiveOverrides: { mobile: { padding: 12 } },
    } as DesignNode,
    frame("section-2", [text("body", "Body", { fontSize: 14 })], { padding: 12 }),
  ]);

  const baseDesktop = makeArtboard("ab-desktop", desktopBaseTree, {
    siteId: "site-shared",
    breakpoint: "desktop",
    name: "Desktop",
  });
  const baseMobile = makeArtboard("ab-mobile", mobileBaseTree, {
    siteId: "site-shared",
    breakpoint: "mobile",
    width: 390,
    name: "Mobile",
  });

  const structureOf = (tree: DesignNode) => {
    const map = flattenTree(tree);
    assert.ok(map, "tree must not contain duplicate ids");
    return [...map.nodes.values()]
      .map((n) => ({ id: n.id, parentId: n.parentId, childIds: n.childIds }))
      .sort((a, b) => a.id.localeCompare(b.id));
  };

  // (a) Designer deletes section-1 across both desktop & mobile; agent edits h1 on desktop only.
  const localDesktopDel = makeArtboard(
    "ab-desktop",
    edit(desktopBaseTree, "site-root", (n) => {
      n.children = n.children!.filter((c) => c.id !== "section-1");
    }),
    { siteId: "site-shared", breakpoint: "desktop", name: "Desktop" },
  );
  const localMobileDel = makeArtboard(
    "ab-mobile",
    edit(
      edit(mobileBaseTree, "site-root", (n) => {
        n.children = n.children!.filter((c) => c.id !== "section-1");
      }),
      "section-2",
      (n) => {
        (n.style as Record<string, unknown>).padding = 20;
      },
    ),
    { siteId: "site-shared", breakpoint: "mobile", width: 390, name: "Mobile" },
  );
  const remoteDesktopEdit = makeArtboard(
    "ab-desktop",
    edit(desktopBaseTree, "h1", (n) => {
      n.content = { ...n.content, text: "Agent Hero" };
    }),
    { siteId: "site-shared", breakpoint: "desktop", name: "Desktop" },
  );

  const before = [
    stableSerialize([baseDesktop, baseMobile]),
    stableSerialize([localDesktopDel, localMobileDel]),
    stableSerialize([remoteDesktopEdit, baseMobile]),
  ];
  const resA = mergeCanvasItems({
    base: [baseDesktop, baseMobile],
    local: [localDesktopDel, localMobileDel],
    remote: [remoteDesktopEdit, baseMobile],
  });
  assert.deepEqual(
    [
      stableSerialize([baseDesktop, baseMobile]),
      stableSerialize([localDesktopDel, localMobileDel]),
      stableSerialize([remoteDesktopEdit, baseMobile]),
    ],
    before,
    "site reconciliation must not mutate inputs",
  );

  const mergedDesktopA = (resA.items.find((i) => i.id === "ab-desktop") as ArtboardItem)
    .pageTree as DesignNode;
  const mergedMobileA = (resA.items.find((i) => i.id === "ab-mobile") as ArtboardItem)
    .pageTree as DesignNode;
  assert.deepEqual(structureOf(mergedMobileA), structureOf(mergedDesktopA));
  assert.deepEqual(childIds(mergedDesktopA, "site-root"), ["section-1", "section-2"]);
  assert.deepEqual(childIds(mergedMobileA, "site-root"), ["section-1", "section-2"]);
  assert.deepEqual(childIds(mergedMobileA, "section-1"), ["h1", "sub"]);
  assert.equal(find(mergedDesktopA, "h1")?.content?.text, "Agent Hero");
  // Mobile preserves its own mobile styles on both restored section-1 and edited section-2.
  assert.equal((find(mergedMobileA, "h1")?.style as Record<string, unknown>).fontSize, 28);
  assert.deepEqual(find(mergedMobileA, "section-1")?.responsiveOverrides, {
    mobile: { padding: 12 },
  });
  assert.equal((find(mergedMobileA, "section-2")?.style as Record<string, unknown>).padding, 20);

  // (b) Agent adds section-3 on desktop only while designer edits mobile section-2 style.
  const localMobileStyle = makeArtboard(
    "ab-mobile",
    edit(mobileBaseTree, "section-2", (n) => {
      (n.style as Record<string, unknown>).padding = 24;
    }),
    { siteId: "site-shared", breakpoint: "mobile", width: 390, name: "Mobile" },
  );
  const remoteDesktopAdd = makeArtboard(
    "ab-desktop",
    edit(desktopBaseTree, "site-root", (n) => {
      n.children!.push(frame("section-3", [text("t3", "Pricing")]));
    }),
    { siteId: "site-shared", breakpoint: "desktop", name: "Desktop" },
  );
  const resB = mergeCanvasItems({
    base: [baseDesktop, baseMobile],
    local: [baseDesktop, localMobileStyle],
    remote: [remoteDesktopAdd, baseMobile],
  });
  const mergedDesktopB = (resB.items.find((i) => i.id === "ab-desktop") as ArtboardItem)
    .pageTree as DesignNode;
  const mergedMobileB = (resB.items.find((i) => i.id === "ab-mobile") as ArtboardItem)
    .pageTree as DesignNode;
  assert.deepEqual(structureOf(mergedMobileB), structureOf(mergedDesktopB));
  assert.deepEqual(childIds(mergedMobileB, "site-root"), ["section-1", "section-2", "section-3"]);
  assert.equal((find(mergedMobileB, "section-2")?.style as Record<string, unknown>).padding, 24);

  // (c) Agent deletes section-1 on desktop only while designer edits h1 style on mobile.
  const localMobileH1Edit = makeArtboard(
    "ab-mobile",
    edit(mobileBaseTree, "h1", (n) => {
      (n.style as Record<string, unknown>).fontSize = 32;
    }),
    { siteId: "site-shared", breakpoint: "mobile", width: 390, name: "Mobile" },
  );
  const remoteDesktopRemove = makeArtboard(
    "ab-desktop",
    edit(desktopBaseTree, "site-root", (n) => {
      n.children = n.children!.filter((c) => c.id !== "section-1");
    }),
    { siteId: "site-shared", breakpoint: "desktop", name: "Desktop" },
  );
  const resC = mergeCanvasItems({
    base: [baseDesktop, baseMobile],
    local: [baseDesktop, localMobileH1Edit],
    remote: [remoteDesktopRemove, baseMobile],
  });
  const mergedDesktopC = (resC.items.find((i) => i.id === "ab-desktop") as ArtboardItem)
    .pageTree as DesignNode;
  const mergedMobileC = (resC.items.find((i) => i.id === "ab-mobile") as ArtboardItem)
    .pageTree as DesignNode;
  assert.deepEqual(structureOf(mergedMobileC), structureOf(mergedDesktopC));
  assert.deepEqual(childIds(mergedMobileC, "site-root"), ["section-2"]);
  assert.equal(find(mergedMobileC, "section-1"), null);
});

proofCase("33. cross-namespace ID dedupe on canvas <-> artboard drag while agent edits", () => {
  function assertNoCrossNamespaceDuplicates(items: CanvasItem[]) {
    const seen = new Map<string, string>();
    const collect = (node: DesignNode, out: Set<string>) => {
      assert.equal(out.has(node.id), false, `duplicate id "${node.id}" within single tree`);
      out.add(node.id);
      for (const child of node.children ?? []) collect(child, out);
    };
    const nsIds = new Map<string, Set<string>>();
    for (const item of items) {
      const ns = item.kind === "artboard" && item.siteId ? `site:${item.siteId}` : `item:${item.id}`;
      let ids = nsIds.get(ns);
      if (!ids) {
        ids = new Set<string>();
        nsIds.set(ns, ids);
      }
      ids.add(item.id);
      if (item.kind === "artboard") {
        const treeIds = new Set<string>();
        collect(item.pageTree as DesignNode, treeIds);
        for (const id of treeIds) ids.add(id);
      } else if (item.kind === "frame") {
        const treeIds = new Set<string>();
        collect(
          { id: item.id, type: "frame", name: item.name, style: item.style, children: item.children } as DesignNode,
          treeIds,
        );
        for (const id of treeIds) ids.add(id);
      }
    }
    for (const [ns, ids] of nsIds) {
      for (const id of ids) {
        const owner = seen.get(id);
        assert.equal(
          owner,
          undefined,
          `id "${id}" duplicated across namespaces "${owner}" and "${ns}"`,
        );
        seen.set(id, ns);
      }
    }
  }

  // Direction A: canvas -> artboard while agent edits canvas item.
  const card = makeFrameItem("card-1", {
    children: [text("card-title", "Designer Title")],
  });
  const abBase = makeArtboard("ab-1", clone(base), { siteId: "site-a" });
  const abMobileBase = makeArtboard("ab-1-mobile", clone(base), {
    siteId: "site-a",
    breakpoint: "mobile",
    width: 390,
  });
  const draggedNode: DesignNode = {
    id: "card-1",
    type: "frame",
    name: "Card",
    style: { width: 240, height: 160, background: "#ffffff" },
    children: [text("card-title", "Designer Title")],
  };
  const localAbWithCard = makeArtboard(
    "ab-1",
    edit(base, "hero", (n) => {
      n.children!.push(clone(draggedNode));
    }),
    { siteId: "site-a" },
  );
  const remoteCardEdited: FrameItem = {
    ...clone(card),
    x: 420,
    children: [text("card-title", "Agent Title")],
  };

  const resA = mergeCanvasItems({
    base: [abBase, abMobileBase, card],
    local: [localAbWithCard, abMobileBase],
    remote: [abBase, abMobileBase, remoteCardEdited],
  });
  assertNoCrossNamespaceDuplicates(resA.items);
  const keptCanvasCard = resA.items.find((i) => i.id === "card-1") as FrameItem | undefined;
  assert.ok(keptCanvasCard, "remote-edited canvas card keeps authoritative id");
  assert.equal(keptCanvasCard.x, 420);
  assert.equal(keptCanvasCard.children[0]?.content?.text, "Agent Title");

  const mergedAbA = resA.items.find((i) => i.id === "ab-1") as ArtboardItem;
  const mergedAbMobileA = resA.items.find((i) => i.id === "ab-1-mobile") as ArtboardItem;
  const abATree = mergedAbA.pageTree as DesignNode;
  const abMobileATree = mergedAbMobileA.pageTree as DesignNode;
  assert.equal(find(abATree, "card-1"), null, "colliding id must be remapped inside artboard");
  assert.ok(find(abATree, "card-1__local_1"), "local copy survives inside desktop artboard");
  assert.ok(find(abATree, "card-title__local_1"), "child id remapped deterministically");
  assert.ok(
    find(abMobileATree, "card-1__local_1"),
    "same-siteId mobile artboard receives the identical remapped id",
  );
  assert.ok(resA.conflicts.some((c) => c.kind === "both-edited" && c.itemId === "ab-1"));
  assert.ok(flattenTree(abATree), "flattenTree must succeed after dedupe");

  // Subsequent merge on ab-1 succeeds node-by-node.
  const nextLocalA = edit(abATree, "card-title__local_1", (n) => {
    n.content = { ...n.content, text: "Designer Follow-up" };
  });
  const nextRemoteA = edit(abATree, "h1", (n) => {
    n.content = { ...n.content, text: "Agent Follow-up" };
  });
  const followUpA = mergeNodeTrees({ base: abATree, local: nextLocalA, remote: nextRemoteA });
  assert.ok(followUpA, "subsequent node merge must not fall back to null");
  assert.equal(find(followUpA.tree, "card-title__local_1")?.content?.text, "Designer Follow-up");
  assert.equal(find(followUpA.tree, "h1")?.content?.text, "Agent Follow-up");
  assert.equal(followUpA.conflicts, 0);

  // Direction B: artboard -> canvas while agent edits node inside artboard.
  const treeWithCard = edit(base, "hero", (n) => {
    n.children!.push(clone(draggedNode));
  });
  const abWithCardBase = makeArtboard("ab-b", treeWithCard, { siteId: "site-b" });
  const localAbWithoutCard = makeArtboard(
    "ab-b",
    edit(treeWithCard, "hero", (n) => {
      n.children = n.children!.filter((c) => c.id !== "card-1");
    }),
    { siteId: "site-b" },
  );
  const localCanvasCard = makeFrameItem("card-1", {
    x: 900,
    children: [text("card-title", "Designer Title")],
  });
  const remoteAbEditedCard = makeArtboard(
    "ab-b",
    edit(treeWithCard, "card-title", (n) => {
      n.content = { ...n.content, text: "Agent Inside Artboard" };
    }),
    { siteId: "site-b" },
  );

  const resB = mergeCanvasItems({
    base: [abWithCardBase],
    local: [localAbWithoutCard, localCanvasCard],
    remote: [remoteAbEditedCard],
  });
  assertNoCrossNamespaceDuplicates(resB.items);
  const mergedAbB = resB.items.find((i) => i.id === "ab-b") as ArtboardItem;
  const abBTree = mergedAbB.pageTree as DesignNode;
  assert.equal(find(abBTree, "card-title")?.content?.text, "Agent Inside Artboard");

  const remappedCanvasCard = resB.items.find((i) => i.kind === "frame") as FrameItem | undefined;
  assert.ok(remappedCanvasCard, "designer's dragged canvas card survives");
  assert.equal(remappedCanvasCard.id, "card-1__local_1");
  assert.equal(remappedCanvasCard.children[0]?.id, "card-title__local_1");
  assert.equal(remappedCanvasCard.children[0]?.content?.text, "Designer Title");
  assert.ok(resB.conflicts.some((c) => c.kind === "both-edited" && c.itemId === "card-1"));

  // Dragging the remapped canvas card back into ab-b produces zero duplicate ids and merges cleanly.
  const reInsertedTree = edit(abBTree, "hero", (n) => {
    n.children!.push({
      id: remappedCanvasCard.id,
      type: "frame",
      name: remappedCanvasCard.name,
      style: remappedCanvasCard.style,
      children: remappedCanvasCard.children,
    } as DesignNode);
  });
  assert.ok(flattenTree(reInsertedTree), "re-inserting remapped item must not create duplicate ids");
  const followUpB = mergeNodeTrees({
    base: abBTree,
    local: reInsertedTree,
    remote: edit(abBTree, "f1", (n) => {
      n.content = { ...n.content, text: "Agent One" };
    }),
  });
  assert.ok(followUpB);
  assert.ok(find(followUpB.tree, "card-1"));
  assert.ok(find(followUpB.tree, "card-1__local_1"));
  assert.equal(find(followUpB.tree, "f1")?.content?.text, "Agent One");
});

proofCase("34. site structural sync: 3-level nested remote edit vs remote delete terminates and keeps full path", () => {
  const nestedBase = frame("site-root", [
    frame("section-1", [
      frame("group-1", [
        text("h1", "Original", { fontSize: 32 }),
        text("sub", "Subhead", { fontSize: 16 }),
      ]),
      text("other", "Other"),
    ]),
    frame("section-2", [text("body", "Body")]),
  ]);

  const baseDesktop = makeArtboard("ab-d", clone(nestedBase), {
    siteId: "site-nested",
    breakpoint: "desktop",
  });
  const baseMobile = makeArtboard("ab-m", clone(nestedBase), {
    siteId: "site-nested",
    breakpoint: "mobile",
    width: 390,
  });

  // Desktop remote deletes section-1; mobile remote edits deeply nested h1 (3 levels below root).
  const remoteDesktop = makeArtboard(
    "ab-d",
    edit(nestedBase, "site-root", (n) => {
      n.children = n.children!.filter((c) => c.id !== "section-1");
    }),
    { siteId: "site-nested", breakpoint: "desktop" },
  );
  const remoteMobile = makeArtboard(
    "ab-m",
    edit(nestedBase, "h1", (n) => {
      n.content = { ...n.content, text: "Mobile Remote Edit" };
    }),
    { siteId: "site-nested", breakpoint: "mobile", width: 390 },
  );

  const res = mergeCanvasItems({
    base: [baseDesktop, baseMobile],
    local: [baseDesktop, baseMobile],
    remote: [remoteDesktop, remoteMobile],
  });

  const mergedD = (res.items.find((i) => i.id === "ab-d") as ArtboardItem).pageTree as DesignNode;
  const mergedM = (res.items.find((i) => i.id === "ab-m") as ArtboardItem).pageTree as DesignNode;
  assert.deepEqual(childIds(mergedD, "site-root"), ["section-1", "section-2"]);
  assert.deepEqual(childIds(mergedM, "site-root"), ["section-1", "section-2"]);
  assert.deepEqual(childIds(mergedD, "section-1"), ["group-1", "other"]);
  assert.deepEqual(childIds(mergedM, "section-1"), ["group-1", "other"]);
  assert.deepEqual(childIds(mergedD, "group-1"), ["h1", "sub"]);
  assert.deepEqual(childIds(mergedM, "group-1"), ["h1", "sub"]);
  assert.equal(find(mergedM, "h1")?.content?.text, "Mobile Remote Edit");
});

proofCase("35. site structural sync: locally-moved child survives when target parent is remotely deleted on desktop only", () => {
  const moveBase = frame("site-root", [
    frame("sectionA", [text("cardX", "Important Card", { fontSize: 20 })]),
    frame("sectionB", []),
  ]);

  const baseDesktop = makeArtboard("ab-d", clone(moveBase), {
    siteId: "site-move",
    breakpoint: "desktop",
  });
  const baseMobile = makeArtboard("ab-m", clone(moveBase), {
    siteId: "site-move",
    breakpoint: "mobile",
    width: 390,
  });

  // Designer moves cardX from sectionA -> sectionB on both desktop and mobile.
  const moveCardToB = (tree: DesignNode) =>
    edit(tree, "site-root", (rootNode) => {
      const secA = find(rootNode, "sectionA")!;
      const secB = find(rootNode, "sectionB")!;
      const [card] = secA.children!.splice(0, 1);
      secB.children!.push(card!);
    });
  const localDesktop = makeArtboard("ab-d", moveCardToB(moveBase), {
    siteId: "site-move",
    breakpoint: "desktop",
  });
  const localMobile = makeArtboard("ab-m", moveCardToB(moveBase), {
    siteId: "site-move",
    breakpoint: "mobile",
    width: 390,
  });

  // Agent deletes sectionB on desktop only (mobile untouched in remote).
  const remoteDesktop = makeArtboard(
    "ab-d",
    edit(moveBase, "site-root", (n) => {
      n.children = n.children!.filter((c) => c.id !== "sectionB");
    }),
    { siteId: "site-move", breakpoint: "desktop" },
  );

  const res = mergeCanvasItems({
    base: [baseDesktop, baseMobile],
    local: [localDesktop, localMobile],
    remote: [remoteDesktop, baseMobile],
  });

  const mergedD = (res.items.find((i) => i.id === "ab-d") as ArtboardItem).pageTree as DesignNode;
  const mergedM = (res.items.find((i) => i.id === "ab-m") as ArtboardItem).pageTree as DesignNode;
  assert.deepEqual(childIds(mergedD, "site-root"), ["sectionA"]);
  assert.deepEqual(childIds(mergedM, "site-root"), ["sectionA"]);
  assert.deepEqual(childIds(mergedD, "sectionA"), ["cardX"]);
  assert.deepEqual(childIds(mergedM, "sectionA"), ["cardX"]);
  assert.equal(find(mergedD, "cardX")?.content?.text, "Important Card");
  assert.equal(find(mergedM, "cardX")?.content?.text, "Important Card");

  // Also test 2-level nested local move: designer adds innerB under sectionB and moves cardX into innerB.
  const moveCardToNestedNew = (tree: DesignNode) =>
    edit(tree, "site-root", (rootNode) => {
      const secA = find(rootNode, "sectionA")!;
      const secB = find(rootNode, "sectionB")!;
      const [card] = secA.children!.splice(0, 1);
      secB.children!.push(frame("innerB", [card!]));
    });
  const resNested = mergeCanvasItems({
    base: [baseDesktop, baseMobile],
    local: [
      makeArtboard("ab-d", moveCardToNestedNew(moveBase), { siteId: "site-move", breakpoint: "desktop" }),
      makeArtboard("ab-m", moveCardToNestedNew(moveBase), { siteId: "site-move", breakpoint: "mobile", width: 390 }),
    ],
    remote: [remoteDesktop, baseMobile],
  });
  const nestedD = (resNested.items.find((i) => i.id === "ab-d") as ArtboardItem).pageTree as DesignNode;
  const nestedM = (resNested.items.find((i) => i.id === "ab-m") as ArtboardItem).pageTree as DesignNode;
  assert.deepEqual(childIds(nestedD, "sectionA"), ["cardX"]);
  assert.deepEqual(childIds(nestedM, "sectionA"), ["cardX"]);
  assert.equal(find(nestedD, "innerB"), null);
  assert.equal(find(nestedM, "innerB"), null);
});

function main() {
  let passed = 0;
  for (const [name, fn] of cases) {
    try {
      fn();
      passed += 1;
      console.log(`  ok  ${name}`);
    } catch (error) {
      console.error(`  FAIL ${name}`);
      throw error;
    }
  }
  console.log(`proof:node-merge passed (${passed}/${cases.length})`);
  console.log("[proof:node-merge] ok");
}

main();
